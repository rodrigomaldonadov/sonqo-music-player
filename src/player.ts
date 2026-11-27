import { api } from "./api";
import type { ListeningStats, PersistedState, StreamAlternative, StreamCacheEntry, Track, TransitionPlan } from "./types";

type Listener = () => void;
type AlternativeOutcome = "auto" | "manual" | "none" | "error" | "selected";
type AlternativeEvent = { id: string; replacementId?: string; outcome: AlternativeOutcome; candidates: number; durationMs: number };
const TRANSITION_STORAGE_KEY = "ytm.transitionPlans.v2";
const ALIAS_STORAGE_KEY = "ytm.trackAliases.v1";
const STREAM_CACHE_TTL_SECONDS = 18_000;

function normalizedKey(value: string): string {
  return value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}

function isTrack(value: unknown): value is Track {
  if (!value || typeof value !== "object") return false;
  const track = value as Partial<Track>;
  return typeof track.id === "string" && typeof track.title === "string" && typeof track.artist === "string";
}

function loadTrackAliases(): Map<string, Track> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(ALIAS_STORAGE_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return new Map();
    const aliases = new Map<string, Track>();
    for (const [originalId, value] of Object.entries(raw)) {
      if (!isTrack(value)) continue;
      const thumbnail = value.thumbnail.includes("googleusercontent.com") || value.thumbnail.includes("ggpht.com")
        ? `https://i.ytimg.com/vi/${value.id}/hqdefault.jpg`
        : value.thumbnail;
      aliases.set(originalId, { ...value, thumbnail });
    }
    return aliases;
  } catch {
    return new Map();
  }
}

function isTransitionPlan(value: unknown): value is TransitionPlan {
  if (!value || typeof value !== "object") return false;
  const plan = value as Partial<TransitionPlan>;
  return [3000, 6000, 9000].includes(plan.crossfadeMs ?? 0) &&
    typeof plan.transitionAt === "number" && Number.isFinite(plan.transitionAt) && plan.transitionAt >= 0 &&
    (plan.startAt === undefined || (typeof plan.startAt === "number" && Number.isFinite(plan.startAt) && plan.startAt >= 0)) &&
    typeof plan.duration === "number" && Number.isFinite(plan.duration) && plan.duration > 0 &&
    plan.transitionAt <= plan.duration && (plan.startAt === undefined || plan.startAt < plan.duration);
}

function loadTransitionPlans(): Map<string, TransitionPlan> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TRANSITION_STORAGE_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return new Map();
    const plans = new Map<string, TransitionPlan>();
    for (const [id, plan] of Object.entries(raw)) {
      if (isTransitionPlan(plan)) plans.set(id, plan);
    }
    return plans;
  } catch {
    return new Map();
  }
}

function weekNumber(date: Date): number {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  return Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
}

