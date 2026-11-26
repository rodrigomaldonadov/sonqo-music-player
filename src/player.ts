import { api } from "./api";
import type { ListeningStats, PersistedState, StreamCacheEntry, Track } from "./types";

type Listener = () => void;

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
  private pending = new Map<string, Promise<string>>();
  private shuffle = false;
  private repeat: "off" | "all" | "one" = "off";
  private sleepTimer: number | undefined;
  private sleepEndsAt = 0;
  private crossfadeMs = 3000;
  private transitionArmed = false;
  private outgoing: HTMLAudioElement | null = null;
  private playSeq = 0;
  private fadeIds = new WeakMap<HTMLAudioElement, number>();
  private recovering = false;
  private recoverAttempts = 0;
  onRecovery: ((detail: { id: string; attempt: number; ok: boolean; at: number }) => void) | null = null;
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
    this.queue = state.queue ?? [];
    this.index = state.currentIndex ?? -1;
    this.volume = typeof state.volume === "number" ? state.volume : 0.8;
    this.normalizationLufs = state.normalizationLufs === undefined ? -16 : state.normalizationLufs;
    const rate = state.playbackRate ?? 1;
    this.rate = Math.min(2, Math.max(0.75, rate));
    this.audio.playbackRate = this.rate;
    this.stats = state.listeningStats ?? { items: {}, weeks: {}, years: {} };
    this.cookiesPath = state.cookiesPath ?? null;
    this.recent = state.recent ?? [];
    const now = Math.floor(Date.now() / 1000);
    for (const [id, entry] of Object.entries(state.streamCache ?? {})) {
      if (entry?.url && now - entry.at < 18_000) this.streamCache.set(id, entry);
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
    return this.crossfadeMs;
  }

  cycleCrossfade() {
    this.crossfadeMs =
      this.crossfadeMs === 0 ? 3000 : this.crossfadeMs === 3000 ? 6000 : this.crossfadeMs === 6000 ? 9000 : 0;
    this.emit();
  }

  setCrossfade(milliseconds: number) {
    this.crossfadeMs = Math.max(0, Math.min(9000, milliseconds));
    this.emit();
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
    if (!this.crossfadeMs || this.loading || this.transitionArmed) return;
    const duration = this.audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const lead = Math.max(0.12, this.crossfadeMs / 1000);
    if (this.audio.currentTime >= duration - lead - 0.1) {
      this.transitionArmed = true;
      void this.next(true);
    }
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
    await this.playAt(index);
  }

  async playSession(tracks: Track[]) {
    if (!tracks.length) return;
    const keepIndex = this.audio.src ? tracks.findIndex((track) => track.id === this.current?.id) : -1;
    this.queue = tracks;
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
  }

  private resolve(id: string, force = false): Promise<string> {
    if (force) {
      this.streamCache.delete(id);
      this.pending.delete(id);
    }
    const cached = this.streamCache.get(id);
    if (cached) return Promise.resolve(cached.url);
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
      if (seq !== this.playSeq || this.current?.id !== id || this.audio.error) return;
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

  appendSuggestions(tracks: Track[]) {
    const known = new Set(this.queue.map((track) => track.id));
    let added = 0;
    for (const track of tracks) {
      if (known.has(track.id) || added >= 10) continue;
      this.queue.push(track);
      known.add(track.id);
      added += 1;
    }
    if (added) {
      this.persist();
      this.emit();
    }
  }

  needsSuggestions(): boolean {
    return this.index >= 0 && this.queue.length - this.index <= 4;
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
    for (let offset = 1; offset <= 2; offset += 1) {
      const track = this.queue[(this.index + offset) % this.queue.length];
      void this.resolve(track.id).catch(() => undefined);
    }
  }

  async playAt(index: number, force = false) {
    const track = this.queue[index];
    if (!track) return;
    const seq = ++this.playSeq;
    if (force) this.streamCache.delete(track.id);
    const wasPlaying = !this.audio.paused && !this.audio.ended && Boolean(this.audio.src);
    let previous: HTMLAudioElement | null = null;
    if (wasPlaying && this.crossfadeMs > 0) {
      previous = new Audio(this.audio.src);
      previous.currentTime = this.audio.currentTime;
      previous.volume = this.audio.volume;
      previous.playbackRate = this.rate;
      this.outgoing?.pause();
      this.outgoing = previous;
      void previous.play().catch(() => undefined);
      // El original debe callar en cuanto nace el clon, o se escucha doble.
      this.audio.pause();
      this.audio.volume = 0;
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
    this.trackChangeHandler?.(track);
    this.recent = [track, ...this.recent.filter((item) => item.id !== track.id)].slice(0, 20);
    this.emit();
    try {
      const url = await this.resolve(track.id);
      await new Promise<void>((ready) => {
        const preload = new Audio(url);
        preload.preload = "auto";
        preload.oncanplay = () => ready();
        preload.onerror = () => ready();
        window.setTimeout(() => ready(), 900);
      });
      if (seq !== this.playSeq) {
        previous?.pause();
        return;
      }
      this.audio.src = url;
      this.audio.currentTime = 0;
      const targetVolume = this.targetVolume();
      this.audio.volume = previous ? 0 : targetVolume;
      await this.audio.play();
      if (previous) {
        const duration = Math.max(120, this.crossfadeMs);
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
    if (!this.audio.src) {
      void this.playAt(this.index);
      return;
    }
    if (this.audio.paused) void this.audio.play();
    else this.audio.pause();
  }

  next(auto = false) {
    if (!this.queue.length) return;
    if (auto && this.repeat === "one") {
      this.audio.currentTime = 0;
      void this.audio.play();
      return;
    }
    if (this.shuffle && this.queue.length > 1) {
      let next = this.index;
      while (next === this.index) next = Math.floor(Math.random() * this.queue.length);
      void this.playAt(next);
      return;
    }
    if (this.index + 1 >= this.queue.length && auto && this.repeat === "off") {
      this.audio.pause();
      return;
    }
    void this.playAt((this.index + 1) % this.queue.length);
  }

  prev() {
    if (this.audio.currentTime > 3) {
      this.audio.currentTime = 0;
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