export class Player {
  readonly audio = new Audio();
  private queue: Track[] = [];
  private recent: Track[] = [];
  private seen = new Set<string>();
  private index = -1;
  private volume = 0.8;
  private normalizationLufs: number | null = -16;
  private loudnessLkfs: number | null = null;
  private loudnessCache = new Map<string, number>();
  private rate = 1;
  stats: ListeningStats = { items: {}, weeks: {}, years: {} };
  private lastStatsPersist = 0;
  private cookiesPath: string | null = null;
  private error: string | null = null;
  private loading = false;
  private streamCache = new Map<string, StreamCacheEntry>();
  private aliases = loadTrackAliases();
  private alternativePending = new Set<string>();
  private alternativeAttempts = new Map<string, number>();
  private pending = new Map<string, Promise<string>>();
  private preloadCache = new Map<string, HTMLAudioElement>();
  private preloadPending = new Map<string, Promise<void>>();
  private shuffle = false;
  private repeat: "off" | "all" | "one" = "off";
  private endless = true;
  private sleepTimer: number | undefined;
  private sleepEndsAt = 0;
  private crossfadeMs = 6000;
  private crossfadeMode: "auto" | number = "auto";
  private transitionPlans = loadTransitionPlans();
  private pendingTransitions = new Map<string, Promise<void>>();
  private transitionArmed = false;
  private outgoing: HTMLAudioElement | null = null;
  private playSeq = 0;
  private fadeIds = new WeakMap<HTMLAudioElement, number>();
  private recovering = false;
  private recoverAttempts = 0;
  onRecovery: ((detail: { id: string; attempt: number; ok: boolean; at: number }) => void) | null = null;
  onAlternativeSearch: ((track: Track) => void) | null = null;
  onAlternatives: ((detail: { original: Track; alternatives: StreamAlternative[] }) => void) | null = null;
  onAlternativeEvent: ((detail: AlternativeEvent) => void) | null = null;
  private listeners = new Set<Listener>();
  private trackChangeHandler: ((track: Track) => void) | null = null;

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onTrackChange(fn: (track: Track) => void) {
    this.trackChangeHandler = fn;
  }

  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  async init() {
    const state: PersistedState = await api.getState();
    const replacementIds = new Set([...this.aliases.values()].map((track) => track.id));
    const normalizeTrack = (track: Track): Track => {
      const resolved = this.aliases.get(track.id) ?? track;
      const useYouTubeCover = replacementIds.has(resolved.id) &&
        (resolved.thumbnail.includes("googleusercontent.com") || resolved.thumbnail.includes("ggpht.com"));
      return useYouTubeCover ? { ...resolved, thumbnail: `https://i.ytimg.com/vi/${resolved.id}/hqdefault.jpg` } : resolved;
    };
    this.queue = (state.queue ?? []).map(normalizeTrack);
    this.recent = (state.recent ?? []).map(normalizeTrack);
    this.index = state.currentIndex ?? -1;
    this.seen = new Set(this.queue.map((track) => track.id));
    const crossfadeMode = state.crossfadeMode ?? "auto";
    this.crossfadeMode = crossfadeMode === "auto" || (typeof crossfadeMode === "number" && crossfadeMode >= 0 && crossfadeMode <= 9000)
      ? crossfadeMode
      : "auto";
    if (typeof this.crossfadeMode === "number") this.crossfadeMs = this.crossfadeMode;
    this.volume = typeof state.volume === "number" ? state.volume : 0.8;
    this.normalizationLufs = state.normalizationLufs === undefined ? -16 : state.normalizationLufs;
    const rate = state.playbackRate ?? 1;
    this.rate = Math.min(2, Math.max(0.75, rate));
    this.audio.playbackRate = this.rate;
    this.stats = state.listeningStats ?? { items: {}, weeks: {}, years: {} };
    this.cookiesPath = state.cookiesPath ?? null;
    const now = Math.floor(Date.now() / 1000);
    for (const [id, entry] of Object.entries(state.streamCache ?? {})) {
      if (entry?.url && now - entry.at < STREAM_CACHE_TTL_SECONDS) this.streamCache.set(id, entry);
    }
    this.applyVolume();

    for (const event of ["timeupdate", "play", "pause", "ended", "error", "loadedmetadata"]) {
      this.audio.addEventListener(event, () => this.emit());
    }
    this.audio.addEventListener("ended", () => this.next(true));
    this.audio.addEventListener("timeupdate", () => this.maybeTransition());
    this.audio.addEventListener("error", () => {
      if (!this.audio.src) return;
      void this.recoverStream();
    });
    this.emit();
  }

  get current(): Track | null {
    return this.queue[this.index] ?? null;
  }
  get tracks(): Track[] {
    return this.queue;
  }
  get currentIndex(): number {
    return this.index;
  }
  get isPlaying(): boolean {
    return !this.audio.paused;
  }
  get vol(): number {
    return this.volume;
  }
  get cookiePath(): string | null {
    return this.cookiesPath;
  }
  get recentTracks(): Track[] {
    return this.recent;
  }
  get lastError(): string | null {
    return this.error;
  }
  get isLoading(): boolean {
    return this.loading;
  }
  get isShuffled(): boolean {
    return this.shuffle;
  }
  get repeatMode(): "off" | "all" | "one" {
    return this.repeat;
  }
  get crossfade(): number {
    if (this.crossfadeMode !== "auto") return this.crossfadeMode;
    return this.currentTransition?.crossfadeMs ?? this.crossfadeMs;
  }

  get crossfadeSetting(): "auto" | number {
    return this.crossfadeMode;
  }

  get currentTransition(): TransitionPlan | null {
    const id = this.current?.id;
    return id ? this.transitionPlans.get(id) ?? null : null;
  }

  get isAnalyzingTransition(): boolean {
    const id = this.current?.id;
    return Boolean(id && this.pendingTransitions.has(id));
  }

  cycleCrossfade() {
    if (this.crossfadeMode === "auto") this.crossfadeMode = 0;
    else if (this.crossfadeMode === 0) this.crossfadeMode = 3000;
    else if (this.crossfadeMode === 3000) this.crossfadeMode = 6000;
    else if (this.crossfadeMode === 6000) this.crossfadeMode = 9000;
    else this.crossfadeMode = "auto";
    if (typeof this.crossfadeMode === "number") this.crossfadeMs = this.crossfadeMode;
    else this.crossfadeMs = 6000;
    this.persist();
    this.emit();
  }

  setCrossfade(milliseconds: number) {
    this.crossfadeMode = Math.max(0, Math.min(9000, milliseconds));
    this.crossfadeMs = this.crossfadeMode;
    this.persist();
    this.emit();
  }

  setAutoCrossfade() {
    this.crossfadeMode = "auto";
    this.crossfadeMs = 6000;
    if (this.current) void this.analyzeTransition(this.current);
    this.persist();
    this.emit();
  }

  private saveTransitionPlans() {
    try {
      localStorage.setItem(TRANSITION_STORAGE_KEY, JSON.stringify(Object.fromEntries(this.transitionPlans)));
    } catch {
      // El análisis en memoria sigue funcionando aunque el almacenamiento esté lleno.
    }
  }

  analyzeTransition(track: Track) {
    if (this.crossfadeMode !== "auto" || this.transitionPlans.has(track.id)) return Promise.resolve();
    const pending = this.pendingTransitions.get(track.id);
    if (pending) return pending;
    const task = api.analyzeTransition(track.id)
      .then((plan) => {
        if (!isTransitionPlan(plan)) return;
        this.transitionPlans.set(track.id, plan);
        if (this.transitionPlans.size > 150) {
          const oldest = this.transitionPlans.keys().next().value;
          if (oldest) this.transitionPlans.delete(oldest);
        }
        this.saveTransitionPlans();
      })
      .catch(() => undefined)
      .finally(() => {
        this.pendingTransitions.delete(track.id);
        this.emit();
      });
    this.pendingTransitions.set(track.id, task);
    this.emit();
    return task;
  }

  setRepeat(mode: "off" | "all" | "one") {
    this.repeat = mode;
    this.emit();
  }

  stop() {
    this.playSeq += 1;
    this.audio.pause();
    const outgoing = this.outgoing;
    if (outgoing) {
      this.fadeIds.set(outgoing, (this.fadeIds.get(outgoing) ?? 0) + 1);
      outgoing.pause();
    }
    this.outgoing = null;
    this.fadeIds.set(this.audio, (this.fadeIds.get(this.audio) ?? 0) + 1);
    this.audio.volume = this.targetVolume();
    this.transitionArmed = false;
    this.loading = false;
    this.emit();
  }

  private maybeTransition() {
    if (!this.crossfade || this.loading || this.transitionArmed) return;
    const duration = this.audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const lead = Math.max(0.12, this.crossfade / 1000);
    const transitionAt = this.crossfadeMode === "auto"
      ? this.currentTransition?.transitionAt ?? duration - lead - 0.1
      : duration - lead - 0.1;
    if (this.audio.currentTime >= transitionAt) {
      this.transitionArmed = true;
      void this.next(true);
    }
  }

  private waitForAudioEvent(element: HTMLAudioElement, name: string, timeout: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        element.removeEventListener(name, readyListener);
        element.removeEventListener("error", errorListener);
        resolve(ready);
      };
      const readyListener = () => finish(true);
      const errorListener = () => finish(false);
      element.addEventListener(name, readyListener, { once: true });
      element.addEventListener("error", errorListener, { once: true });
      timer = window.setTimeout(() => finish(false), timeout);
    });
  }

  private async createOutgoingClone(seq: number): Promise<HTMLAudioElement | null> {
    const source = this.audio;
    const clone = new Audio(source.src);
    clone.preload = "auto";
    clone.volume = 0;
    clone.playbackRate = this.rate;
    this.outgoing?.pause();
    this.outgoing = clone;
    clone.load();
    const metadataReady = await this.waitForAudioEvent(clone, "loadedmetadata", 1200);
    if (seq !== this.playSeq || (!metadataReady && clone.readyState < 1)) {
      clone.pause();
      if (this.outgoing === clone) this.outgoing = null;
      return null;
    }
    const targetTime = Number.isFinite(clone.duration)
      ? Math.min(source.currentTime, Math.max(0, clone.duration - 0.1))
      : source.currentTime;
    const needsSeek = Math.abs(clone.currentTime - targetTime) > 0.03;
    clone.currentTime = targetTime;
    if (needsSeek) {
      await this.waitForAudioEvent(clone, "seeked", 800);
    }
    try {
      await clone.play();
    } catch {
      clone.pause();
      if (this.outgoing === clone) this.outgoing = null;
      return null;
    }
    if (seq !== this.playSeq || clone.error) {
      clone.pause();
      if (this.outgoing === clone) this.outgoing = null;
      return null;
    }
    const handoffVolume = source.volume;
    source.pause();
    source.volume = 0;
    clone.volume = handoffVolume;
    return clone;
  }

  private fade(element: HTMLAudioElement, from: number, to: number, duration: number, done?: () => void) {
    const id = (this.fadeIds.get(element) ?? 0) + 1;
    this.fadeIds.set(element, id);
    const start = performance.now();
    const timer = window.setInterval(() => {
      if (this.fadeIds.get(element) !== id) {
        window.clearInterval(timer);
        return;
      }
      const ratio = Math.min(1, (performance.now() - start) / duration);
      element.volume = Math.max(0, Math.min(1, from + (to - from) * ratio));
      if (ratio >= 1) {
        window.clearInterval(timer);
        done?.();
      }
    }, 50);
  }

  async playQueue(tracks: Track[], index = 0) {
    this.queue = tracks;
    this.seen = new Set(tracks.map((track) => track.id));
    this.endless = true;
    await this.playAt(index);
  }

  async playRadio(track: Track) {
    this.queue = [track];
    this.seen = new Set([track.id]);
    this.endless = true;
    this.repeat = "all";
    await this.playAt(0);
  }

  async playSession(tracks: Track[]) {
    if (!tracks.length) return;
    const keepIndex = this.audio.src ? tracks.findIndex((track) => track.id === this.current?.id) : -1;
    this.queue = tracks;
    this.seen = new Set(tracks.map((track) => track.id));
    this.endless = true;
    if (keepIndex >= 0) {
      this.index = keepIndex;
      this.transitionArmed = false;
      this.persist();
      this.emit();
      if (this.audio.paused) await this.audio.play();
      this.prefetchNext();
      return;
    }
    await this.playQueue(tracks, 0);
    this.endless = true;
  }

  private resolve(id: string, force = false): Promise<string> {
    if (force) {
      this.streamCache.delete(id);
      this.pending.delete(id);
    }
    const cached = this.streamCache.get(id);
    if (cached && Math.floor(Date.now() / 1000) - cached.at < STREAM_CACHE_TTL_SECONDS) {
      return Promise.resolve(cached.url);
    }
    if (cached) this.streamCache.delete(id);
    const inFlight = this.pending.get(id);
    if (inFlight) return inFlight;
    const task = api.resolveStream(id)
      .then((url) => {
        this.streamCache.set(id, { url, at: Math.floor(Date.now() / 1000) });
        this.persist();
        this.pending.delete(id);
        return url;
      })
      .catch((err) => {
        this.pending.delete(id);
        throw err;
      });
    this.pending.set(id, task);
    return task;
  }

  private isUnavailableError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return ["no está disponible", "es privado", "exclusivo para miembros", "restricción de edad"]
      .some((marker) => message.includes(marker));
  }

  private saveAliases() {
    try {
      localStorage.setItem(ALIAS_STORAGE_KEY, JSON.stringify(Object.fromEntries(this.aliases)));
    } catch {
      // La sustitución sigue funcionando aunque el almacenamiento local no esté disponible.
    }
  }

  exportAliases(): Record<string, Track> {
    return Object.fromEntries(this.aliases);
  }

  importAliases(raw: unknown): number {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Formato de alias no válido");
    }
    const imported = new Map<string, Track>();
    for (const [originalId, value] of Object.entries(raw)) {
      if (!isTrack(value)) throw new Error("Alias de canción no válido");
      imported.set(originalId, value);
    }
    for (const [originalId, track] of imported) this.aliases.set(originalId, track);
    this.saveAliases();
    return imported.size;
  }

  private applyAlternative(original: Track, replacement: Track) {
    this.aliases.set(original.id, replacement);
    this.saveAliases();
    this.queue = this.queue.map((track) => track.id === original.id ? replacement : track);
    this.recent = this.recent.map((track) => track.id === original.id ? replacement : track);
    this.seen.delete(original.id);
    this.seen.add(replacement.id);
    this.streamCache.delete(original.id);
    this.pending.delete(original.id);
    this.preloadPending.delete(original.id);
    this.preloadCache.get(original.id)?.pause();
    this.preloadCache.delete(original.id);
    this.persist();
    this.emit();
  }

  useAlternative(original: Track, alternative: StreamAlternative) {
    this.streamCache.set(alternative.track.id, { url: alternative.url, at: Math.floor(Date.now() / 1000) });
    this.error = null;
    this.applyAlternative(original, alternative.track);
    this.onAlternativeEvent?.({
      id: original.id,
      replacementId: alternative.track.id,
      outcome: "selected",
      candidates: 0,
      durationMs: 0,
    });
  }

  private async recoverAlternative(track: Track, seq: number): Promise<"retry" | "handled" | "none"> {
    const aliased = this.aliases.get(track.id);
    if (aliased) {
      this.applyAlternative(track, aliased);
      this.onAlternativeEvent?.({ id: track.id, replacementId: aliased.id, outcome: "auto", candidates: 0, durationMs: 0 });
      return "retry";
    }
    if (this.alternativePending.has(track.id)) return "none";
    if ((this.alternativeAttempts.get(track.id) ?? 0) >= 2) return "none";
    const startedAt = Date.now();
    let outcome: AlternativeOutcome = "none";
    let candidateCount = 0;
    let replacementId: string | undefined;
    this.alternativePending.add(track.id);
    this.alternativeAttempts.set(track.id, (this.alternativeAttempts.get(track.id) ?? 0) + 1);
    this.loading = true;
    this.error = null;
    this.onAlternativeSearch?.(track);
    this.emit();
    try {
      const alternatives = await api.findAlternatives(track.id, track.title, track.artist, track.duration, track.album ?? null);
      candidateCount = alternatives.length;
      if (seq !== this.playSeq || this.current?.id !== track.id) return "none";
      if (!alternatives.length) {
        this.error = "No se encontró otra versión reproducible de esta canción.";
        return "handled";
      }
      let choice = alternatives.length === 1 ? alternatives[0] : undefined;
      if (!choice && track.album) {
        const albumKey = normalizedKey(track.album);
        const sameAlbum = alternatives.filter((alternative) => normalizedKey(alternative.track.album ?? "") === albumKey);
        if (sameAlbum.length === 1) choice = sameAlbum[0];
      }
      if (choice) {
        outcome = "auto";
        replacementId = choice.track.id;
        this.streamCache.set(choice.track.id, { url: choice.url, at: Math.floor(Date.now() / 1000) });
        this.applyAlternative(track, choice.track);
        return "retry";
      }
      outcome = "manual";
      this.error = "Hay varias versiones disponibles. Elige una para continuar.";
      this.onAlternatives?.({ original: track, alternatives });
      return "handled";
    } catch {
      outcome = "error";
      if (seq === this.playSeq) this.error = "No se pudo buscar otra versión de esta canción.";
      return "handled";
    } finally {
      this.alternativePending.delete(track.id);
      this.loading = false;
      this.emit();
      this.onAlternativeEvent?.({
        id: track.id,
        replacementId,
        outcome,
        candidates: candidateCount,
        durationMs: Date.now() - startedAt,
      });
    }
  }

  /** Una URL de googlevideo caduca: se resuelve de nuevo y se continúa en el mismo segundo. */
  private async recoverStream() {
    const track = this.current;
    if (!track || this.recovering || this.audio.error?.code === 1) return;
    if (this.recoverAttempts >= 2) {
      this.error = "No se pudo reproducir este audio. Pulsa «Reintentar».";
      this.emit();
      return;
    }
    const id = track.id;
    const attempt = this.recoverAttempts + 1;
    const resumeAt = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
    const wasPlaying = !this.audio.paused && !this.audio.ended;
    const seq = ++this.playSeq;
    this.recovering = true;
    this.recoverAttempts = attempt;
    this.error = null;
    this.emit();
    this.onRecovery?.({ id, attempt, ok: false, at: resumeAt });
    try {
      const url = await this.resolve(id, true);
      if (seq !== this.playSeq || this.current?.id !== id) return;
      this.audio.src = url;
      this.audio.load();
      await new Promise<void>((ready) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          this.audio.removeEventListener("loadedmetadata", finish);
          this.audio.removeEventListener("error", finish);
          ready();
        };
        this.audio.addEventListener("loadedmetadata", finish);
        this.audio.addEventListener("error", finish);
        window.setTimeout(finish, 1500);
      });
      if (seq !== this.playSeq || this.current?.id !== id) return;
      if (this.audio.error) throw new Error("El stream renovado tampoco se pudo cargar. Pulsa «Reintentar».");
      if (resumeAt > 0 && Number.isFinite(this.audio.duration)) {
        this.audio.currentTime = Math.min(resumeAt, Math.max(0, this.audio.duration - 0.25));
      }
      if (wasPlaying) await this.audio.play();
      this.recoverAttempts = 0;
      this.error = null;
      this.onRecovery?.({ id, attempt, ok: true, at: resumeAt });
    } catch (err) {
      if (seq === this.playSeq) this.error = err instanceof Error ? err.message : String(err);
      this.onRecovery?.({ id, attempt, ok: false, at: resumeAt });
    } finally {
      this.recovering = false;
      this.loading = false;
      this.emit();
      this.persist();
    }
  }

  addToQueue(track: Track) {
    this.queue.push(track);
    this.seen.add(track.id);
    this.persist();
    this.emit();
  }

  playNext(track: Track) {
    if (!this.queue.length) {
      this.queue = [track];
      this.index = 0;
    } else {
      this.queue.splice(this.index + 1, 0, track);
    }
    this.seen.add(track.id);
    this.persist();
    this.emit();
  }

  clearUpcoming() {
    if (this.index < 0) return;
    this.queue.splice(this.index + 1);
    this.persist();
    this.emit();
  }

  removeFromQueue(index: number) {
    if (index < 0 || index >= this.queue.length || index === this.index) return;
    this.queue.splice(index, 1);
    if (index < this.index) this.index -= 1;
    this.persist();
    this.emit();
  }

  appendSuggestions(tracks: Track[]): number {
    const known = new Set(this.queue.map((track) => track.id));
    let added = 0;
    for (const track of tracks) {
      if (known.has(track.id) || this.seen.has(track.id) || added >= 15) continue;
      this.queue.push(track);
      known.add(track.id);
      this.seen.add(track.id);
      added += 1;
    }
    if (added) {
      this.persist();
      this.emit();
    }
    return added;
  }

  needsSuggestions(): boolean {
    return this.index >= 0 && this.queue.length - this.index <= 12;
  }

  upcomingCount(): number {
    return this.index < 0 ? this.queue.length : Math.max(0, this.queue.length - this.index - 1);
  }

  isSeen(id: string): boolean {
    return this.seen.has(id);
  }

  private trimQueue() {
    if (!this.endless || this.index <= 20) return;
    const drop = this.index - 20;
    this.queue.splice(0, drop);
    this.index -= drop;
  }

  private preloadTrack(track: Track) {
    if (!track || this.preloadCache.has(track.id) || this.preloadPending.has(track.id)) return;
    const task = this.resolve(track.id)
      .then((url) => new Promise<void>((resolve) => {
        const audio = new Audio();
        audio.preload = "auto";
        let settled = false;
        let timer = 0;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          audio.removeEventListener("canplay", finish);
          audio.removeEventListener("error", finish);
          resolve();
        };
        timer = window.setTimeout(finish, 5000);
        audio.addEventListener("canplay", finish, { once: true });
        audio.addEventListener("error", finish, { once: true });
        audio.src = url;
        audio.load();
        this.preloadCache.set(track.id, audio);
        if (this.preloadCache.size > 6) {
          const oldest = this.preloadCache.keys().next().value;
          if (oldest && oldest !== track.id) {
            this.preloadCache.get(oldest)?.pause();
            this.preloadCache.delete(oldest);
          }
        }
      }))
      .catch(() => undefined)
      .finally(() => this.preloadPending.delete(track.id));
    this.preloadPending.set(track.id, task);
  }

  reorderQueue(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= this.queue.length || to >= this.queue.length) return;
    const [track] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, track);
    if (this.index === from) this.index = to;
    else if (from < this.index && to >= this.index) this.index -= 1;
    else if (from > this.index && to <= this.index) this.index += 1;
    this.persist();
    this.emit();
  }

  prefetchNext() {
    if (this.index < 0 || this.queue.length < 2) return;
    for (let offset = 1; offset <= 3; offset += 1) {
      const track = this.queue[(this.index + offset) % this.queue.length];
      this.preloadTrack(track);
      if (offset === 1) void this.analyzeTransition(track);
    }
  }

  async playAt(index: number, force = false) {
    const track = this.queue[index];
    if (!track) return;
    const seq = ++this.playSeq;
    if (force) {
      this.streamCache.delete(track.id);
      this.pending.delete(track.id);
      this.preloadPending.delete(track.id);
      this.preloadCache.get(track.id)?.pause();
      this.preloadCache.delete(track.id);
    }
    const wasPlaying = !this.audio.paused && !this.audio.ended && Boolean(this.audio.src);
    const fadeMs = this.crossfade;
    let previous: HTMLAudioElement | null = null;
    if (wasPlaying && fadeMs > 0) {
      previous = await this.createOutgoingClone(seq);
      if (seq !== this.playSeq) {
        previous?.pause();
        return;
      }
    } else {
      this.outgoing?.pause();
      this.outgoing = null;
    }
    this.transitionArmed = false;
    this.index = index;
    this.recoverAttempts = 0;
    this.error = null;
    this.loading = true;
    this.loudnessLkfs = null;
    this.applyVolume();
    void this.loadLoudness(track, seq);
    void this.analyzeTransition(track);
    this.trackChangeHandler?.(track);
    this.recent = [track, ...this.recent.filter((item) => item.id !== track.id)].slice(0, 20);
    this.trimQueue();
    this.emit();
    try {
      let url: string;
      try {
        url = await this.resolve(track.id);
      } catch (error) {
        if (!this.isUnavailableError(error)) throw error;
        const recovery = await this.recoverAlternative(track, seq);
        if (recovery === "retry") {
          previous?.pause();
          void this.playAt(this.index, true);
          return;
        }
        if (recovery === "handled") return;
        throw error;
      }
      await new Promise<void>((ready) => {
        const preload = this.preloadCache.get(track.id) ?? new Audio(url);
        if (!this.preloadCache.has(track.id)) {
          preload.preload = "auto";
          preload.src = url;
          preload.load();
        }
        if (preload.readyState >= 3) {
          ready();
          return;
        }
        let timer = 0;
        const finish = () => {
          window.clearTimeout(timer);
          preload.removeEventListener("canplay", finish);
          preload.removeEventListener("error", finish);
          ready();
        };
        preload.addEventListener("canplay", finish, { once: true });
        preload.addEventListener("error", finish, { once: true });
        timer = window.setTimeout(finish, 1200);
      });
      if (seq !== this.playSeq) {
        previous?.pause();
        return;
      }
      this.audio.src = url;
      const startAt = this.currentTransition?.startAt ?? 0;
      if (startAt > 0 && this.audio.readyState < 1) {
        await this.waitForAudioEvent(this.audio, "loadedmetadata", 1200);
        if (seq !== this.playSeq) return;
      }
      if (startAt > 0 && Number.isFinite(this.audio.duration) && this.audio.duration > 0.5) {
        this.audio.currentTime = Math.min(startAt, this.audio.duration - 0.25);
      }
      const targetVolume = this.targetVolume();
      this.audio.volume = previous ? 0 : targetVolume;
      await this.audio.play();
      if (previous) {
        const duration = Math.max(120, fadeMs);
        this.fade(this.audio, 0, targetVolume, duration);
        this.fade(previous, previous.volume, 0, duration, () => {
          previous?.pause();
          if (this.outgoing === previous) this.outgoing = null;
        });
      }
      this.prefetchNext();
    } catch (err) {
      previous?.pause();
      if (seq !== this.playSeq) return;
      this.audio.volume = this.targetVolume();
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.playSeq) this.loading = false;
      this.emit();
      this.persist();
    }
  }

  retry() {
    if (this.index >= 0) void this.playAt(this.index, true);
  }

  toggle() {
    if (!this.current) return;
    if (!this.audio.src || this.audio.error) {
      void this.playAt(this.index, Boolean(this.audio.error));
      return;
    }
    if (this.audio.paused) void this.audio.play();
    else this.audio.pause();
  }

  next(auto = false) {
    if (!this.queue.length) return;
    if (auto && this.repeat === "one") {
      this.audio.currentTime = this.currentTransition?.startAt ?? 0;
      void this.audio.play();
      return;
    }
    if (this.shuffle && this.queue.length > 1) {
      let next = this.index;
      while (next === this.index) next = Math.floor(Math.random() * this.queue.length);
      void this.playAt(next);
      return;
    }
    if (this.index + 1 >= this.queue.length && auto && this.repeat === "off" && !this.endless) {
      this.audio.pause();
      return;
    }
    void this.playAt((this.index + 1) % this.queue.length);
  }

  prev() {
    if (this.audio.currentTime > 3) {
      this.audio.currentTime = this.currentTransition?.startAt ?? 0;
      return;
    }
    if (this.queue.length) void this.playAt((this.index - 1 + this.queue.length) % this.queue.length);
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    this.emit();
  }

  cycleRepeat() {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off";
    this.emit();
  }

  get sleepRemaining(): number {
    return this.sleepEndsAt ? Math.max(0, this.sleepEndsAt - Date.now()) : 0;
  }

  setSleepTimer(minutes: number | null) {
    window.clearTimeout(this.sleepTimer);
    if (!minutes) {
      this.sleepEndsAt = 0;
      this.emit();
      return;
    }
    this.sleepEndsAt = Date.now() + minutes * 60_000;
    this.sleepTimer = window.setTimeout(() => {
      this.audio.pause();
      this.sleepEndsAt = 0;
      this.emit();
    }, minutes * 60_000);
    this.emit();
  }

  seek(ratio: number) {
    if (Number.isFinite(this.audio.duration)) this.audio.currentTime = ratio * this.audio.duration;
  }

  private targetVolume(): number {
    if (this.normalizationLufs == null || this.loudnessLkfs == null) return this.volume;
    const gain = Math.min(1, Math.pow(10, (this.normalizationLufs - this.loudnessLkfs) / 20));
    return Math.max(0, Math.min(1, this.volume * gain));
  }

  private applyVolume() {
    this.audio.volume = this.targetVolume();
  }

  private async loadLoudness(track: Track, seq: number) {
    if (this.normalizationLufs == null) return;
    const cached = this.loudnessCache.get(track.id);
    if (cached !== undefined) {
      this.loudnessLkfs = cached;
      this.applyVolume();
      return;
    }
    const result = await api.trackLoudness(track.id).catch(() => null);
    if (seq !== this.playSeq || this.current?.id !== track.id) return;
    this.loudnessLkfs = result?.loudnessLkfs ?? null;
    if (this.loudnessLkfs != null) this.loudnessCache.set(track.id, this.loudnessLkfs);
    this.applyVolume();
  }

  get normalizationTarget(): number | null {
    return this.normalizationLufs;
  }

  setNormalization(value: number | null) {
    this.normalizationLufs = value;
    if (value == null) this.loudnessLkfs = null;
    else if (this.loudnessLkfs == null && this.current) void this.loadLoudness(this.current, this.playSeq);
    this.applyVolume();
    this.persist();
    this.emit();
  }

  setVolume(value: number) {
    this.volume = value;
    this.applyVolume();
    this.persist();
    this.emit();
  }

  setCookiesPath(path: string | null) {
    this.cookiesPath = path;
    this.persist();
  }

  /** Sincroniza la cuenta con la ruta real guardada por el backend (sin sobrescribirla). */
  async refreshAccount() {
    const state: PersistedState = await api.getState();
    this.cookiesPath = state.cookiesPath ?? null;
    this.emit();
  }

  persist() {
    void api.saveState({
      queue: this.queue,
      currentIndex: this.index,
      volume: this.volume,
      cookiesPath: this.cookiesPath,
      recent: this.recent,
      streamCache: Object.fromEntries(this.streamCache),
      playbackRate: this.rate,
      normalizationLufs: this.normalizationLufs,
      crossfadeMode: this.crossfadeMode,
      listeningStats: this.stats,
    });
  }

  addPlay(track: Track) {
    const entry = this.stats.items[track.id] ?? {
      title: track.title,
      artist: track.artist,
      thumbnail: track.thumbnail,
      plays: 0,
      seconds: 0,
    };
    entry.plays += 1;
    entry.title = track.title;
    entry.artist = track.artist;
    entry.thumbnail = track.thumbnail;
    this.stats.items[track.id] = entry;
    this.persist();
  }

  addListening(track: Track, seconds: number) {
    if (seconds <= 0 || seconds > 5) return;
    const entry = this.stats.items[track.id] ?? {
      title: track.title,
      artist: track.artist,
      thumbnail: track.thumbnail,
      plays: 0,
      seconds: 0,
    };
    entry.seconds += seconds;
    this.stats.items[track.id] = entry;
    const now = new Date();
    const year = String(now.getFullYear());
    this.stats.years[year] = (this.stats.years[year] ?? 0) + seconds;
    const week = `${year}-W${weekNumber(now)}`;
    this.stats.weeks[week] = (this.stats.weeks[week] ?? 0) + seconds;
    const timestamp = Date.now();
    if (timestamp - this.lastStatsPersist > 20_000) {
      this.lastStatsPersist = timestamp;
      this.persist();
    }
  }

  get playbackRateValue(): number {
    return this.rate;
  }

  setRate(value: number) {
    this.rate = Math.min(2, Math.max(0.75, value));
    this.audio.playbackRate = this.rate;
    if (this.outgoing) this.outgoing.playbackRate = this.rate;
    this.persist();
    this.emit();
  }
}
