import {
  Blend,
  Captions,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  createElement,
  Download,
  Expand,
  Heart,
  History,
  House,
  Keyboard,
  Library,
  ListMusic,
  ListPlus,
  Pencil,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Minimize2,
  Minus,
  Music2,
  Pause,
  Pin,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  ThumbsDown,
  ThumbsUp,
  Timer,
  UserRound,
  Volume2,
  X,
} from "lucide";
import { getCurrentWindow, LogicalSize, PhysicalSize } from "@tauri-apps/api/window";
import { appDataDir } from "@tauri-apps/api/path";
import { emit, listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { clearCoverCaches, getArtworkCandidates, getArtworkUrl, getCoverCacheStats, getPalette, getCoverUrl, isCoverLetterboxed } from "./covers";
import { EQ_BANDS, Player } from "./player";
import { drawWave } from "./waveform";
import type { DetailPage, LocalPlaylist, PersistedState, Playlist, StreamAlternative, Track, TrackArtist, View } from "./types";
import "./style.css";

const app = document.querySelector<HTMLDivElement>("#app")!;
const player = new Player();

function debug(event: string, detail: Record<string, unknown> = {}) {
  void emit("debug", { event, detail, t: Date.now() });
}

function coverAttrs(track: Track, size: number, extraClass = ""): string {
  const url = getCoverUrl(track, size);
  return `class="cover${isCoverLetterboxed(url) ? " cover--letterbox" : ""}${extraClass ? ` ${extraClass}` : ""}" src="${escapeHtml(url)}" data-cover-id="${escapeHtml(track.id)}" data-cover-size="${size}" referrerpolicy="no-referrer"`;
}

function artworkHtml(url: string, size: number, className: string): string {
  const resolved = getArtworkUrl(url, size);
  if (!resolved) return "";
  return `<img class="${className}" src="${escapeHtml(resolved)}" alt="" data-artwork-size="${size}" data-artwork-source="${escapeHtml(url)}" data-artwork-index="0" referrerpolicy="no-referrer" loading="lazy" decoding="async" />`;
}

function bindArtworkFallbacks(root: ParentNode) {
  root.querySelectorAll<HTMLImageElement>("[data-artwork-source]").forEach((image) => {
    const candidates = getArtworkCandidates(image.dataset.artworkSource ?? "", Number(image.dataset.artworkSize) || 180);
    image.addEventListener("error", () => {
      const index = Number(image.dataset.artworkIndex ?? 0) + 1;
      if (index < candidates.length) {
        image.dataset.artworkIndex = String(index);
        image.src = candidates[index];
        return;
      }
      image.hidden = true;
      image.parentElement?.classList.add("artwork--fallback");
    });
  });
}

function trackArtists(track?: Track | null): TrackArtist[] {
  if (!track) return [];
  if (track.artists?.length) return track.artists.filter((artist) => artist.name);
  return track.artist ? [{ name: track.artist, id: track.artistId }] : [];
}

function artistLinksHtml(track: Track): string {
  return trackArtists(track).map((artist, index) => {
    const separator = index ? ", " : "";
    const target = artist.id
      ? `data-artist-id="${escapeHtml(artist.id)}"`
      : `data-artist-name="${escapeHtml(artist.name)}"`;
    return `${separator}<button class="artist-link" ${target}>${escapeHtml(artist.name)}</button>`;
  }).join("");
}

const resolvedArtistIds = new Map<string, string>();
const pendingArtistIds = new Map<string, Promise<string>>();

async function openArtistByName(name: string) {
  const cached = resolvedArtistIds.get(name);
  if (cached) {
    void openArtist(cached);
    return;
  }
  const pending = pendingArtistIds.get(name);
  if (pending) {
    try {
      void openArtist(await pending);
    } catch (error) {
      debug("artist:resolve:error", { name, error: String(error) });
      showToast(`No se pudo identificar a ${name}`, "error");
    }
    return;
  }
  showToast(`Buscando la página de ${name}…`);
  const task = api.resolveArtist(name)
    .then((artist) => {
      resolvedArtistIds.set(name, artist.id);
      return artist.id;
    })
    .finally(() => pendingArtistIds.delete(name));
  pendingArtistIds.set(name, task);
  try {
    void openArtist(await task);
  } catch (error) {
    debug("artist:resolve:error", { name, error: String(error) });
    showToast(`No se pudo identificar a ${name}`, "error");
  }
}

function openArtistEntry(artist: TrackArtist) {
  if (artist.id) void openArtist(artist.id);
  else void openArtistByName(artist.name);
}

const resolvedAlbumIds = new Map<string, string>();
const pendingAlbumIds = new Map<string, Promise<string>>();

async function openAlbumByTrack(track: Track) {
  if (track.albumId) {
    void openAlbum(track.albumId);
    return;
  }
  const title = track.album?.trim() || track.title;
  const artist = trackArtists(track)[0]?.name ?? track.artist;
  const key = `${track.id}\u0000${title}\u0000${artist}`;
  const cached = resolvedAlbumIds.get(key);
  if (cached) {
    void openAlbum(cached);
    return;
  }
  const pending = pendingAlbumIds.get(key);
  if (pending) {
    try {
      void openAlbum(await pending);
    } catch (error) {
      debug("album:resolve:error", { title, artist, error: String(error) });
      showToast(`No se pudo identificar el álbum ${title}`, "error");
    }
    return;
  }
  showToast(`Buscando el álbum ${title}…`);
  const task = api.resolveAlbum(track.id, title, artist)
    .then((album) => {
      resolvedAlbumIds.set(key, album.id);
      return album.id;
    })
    .finally(() => pendingAlbumIds.delete(key));
  pendingAlbumIds.set(key, task);
  try {
    void openAlbum(await task);
  } catch (error) {
    debug("album:resolve:error", { title, artist, error: String(error) });
    showToast(`No se pudo identificar el álbum ${title}`, "error");
  }
}

let artistPickerAnchor: HTMLElement | null = null;

function closeArtistPicker() {
  const menu = $<HTMLElement>("#context-menu");
  const restoreFocus = menu.contains(document.activeElement);
  menu.hidden = true;
  document.querySelectorAll<HTMLElement>("[data-artist-picker]").forEach((button) => {
    button.setAttribute("aria-expanded", "false");
  });
  if (restoreFocus) artistPickerAnchor?.focus();
  artistPickerAnchor = null;
}

function openArtistPicker(track: Track, anchor: HTMLElement) {
  if (npViewOpen) {
    closeNowPlaying();
    anchor = $<HTMLButtonElement>("#np-artist");
  }
  const artists = trackArtists(track);
  if (!artists.length) return;
  if (artists.length === 1) {
    openArtistEntry(artists[0]);
    return;
  }
  const menu = $<HTMLElement>("#context-menu");
  artistPickerAnchor = anchor;
  menu.innerHTML = artists.map((artist, index) =>
    `<button class="context-menu__item" data-artist-choice="${index}" role="menuitem">${escapeHtml(artist.name)}</button>`,
  ).join("");
  menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - menuRect.width - 12))}px`;
  menu.style.top = `${Math.max(12, Math.min(rect.top - menuRect.height - 8, window.innerHeight - menuRect.height - 12))}px`;
  anchor.setAttribute("aria-expanded", "true");
  menu.querySelector<HTMLButtonElement>("[data-artist-choice]")?.focus();
  menu.querySelectorAll<HTMLButtonElement>("[data-artist-choice]").forEach((button) => {
    button.onclick = () => {
      const artist = artists[Number(button.dataset.artistChoice)];
      closeArtistPicker();
      if (artist) openArtistEntry(artist);
    };
  });
}

function addBadge(key: string, index: number): string {
  return `<button type="button" class="cover-add" data-add="${key}:${index}" title="Añadir a la cola" aria-label="Añadir a la cola">${icon("Plus", 12)}</button>`;
}

function trackRowActionsHtml(track: Track, index: number, local = false): string {
  return `<div class="track-row__actions">
    <button class="track-row__play" data-play="${index}" title="Reproducir" aria-label="Reproducir ${escapeHtml(track.title)}">${icon("Play", 13)}</button>
    <button class="track-row__secondary" data-playlist-add="${index}" title="Añadir a una playlist local" aria-label="Añadir ${escapeHtml(track.title)} a una playlist local">${icon("ListPlus", 15)}</button>
    ${local ? `<button class="track-row__secondary track-row__remove" data-local-remove="${escapeHtml(track.id)}" title="Quitar de esta playlist" aria-label="Quitar ${escapeHtml(track.title)} de esta playlist">${icon("Trash2", 15)}</button>` : ""}
  </div>`;
}

function likeBadge(trackId: string): string {
  return `<span class="cover-like" data-like-id="${escapeHtml(trackId)}" role="img" aria-label="Sin Me gusta">${icon("Heart", 12)}</span>`;
}

function refreshLikeBadges() {
  document.querySelectorAll<HTMLElement>("[data-like-id]").forEach((badge) => {
    const isLiked = likedIds.has(badge.dataset.likeId ?? "");
    if (badge.classList.contains("cover-like--on") !== isLiked) badge.classList.toggle("cover-like--on", isLiked);
    const label = isLiked ? "Marcada como Me gusta" : "Sin Me gusta";
    if (badge.getAttribute("aria-label") !== label) badge.setAttribute("aria-label", label);
  });
  const npLike = document.querySelector<HTMLElement>("#np-view [data-np-action='like']");
  npLike?.classList.toggle("active", likedIds.has(player.current?.id ?? ""));
}

function refreshCovers() {
  const images = document.querySelectorAll<HTMLImageElement>("img[data-cover-id]");
  if (!images.length) return;
  const byId = new Map<string, Track>();
  for (const track of [...liked, ...recent, ...results, ...player.tracks, ...detailTracks(), ...player.localPlaylistEntries.flatMap((playlist) => playlist.tracks)]) {
    if (!byId.has(track.id)) byId.set(track.id, track);
  }
  images.forEach((image) => {
    const track = byId.get(image.dataset.coverId ?? "");
    if (!track) return;
    const size = Number(image.dataset.coverSize) || 56;
    const url = getCoverUrl(track, size);
    if (image.getAttribute("src") !== url) image.src = url;
    image.classList.toggle("cover--letterbox", isCoverLetterboxed(url));
  });
}

let coverRefreshTimer = 0;
function scheduleCoverRefresh() {
  if (coverRefreshTimer) return;
  coverRefreshTimer = window.setTimeout(() => {
    coverRefreshTimer = 0;
    refreshCovers();
  }, 150);
}

let view: View = "home";
let results: Track[] = [];
let playlists: Playlist[] = [];
let recent: Track[] = [];
let liked: Track[] = [];
let lyricLines: { time: number; text: string }[] = [];
let lyricsSynced = false;
let lyricsError = false;
let lyricsLoading = false;
let lyricOffsets: { top: number; height: number }[] = [];
let lyricRange: [number, number] = [-1, -1];
let currentLyricY = 0;
let manualOffset = 0;
let manualUntil = 0;
let manualTimer = 0;
const lyricsCache = new Map<string, { lines: typeof lyricLines; synced: boolean }>();
let lyricsOpen = false;
let lastLyricId = "";
let lastRenderedLyricTrack = "";
let loginBusy = false;
let likedIds = new Set<string>();
let dislikedIds = new Set<string>();
let compact = false;
let miniPinned = false;
type SearchFilter = "songs" | "albums" | "artists" | "playlists";
let searchFilter: SearchFilter = "songs";
let favoritesOnly = false;
let searchGroups: Array<[string, Track[]]> = [];
let searchPlaylists: Playlist[] = [];
let suggestTimer = 0;
let suggestIndex = -1;
let djSessionActive = false;
let djSessionBusy = false;
let djSessionPrevious: { crossfade: "auto" | number; repeat: "off" | "all" | "one" } | null = null;
let selectedLocalPlaylistId: string | null = null;
let playlistEditMode: "create" | "rename" = "create";
let playlistEditId: string | null = null;
let playlistEditError = "";
let pendingPlaylistTrack: Track | null = null;
let playlistPickerOpener: HTMLElement | null = null;
type PrivacyAction = "history" | "cookies" | "cache" | "diagnostics";
let privacyBusy: PrivacyAction | null = null;
let privacyStatus = "";
let outputDeviceBusy = false;
let outputDeviceSupported = true;
let outputDevices: MediaDeviceInfo[] = [];
let eqDraft = EQ_BANDS.map(() => 0);
const EQ_PRESETS: Record<string, number[]> = {
  flat: EQ_BANDS.map(() => 0),
  voice: [0, -1, -2, 1, 3, 4, 3, 1, 0, -1],
  bass: [8, 6, 4, 1, 0, 0, 0, 0, 1, 2],
  treble: [-2, -1, 0, 0, 1, 2, 4, 6, 7, 8],
};
const RECENT_QUERIES_KEY = "ytm.recentQueries";

function recentQueries(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_QUERIES_KEY) ?? "[]") as string[];
    return Array.isArray(value) ? value.filter((item) => typeof item === "string").slice(0, 5) : [];
  } catch {
    return [];
  }
}

function rememberQuery(query: string) {
  const clean = query.trim();
  if (!clean) return;
  const next = [clean, ...recentQueries().filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 5);
  localStorage.setItem(RECENT_QUERIES_KEY, JSON.stringify(next));
}

function hideSuggestions() {
  const box = document.querySelector<HTMLElement>("#search-suggestions");
  if (box) {
    box.hidden = true;
    box.innerHTML = "";
  }
  suggestIndex = -1;
}
let npViewOpen = false;
let npTabbed = false;
let npOpener: HTMLElement | null = null;
let npDragging = false;
let lastDragSeek = 0;
let npAnim: Animation | null = null;
let lastNpTrackId = "";
let lastMediaSessionTrackId = "";
let lastLoggedPlayerError = "";
let waveResizeTimer = 0;
let detailPage: DetailPage | null = null;
let detailFrom: View = "home";
const detailHistory: DetailPage[] = [];
let lastStatsTime = 0;

const iconNodes: Record<string, unknown> = {
  Blend, Captions, Check, ChevronDown, ChevronLeft, ChevronRight, Download, Expand, Heart, History, House, Keyboard, Library, ListMusic, ListPlus, Minimize2, Minus, Music2, Pause, Pencil, Pin, Play, Plus,
  Repeat, RotateCcw, Search, ShieldCheck, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Square,
  ThumbsDown, ThumbsUp, Timer, Trash2, UserRound, Volume2, X,
};

function icon(name: string, size = 16): string {
  const node = iconNodes[name];
  if (!node) return "";
  return (createElement(node as never, { width: size, height: size }) as SVGElement).outerHTML;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[c]!,
  );

function setText(element: Element, value: string) {
  if (element.textContent !== value) element.textContent = value;
}

function setAttr(element: Element, name: string, value: string) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function setVar(element: HTMLElement, name: string, value: string) {
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
};

type AbPoints = Record<string, { a?: number; b?: number }>;
const AB_STORAGE_KEY = "ytm.abPoints";
let abPoints: AbPoints = {};
try {
  abPoints = JSON.parse(localStorage.getItem(AB_STORAGE_KEY) ?? "{}") as AbPoints;
} catch {
  abPoints = {};
}

function currentAbPoints(): { a?: number; b?: number } {
  const id = player.current?.id;
  return id ? abPoints[id] ?? {} : {};
}

function saveAbPoints() {
  localStorage.setItem(AB_STORAGE_KEY, JSON.stringify(abPoints));
}

function renderAbStatus() {
  const points = currentAbPoints();
  const hasTrack = Boolean(player.current);
  const a = points.a == null ? "—" : formatTime(points.a);
  const b = points.b == null ? "—" : formatTime(points.b);
  setText($<HTMLElement>("#np-ab-a"), `A ${a}`);
  setText($<HTMLElement>("#np-ab-b"), `B ${b}`);
  setText($<HTMLElement>("#ab-a-value"), a);
  setText($<HTMLElement>("#ab-b-value"), b);
  setText($<HTMLElement>("#ab-track-name"), player.current?.title ?? "Sin canción");
  const disabled = (selector: string, value: boolean) => {
    const button = document.querySelector<HTMLButtonElement>(selector);
    if (button) button.disabled = value;
  };
  disabled("#ab-set-a", !hasTrack);
  disabled("#ab-set-b", !hasTrack);
  disabled("#ab-jump-a", points.a == null);
  disabled("#ab-jump-b", points.b == null);
  disabled("#ab-swap", points.a == null || points.b == null);
  disabled("#ab-clear", points.a == null && points.b == null);
}

function setAbPoint(point: "a" | "b") {
  const track = player.current;
  if (!track) return;
  const value = player.audio.currentTime;
  const points = { ...currentAbPoints(), [point]: value };
  abPoints[track.id] = points;
  saveAbPoints();
  renderAbStatus();
  showToast(`Punto ${point.toUpperCase()} fijado en ${formatTime(value)}`, "success");
}

function jumpAb(point: "a" | "b") {
  const value = currentAbPoints()[point];
  const duration = player.audio.duration;
  if (value == null || !Number.isFinite(duration) || duration <= 0) {
    showToast(`El punto ${point.toUpperCase()} aún no está fijado`, "info");
    return;
  }
  player.seek(Math.min(1, Math.max(0, value / duration)));
}

function swapAb() {
  const track = player.current;
  const points = currentAbPoints();
  if (!track || points.a == null || points.b == null) return;
  abPoints[track.id] = { a: points.b, b: points.a };
  saveAbPoints();
  renderAbStatus();
  showToast("Puntos A y B intercambiados", "success");
}

function clearAb() {
  const track = player.current;
  if (!track) return;
  delete abPoints[track.id];
  saveAbPoints();
  renderAbStatus();
  showToast("Puntos A-B eliminados", "info");
}

type DjTrack = { loopIn?: number; loopOut?: number; loopEnabled?: boolean; cues?: Array<number | null> };
const DJ_STORAGE_KEY = "ytm.dj";
let djTracks: Record<string, DjTrack> = {};
try {
  djTracks = JSON.parse(localStorage.getItem(DJ_STORAGE_KEY) ?? "{}") as Record<string, DjTrack>;
} catch {
  djTracks = {};
}

function currentDjTrack(): DjTrack {
  const id = player.current?.id;
  if (!id) return {};
  const track = djTracks[id] ?? {};
  if (!track.cues) track.cues = [null, null, null, null];
  djTracks[id] = track;
  return track;
}

function saveDjTracks() {
  localStorage.setItem(DJ_STORAGE_KEY, JSON.stringify(djTracks));
}

function renderDj() {
  const track = currentDjTrack();
  const hasTrack = Boolean(player.current);
  setText($<HTMLElement>("#dj-track-name"), player.current?.title ?? "Sin canción");
  setText($<HTMLElement>("#dj-loop-in"), track.loopIn == null ? "—" : formatTime(track.loopIn));
  setText($<HTMLElement>("#dj-loop-out"), track.loopOut == null ? "—" : formatTime(track.loopOut));
  const loopButton = $<HTMLButtonElement>("#dj-loop-toggle");
  loopButton.textContent = track.loopEnabled ? "Desactivar loop" : "Activar loop";
  loopButton.classList.toggle("active", Boolean(track.loopEnabled));
  loopButton.disabled = track.loopIn == null || track.loopOut == null || track.loopOut <= track.loopIn;
  $<HTMLButtonElement>("#dj-loop-clear").disabled = track.loopIn == null && track.loopOut == null;
  for (let i = 0; i < 4; i += 1) {
    const button = $<HTMLButtonElement>(`#dj-cue-${i}`);
    const value = track.cues?.[i];
    setText(button, `Cue ${i + 1}\n${value == null ? "—" : formatTime(value)}`);
    button.classList.toggle("is-set", value != null);
    button.disabled = !hasTrack;
  }
  const rate = $<HTMLSelectElement>("#dj-rate");
  const crossfade = $<HTMLSelectElement>("#dj-crossfade");
  rate.value = String(player.playbackRateValue);
  crossfade.value = String(player.crossfadeSetting);
  const plan = player.currentTransition;
  setText($("#dj-crossfade-status"), player.crossfadeSetting !== "auto"
    ? `Mezcla fija: ${player.crossfade / 1000} s`
    : player.isAnalyzingTransition
      ? "Analizando entrada y final de la canción…"
      : plan
        ? `Mezcla: ${plan.crossfadeMs / 1000} s · cambio a ${formatTime(plan.transitionAt)}${plan.startAt ? ` · entrada a ${formatTime(plan.startAt)}` : ""}`
        : "Mezcla automática: 6 s");
  renderEq();
}

function formatFrequency(hz: number): string {
  return hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`;
}

function formatGain(value: number): string {
  return `${value > 0 ? "+" : ""}${value} dB`;
}

function updateEqControls(): void {
  EQ_BANDS.forEach((frequency, index) => {
    const input = $<HTMLInputElement>(`#eq-band-${index}`);
    const output = $<HTMLOutputElement>(`#eq-value-${index}`);
    if (document.activeElement !== input || Number(input.value) !== eqDraft[index]) input.value = String(eqDraft[index]);
    input.setAttribute("aria-valuetext", formatGain(eqDraft[index]));
    output.textContent = formatGain(eqDraft[index]);
  });
  const preset = $<HTMLSelectElement>("#eq-preset");
  preset.value = Object.entries(EQ_PRESETS).find(([, values]) => values.every((value, index) => value === eqDraft[index]))?.[0] ?? "custom";
}

function renderEq() {
  const container = $<HTMLElement>("#eq-bands");
  if (container.children.length !== EQ_BANDS.length) {
    container.innerHTML = EQ_BANDS.map((frequency, index) => `
      <div class="eq-band">
        <label for="eq-band-${index}">${formatFrequency(frequency)}</label>
        <input id="eq-band-${index}" type="range" min="-12" max="12" step="1" value="0" orient="vertical" aria-label="${formatFrequency(frequency)}" />
        <output id="eq-value-${index}" for="eq-band-${index}">0 dB</output>
      </div>`).join("");
    EQ_BANDS.forEach((_, index) => {
      const input = $<HTMLInputElement>(`#eq-band-${index}`);
      input.oninput = () => {
        eqDraft[index] = Number(input.value);
        updateEqControls();
      };
      input.onchange = () => void applyEqDraft();
    });
  }
  updateEqControls();
  const disabled = !player.current || player.eqIsPending;
  const toggle = $<HTMLButtonElement>("#eq-toggle");
  toggle.disabled = disabled;
  toggle.setAttribute("aria-checked", String(player.eqIsEnabled));
  toggle.classList.toggle("active", player.eqIsEnabled);
  toggle.setAttribute("aria-busy", String(player.eqIsPending));
  const label = toggle.querySelector<HTMLElement>("span:last-child");
  if (label) label.textContent = player.eqIsPending ? "Aplicando…" : player.eqIsEnabled ? "Activado" : "Desactivado";
  container.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.disabled = disabled; });
  $<HTMLSelectElement>("#eq-preset").disabled = disabled;
  $<HTMLButtonElement>("#eq-reset").disabled = disabled;
  setText($("#eq-status"), player.eqIsPending
    ? "Aplicando el ecualizador…"
    : player.eqMessage
      ? player.eqMessage
      : player.eqIsEnabled
        ? "Ecualizador activo · audio procesado por el proxy local."
        : "Desactivado · stream normal.");
  $("#eq-status").classList.toggle("field-status--error", Boolean(player.eqMessage));
}

async function applyEqDraft() {
  const ok = await player.setEqGains(eqDraft);
  if (!ok) eqDraft = player.eqValues;
  renderEq();
}

function setLoopPoint(point: "in" | "out") {
  const track = player.current;
  if (!track) return;
  const memory = currentDjTrack();
  if (point === "in") memory.loopIn = player.audio.currentTime;
  else memory.loopOut = player.audio.currentTime;
  if (memory.loopIn != null && memory.loopOut != null && memory.loopOut <= memory.loopIn) memory.loopEnabled = false;
  saveDjTracks();
  renderDj();
  showToast(`${point === "in" ? "Entrada" : "Salida"} del loop fijada`, "success");
}

function toggleLoop() {
  const memory = currentDjTrack();
  if (memory.loopIn == null || memory.loopOut == null || memory.loopOut <= memory.loopIn) return;
  memory.loopEnabled = !memory.loopEnabled;
  saveDjTracks();
  renderDj();
  showToast(memory.loopEnabled ? "Loop activado" : "Loop desactivado", "success");
}

function clearLoop() {
  const memory = currentDjTrack();
  memory.loopIn = undefined;
  memory.loopOut = undefined;
  memory.loopEnabled = false;
  saveDjTracks();
  renderDj();
  showToast("Loop eliminado", "info");
}

function useCue(index: number, clear = false) {
  const track = player.current;
  if (!track) return;
  const memory = currentDjTrack();
  const cues = memory.cues ?? [null, null, null, null];
  if (clear) {
    cues[index] = null;
    showToast(`Cue ${index + 1} eliminado`, "info");
  } else if (cues[index] == null) {
    cues[index] = player.audio.currentTime;
    showToast(`Cue ${index + 1} fijado en ${formatTime(cues[index]!)}`, "success");
  } else {
    const duration = player.audio.duration;
    if (Number.isFinite(duration) && duration > 0) player.seek(cues[index]! / duration);
  }
  memory.cues = cues;
  saveDjTracks();
  renderDj();
}

function djSeedTracks(): Track[] {
  const seen = new Set<string>();
  return [...liked, ...recent, ...results, ...player.tracks, ...player.recentTracks, ...player.localPlaylistEntries.flatMap((playlist) => playlist.tracks)]
    .filter((track) => {
      if (!track.id || seen.has(track.id) || dislikedIds.has(track.id)) return false;
      seen.add(track.id);
      return true;
    })
    .slice(0, 50);
}

function shuffleTracks(tracks: Track[]): Track[] {
  const shuffled = [...tracks];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const target = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[target]] = [shuffled[target], shuffled[index]];
  }
  return shuffled;
}

function renderDjSession() {
  const button = $<HTMLButtonElement>("#btn-dj-start");
  const state = djSessionBusy ? "busy" : djSessionActive ? "active" : "idle";
  const status = $<HTMLElement>("#dj-session-status");
  setText(status, djSessionBusy
    ? "Preparando la mezcla automática…"
    : djSessionActive
      ? "Mezcla automática activa con cola continua."
      : "Inicia la mezcla automática desde el botón DJ de la barra lateral.");
  if (button.dataset.sessionState === state) return;
  button.dataset.sessionState = state;
  button.disabled = djSessionBusy;
  button.classList.toggle("active", djSessionActive);
  setAttr(button, "aria-pressed", String(djSessionActive));
  setAttr(button, "aria-busy", String(djSessionBusy));
  const label = djSessionBusy ? "Preparando DJ…" : djSessionActive ? "Detener DJ" : "Iniciar DJ";
  const description = djSessionBusy ? "Preparando la mezcla automática" : djSessionActive ? "Detener la mezcla automática" : "Iniciar una mezcla automática";
  setText($("#dj-start-label"), label);
  setAttr(button, "aria-label", label);
  button.title = description;
  const iconBox = button.querySelector<HTMLElement>(".sidebar__dj-icon");
  if (iconBox) iconBox.innerHTML = djSessionBusy
    ? '<span class="spinner spinner--button"></span>'
    : icon(djSessionActive ? "Pause" : "Blend", 17);
}

function stopDjSession(notify = true) {
  if (!djSessionActive && !djSessionBusy) return;
  djSessionActive = false;
  djSessionBusy = false;
  player.stop();
  const previous = djSessionPrevious;
  djSessionPrevious = null;
  if (previous) {
    if (previous.crossfade === "auto") player.setAutoCrossfade();
    else player.setCrossfade(previous.crossfade);
    player.setRepeat(previous.repeat);
  }
  renderDjSession();
  if (notify) showToast("DJ detenido", "info");
}

async function startDjSession() {
  if (djSessionBusy) return;
  if (djSessionActive) {
    stopDjSession();
    return;
  }
  const seeds = djSeedTracks();
  if (!seeds.length) {
    showToast("Busca una canción para iniciar DJ", "info");
    searchInput.focus();
    return;
  }
  djSessionBusy = true;
  djSessionActive = true;
  djSessionPrevious = { crossfade: player.crossfadeSetting, repeat: player.repeatMode };
  resetRecommendations();
  player.setAutoCrossfade();
  player.setRepeat("all");
  renderDjSession();
  debug("dj:start", { tracks: seeds.length, crossfade: player.crossfade });
  try {
    await player.playSession(shuffleTracks(seeds));
    if (!player.isPlaying) throw new Error(player.lastError ?? "No se pudo iniciar la reproducción");
    renderQueue();
    void ensureSuggestions(player.current!);
    showToast("DJ iniciado · mezcla automática", "success");
  } catch (error) {
    stopDjSession(false);
    showToast(`No se pudo iniciar DJ: ${error instanceof Error ? error.message : String(error)}`, "error");
  } finally {
    djSessionBusy = false;
    renderDjSession();
  }
}

app.innerHTML = `
  <div class="app">
    <header class="titlebar" data-tauri-drag-region>
      <div class="titlebar__brand" data-tauri-drag-region>
        <img class="brand-mark" src="/sonqo-mark.svg" alt="" width="18" height="18" />
        <span class="brand-wordmark">Sonqo</span>
      </div>
      <div class="titlebar__actions">
        <button class="win-btn" id="btn-mini" title="Mini reproductor">${icon("Minimize2", 14)}</button>
        <button class="win-btn" id="win-min" title="Minimizar">${icon("Minus", 14)}</button>
        <button class="win-btn" id="win-max" title="Maximizar">${icon("Square", 13)}</button>
        <button class="win-btn win-btn--close" id="win-close" title="Cerrar">${icon("X", 15)}</button>
      </div>
    </header>

    <div class="shell">
      <aside class="sidebar">
        <div class="search-wrap">
          <div class="search">
            <span class="search__icon">${icon("Search", 16)}</span>
            <input id="search-input" type="text" placeholder="Buscar música" autocomplete="off" />
          </div>
          <div class="search-suggestions" id="search-suggestions" hidden></div>
        </div>
        <nav class="nav">
          <button class="nav__item active" data-view="home">
            <span>${icon("House", 16)}</span> Inicio
          </button>
          <button class="nav__item" data-view="search">
            <span>${icon("Search", 16)}</span> Buscar
          </button>
          <button class="nav__item" data-view="library">
            <span>${icon("ListMusic", 16)}</span> Biblioteca
          </button>
        </nav>
        <button class="sidebar__dj" id="btn-dj-start" aria-pressed="false" title="Iniciar una mezcla automática">
          <span class="sidebar__dj-icon">${icon("Blend", 17)}</span>
          <span id="dj-start-label">Iniciar DJ</span>
        </button>
        <div class="sidebar__section-label">TU CUENTA</div>
        <button class="sidebar__account" id="cookies-btn">
          <span class="account-icon">${icon("UserRound", 15)}</span>
          <span id="account-label">Sin iniciar sesión</span>
        </button>
        <button class="sidebar__account" id="privacy-btn">
          <span class="account-icon">${icon("ShieldCheck", 15)}</span>
          <span>Privacidad y datos</span>
        </button>
        <button class="sidebar__account" id="shortcuts-btn">
          <span class="account-icon">${icon("Keyboard", 15)}</span>
          <span>Atajos de teclado</span>
        </button>
        <div class="sidebar__hint">
          Pulsa <kbd>Espacio</kbd> para reproducir o pausar. Las teclas multimedia también funcionan.
        </div>
      </aside>

      <main class="content" id="content"></main>

      <aside class="queue-panel hidden" id="queue-panel">
        <div class="queue-panel__head">
          <strong>Cola de reproducción</strong>
          <div class="queue-panel__tools">
            <button class="btn-ghost" id="queue-clear" title="Quitar las canciones pendientes" aria-label="Limpiar canciones pendientes">Limpiar</button>
            <button class="icon-btn" id="queue-close" title="Cerrar cola" aria-label="Cerrar cola de reproducción">${icon("X", 15)}</button>
          </div>
        </div>
        <div class="queue-panel__list" id="queue-list"></div>
      </aside>

      <aside class="lyrics-panel hidden" id="lyrics-panel">
        <div class="queue-panel__head">
          <strong>Letra</strong>
          <button class="icon-btn" id="lyrics-close" title="Cerrar letra" aria-label="Cerrar letra">${icon("X", 15)}</button>
        </div>
        <div class="lyrics-panel__body" id="lyrics-body">
          <p class="lyrics-empty">La letra aparecerá aquí cuando esté disponible.</p>
        </div>
      </aside>
    </div>

    <footer class="player">
      <div class="now-playing" role="group" aria-label="Reproducción actual">
        <div class="now-playing__art">
          <img id="np-cover" class="cover now-playing__cover" data-cover-size="56" alt="" />
          <span class="cover-like" id="np-liked" data-like-id="" role="img" aria-label="Sin Me gusta">${icon("Heart", 12)}</span>
          <div class="eq" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="now-playing__text">
          <button class="now-playing__title" id="np-title" title="Abrir álbum" disabled>Nada en reproducción</button>
          <button class="now-playing__artist" id="np-artist" data-artist-picker title="Abrir artista" aria-haspopup="menu" aria-expanded="false" disabled>&nbsp;</button>
        </div>
        <div class="now-playing__actions">
          <button class="icon-btn" id="np-open" title="Abrir reproducción completa" aria-label="Abrir reproducción completa">${icon("Expand", 15)}</button>
          <button class="icon-btn small" id="btn-dislike" title="No me gusta">${icon("ThumbsDown", 15)}</button>
          <button class="icon-btn small" id="btn-like" title="Me gusta">${icon("ThumbsUp", 15)}</button>
        </div>
      </div>
      <div class="transport">
        <div class="transport__buttons">
          <button class="icon-btn" id="btn-shuffle" title="Aleatorio">${icon("Shuffle", 15)}</button>
          <button class="icon-btn" id="btn-mix" title="Mezcla: 3 s">${icon("Blend", 16)}</button>
          <button class="icon-btn" id="btn-prev" title="Anterior">${icon("SkipBack", 16)}</button>
          <button class="play-btn" id="btn-play" title="Reproducir">${icon("Play", 15)}</button>
          <button class="icon-btn" id="btn-next" title="Siguiente">${icon("SkipForward", 16)}</button>
          <button class="icon-btn" id="btn-repeat" title="Repetir">${icon("Repeat", 15)}</button>
          <button class="icon-btn hidden" id="btn-retry" title="Reintentar">${icon("RotateCcw", 15)}</button>
        </div>
        <div class="progress">
          <span class="progress__time" id="time-current">0:00</span>
          <label class="sr-only" for="seek">Progreso de reproducción</label>
          <input type="range" id="seek" min="0" max="1000" value="0" />
          <span class="seek-preview" id="seek-preview" hidden></span>
          <span class="progress__time" id="time-total">0:00</span>
        </div>
        <div class="error" id="player-error"></div>
      </div>
      <div class="volume">
        <div class="volume__tools">
          <button class="icon-btn" id="btn-lyrics" title="Letra">${icon("Captions", 16)}</button>
          <button class="icon-btn" id="btn-queue" title="Cola">${icon("ListMusic", 16)}</button>
          <button class="icon-btn" id="btn-sleep" title="Temporizador de sueño">${icon("Timer", 16)}</button>
          <span class="sleep-label" id="sleep-label"></span>
          <button class="icon-btn" id="btn-pin" title="Siempre arriba">${icon("Pin", 16)}</button>
        </div>
        <div class="volume__slider">
          <span class="volume__icon">${icon("Volume2", 16)}</span>
          <label class="sr-only" for="volume">Volumen</label>
          <input type="range" id="volume" min="0" max="1" step="0.01" />
        </div>
      </div>
    </footer>
  </div>

  <div class="toast hidden" id="toast" role="status" aria-live="polite"></div>
  <div class="accent-wave" id="accent-wave" aria-hidden="true"></div>
  <div class="context-menu" id="context-menu" role="menu" hidden></div>

  <section class="np-view hidden" id="np-view" role="dialog" aria-modal="true" tabindex="-1" aria-label="Reproduciendo ahora">
    <div class="np-view__backdrop" aria-hidden="true"><img id="np-view-backdrop" alt="" /></div>
    <div class="np-view__scrim" aria-hidden="true"></div>
    <button class="np-view__close" id="np-back" aria-label="Cerrar pantalla de reproducción">${icon("ChevronDown", 20)}</button>
    <div class="np-view__layout">
      <div class="np-view__left">
        <div class="np-view__block">
          <div class="np-view__cover"><img id="np-view-cover" alt="" /></div>
          <div class="np-view__meta">
            <span class="np-view__greeting">Reproduciendo ahora</span>
            <h1 class="np-view__title" id="np-view-title"></h1>
            <div class="np-view__songline">
              <button class="np-view__artist" id="np-view-artist" type="button" data-artist-picker aria-haspopup="menu" aria-expanded="false"></button>
              <button class="np-ctrl" data-np-action="like" aria-label="Me gusta">${icon("Heart", 16)}</button>
            </div>
          </div>
          <div class="np-view__wave-wrap">
            <div class="wave-strip np-view__wave" id="np-wave" aria-hidden="true">
              <canvas class="wave-strip__canvas" id="np-wave-canvas"></canvas>
              <span class="wave-strip__layer wave-strip__layer--base"></span>
              <span class="wave-strip__layer wave-strip__layer--fill"></span>
            </div>
            <span class="np-wave-tip" id="np-wave-tip" hidden></span>
            <input type="range" class="np-wave-input" id="np-seek" min="0" max="1000" value="0" step="1" aria-label="Progreso de reproducción" aria-valuetext="0:00 de 0:00" />
            <div class="np-view__times"><span id="np-time-current">0:00</span><div class="np-view__ab-status"><button id="np-ab-a" data-ab-jump="a" title="Ir al punto A">A —</button><button id="np-ab-b" data-ab-jump="b" title="Ir al punto B">B —</button></div><span id="np-time-total">0:00</span></div>
          </div>
          <div class="np-view__controls">
            <button class="np-ctrl" data-np-action="shuffle" aria-label="Aleatorio">${icon("Shuffle", 16)}</button>
            <button class="np-ctrl" data-np-action="prev" aria-label="Anterior">${icon("SkipBack", 18)}</button>
            <button class="np-play" data-np-action="play" aria-label="Reproducir">${icon("Play", 20)}</button>
            <button class="np-ctrl" data-np-action="next" aria-label="Siguiente">${icon("SkipForward", 18)}</button>
            <button class="np-ctrl" data-np-action="repeat" aria-label="Repetir">${icon("Repeat", 16)}</button>
            <div class="np-view__volume"><span>${icon("Volume2", 16)}</span><input type="range" id="np-volume" min="0" max="1" step="0.01" aria-label="Volumen" /></div>
            <button class="np-ctrl" data-np-action="queue" aria-label="Cola de reproducción">${icon("ListMusic", 16)}</button>
          </div>
        </div>
      </div>
      <div class="np-view__detail"><div class="np-view__lyrics" id="np-lyrics"></div></div>
    </div>
  </section>

  <div class="modal hidden" id="shortcuts-modal" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
    <div class="modal__box">
      <div class="modal__head">
        <h2 id="shortcuts-title">Atajos de teclado</h2>
        <button class="icon-btn" id="shortcuts-close" title="Cerrar atajos" aria-label="Cerrar atajos de teclado">${icon("X", 15)}</button>
      </div>
      <div class="shortcuts-grid">
        <span>Espacio</span><span>Reproducir / pausar</span>
        <span>Flecha izquierda</span><span>Retroceder 5 s</span>
        <span>Flecha derecha</span><span>Avanzar 5 s</span>
        <span>Teclas multimedia</span><span>Reproducir/pausar, anterior y siguiente</span>
        <span>Ctrl + K</span><span>Ir a la búsqueda</span>
        <span>A / B</span><span>Fijar puntos de comparación</span>
        <span>Mayús + A / B</span><span>Saltar al punto A o B</span>
        <span>Esc</span><span>Cerrar ventanas emergentes</span>
      </div>
      <label class="progress-style" for="playback-rate">Velocidad de reproducción</label>
      <select class="progress-style" id="playback-rate">
        <option value="0.75">0.75x</option>
        <option value="1">1x</option>
        <option value="1.25">1.25x</option>
        <option value="1.5">1.5x</option>
        <option value="1.75">1.75x</option>
        <option value="2">2x</option>
      </select>
      <label class="progress-style" for="normalization-mode">Normalización de volumen</label>
      <select class="progress-style" id="normalization-mode">
        <option value="0">Desactivada</option>
        <option value="-14">−14 LUFS</option>
        <option value="-16">−16 LUFS</option>
      </select>
      <section class="output-settings" aria-labelledby="output-device-label">
        <div class="output-settings__head">
          <label class="progress-style" for="output-device" id="output-device-label">Dispositivo de salida</label>
          <button class="btn-ghost" id="output-authorize" type="button" hidden>Elegir y autorizar…</button>
        </div>
        <select class="progress-style" id="output-device" aria-describedby="output-device-status">
          <option value="">Predeterminado del sistema</option>
        </select>
        <p class="field-status" id="output-device-status" role="status" aria-live="polite">Buscando dispositivos…</p>
      </section>
      <div class="ab-panel">
        <div class="ab-panel__head"><strong>Puntos A-B</strong><span id="ab-track-name">Sin canción</span></div>
        <div class="ab-panel__points">
          <div><b>A</b><span id="ab-a-value">—</span><button class="btn-secondary" id="ab-set-a">Fijar A</button><button class="btn-secondary" id="ab-jump-a">Ir a A</button></div>
          <div><b>B</b><span id="ab-b-value">—</span><button class="btn-secondary" id="ab-set-b">Fijar B</button><button class="btn-secondary" id="ab-jump-b">Ir a B</button></div>
        </div>
        <div class="modal__actions modal__actions--top"><button class="btn-secondary" id="ab-swap">Intercambiar</button><button class="btn-secondary" id="ab-clear">Eliminar</button></div>
      </div>
      <label class="progress-style" for="backup-path">Respaldo (archivo .json)</label>
      <input id="backup-path" class="progress-style" type="text" placeholder="C:\\Users\\tu-usuario\\yt-music-backup.json" />
      <div class="modal__actions">
        <button class="btn-secondary" id="btn-dj">Controles DJ</button>
        <button class="btn-secondary" id="btn-stats">Resumen de escucha</button>
        <button class="btn-secondary" id="btn-export">Exportar datos</button>
        <button class="btn-secondary" id="btn-import">Importar datos</button>
      </div>
    </div>
  </div>

  <div class="modal hidden" id="stats-modal" role="dialog" aria-modal="true" aria-labelledby="stats-title">
    <div class="modal__box">
      <div class="modal__head">
        <h2 id="stats-title">Resumen de escucha</h2>
        <button class="icon-btn" id="stats-close" title="Cerrar resumen" aria-label="Cerrar resumen de escucha">${icon("X", 15)}</button>
      </div>
      <div id="stats-body"></div>
    </div>
  </div>

  <div class="modal hidden" id="dj-modal" role="dialog" aria-modal="true" aria-labelledby="dj-title">
    <div class="modal__box modal__box--dj">
      <div class="modal__head">
        <h2 id="dj-title">Controles DJ</h2>
        <button class="icon-btn" id="dj-close" title="Cerrar controles DJ" aria-label="Cerrar controles DJ">${icon("X", 15)}</button>
      </div>
      <p class="modal__text">Canción: <strong id="dj-track-name">Sin canción</strong></p>
      <p class="modal__text" id="dj-session-status" role="status" aria-live="polite">Inicia la mezcla automática desde el botón DJ de la barra lateral.</p>
      <div class="dj-grid">
        <section class="dj-section">
          <h3>Loop</h3>
          <div class="dj-loop-values"><span>Entrada <b id="dj-loop-in">—</b></span><span>Salida <b id="dj-loop-out">—</b></span></div>
          <div class="modal__actions modal__actions--top"><button class="btn-secondary" id="dj-loop-in-set">Marcar entrada</button><button class="btn-secondary" id="dj-loop-out-set">Marcar salida</button></div>
          <div class="modal__actions modal__actions--top"><button class="btn-secondary" id="dj-loop-toggle">Activar loop</button><button class="btn-secondary" id="dj-loop-clear">Eliminar</button></div>
        </section>
        <section class="dj-section">
          <h3>Hot cues</h3>
          <div class="dj-cues">
            <button class="btn-secondary" id="dj-cue-0">Cue 1<br>—</button>
            <button class="btn-secondary" id="dj-cue-1">Cue 2<br>—</button>
            <button class="btn-secondary" id="dj-cue-2">Cue 3<br>—</button>
            <button class="btn-secondary" id="dj-cue-3">Cue 4<br>—</button>
          </div>
          <p class="modal__text">Clic fija o salta. Alt + clic elimina.</p>
        </section>
        <section class="dj-section">
          <h3>Tempo</h3>
          <label class="sr-only" for="dj-rate">Velocidad de reproducción</label>
          <select class="progress-style" id="dj-rate">
            <option value="0.75">0.75x</option><option value="1">1x</option><option value="1.25">1.25x</option><option value="1.5">1.5x</option><option value="1.75">1.75x</option><option value="2">2x</option>
          </select>
        </section>
        <section class="dj-section">
          <h3>Crossfade</h3>
          <label class="sr-only" for="dj-crossfade">Duración del crossfade</label>
          <select class="progress-style" id="dj-crossfade"><option value="auto">Automática (analiza canción)</option><option value="0">Desactivado</option><option value="3000">3 s</option><option value="6000">6 s</option><option value="9000">9 s</option></select>
          <p class="modal__text" id="dj-crossfade-status">Mezcla automática: 6 s</p>
        </section>
      </div>
      <section class="eq-section" aria-labelledby="eq-heading">
        <div class="eq-section__head">
          <div><h3 id="eq-heading">${icon("SlidersHorizontal", 16)} Ecualizador</h3><p class="modal__text">10 bandas · Ajuste de −12 a +12 dB</p></div>
          <button class="eq-switch" id="eq-toggle" type="button" role="switch" aria-checked="false" disabled><span></span><span>Desactivado</span></button>
        </div>
        <div class="eq-toolbar">
          <label class="progress-style" for="eq-preset">Preajuste</label>
          <select class="progress-style" id="eq-preset" disabled>
            <option value="flat">Plano</option>
            <option value="voice">Voz</option>
            <option value="bass">Graves</option>
            <option value="treble">Agudos</option>
            <option value="custom" hidden>Personalizado</option>
          </select>
          <button class="btn-secondary" id="eq-reset" type="button" disabled>${icon("RotateCcw", 15)} Restablecer</button>
        </div>
        <div class="eq-bands" id="eq-bands"></div>
        <p class="field-status" id="eq-status" role="status" aria-live="polite">Desactivado · stream normal.</p>
      </section>
    </div>
  </div>

  <div class="modal hidden" id="cookies-modal" role="dialog" aria-modal="true" aria-labelledby="cookies-title">
    <div class="modal__box">
      <div class="modal__head">
        <h2 id="cookies-title">Iniciar sesión</h2>
        <button class="icon-btn" id="cookies-close" title="Cerrar sesión" aria-label="Cerrar configuración de sesión">${icon("X", 15)}</button>
      </div>
      <p class="modal__text">
        Inicia sesión con tu cuenta de Google en una ventana integrada en la app (sin abrir
        otro navegador). Cuando veas YouTube Music con tu usuario, pulsa «Ya inicié sesión»
        y guardaremos la sesión. También puedes pegar la ruta de un <code>cookies.txt</code> propio.
      </p>
      <div class="modal__actions modal__actions--top">
        <button class="btn-primary" id="btn-login">Abrir ventana de inicio de sesión</button>
      </div>
      <div class="login-status hidden" id="login-status">
        <span>Inicia sesión en la ventana abierta y vuelve aquí.</span>
        <button class="btn-secondary" id="btn-login-done">Ya inicié sesión</button>
      </div>
      <label class="sr-only" for="cookies-path">Ruta del archivo de cookies</label>
      <input id="cookies-path" type="text" placeholder="O pega aquí la ruta de cookies.txt" />
      <div class="modal__actions">
        <button class="btn-danger" id="cookies-clear">Desconectar cuenta</button>
        <button class="btn-secondary" id="cookies-save">Guardar ruta</button>
      </div>
    </div>
  </div>

  <div class="modal hidden" id="privacy-modal" role="dialog" aria-modal="true" aria-labelledby="privacy-title" aria-describedby="privacy-description">
    <div class="modal__box">
      <div class="modal__head">
        <h2 id="privacy-title">Privacidad y datos</h2>
        <button class="icon-btn" id="privacy-close" aria-label="Cerrar privacidad y datos">${icon("X", 15)}</button>
      </div>
      <p class="modal__text" id="privacy-description">Controla los datos guardados en este dispositivo. Las playlists locales y tus preferencias no se eliminan salvo que indiques lo contrario.</p>
      <div class="privacy-actions">
        <button class="btn-danger" id="privacy-history" type="button">${icon("History", 16)} Borrar historial</button>
        <button class="btn-danger" id="privacy-cookies" type="button">${icon("UserRound", 16)} Borrar cookies</button>
        <button class="btn-secondary" id="privacy-cache" type="button">${icon("Trash2", 16)} Borrar caché</button>
      </div>
      <p class="field-status" id="privacy-status" role="status" aria-live="polite"></p>
      <div class="diagnostics-export">
        <label class="progress-style" for="diagnostics-path">Diagnóstico exportable (archivo .txt o .log)</label>
        <input id="diagnostics-path" class="progress-style" type="text" autocomplete="off" spellcheck="false" aria-describedby="diagnostics-help" />
        <p class="field-status" id="diagnostics-help">Extensiones permitidas: .txt o .log.</p>
        <button class="btn-primary" id="diagnostics-export" type="button">${icon("Download", 16)} Exportar diagnóstico</button>
      </div>
    </div>
  </div>

  <div class="modal hidden" id="playlist-editor-modal" role="dialog" aria-modal="true" aria-labelledby="playlist-editor-title" aria-describedby="playlist-editor-description">
    <div class="modal__box">
      <div class="modal__head">
        <h2 id="playlist-editor-title">Crear playlist local</h2>
        <button class="icon-btn" id="playlist-editor-close" aria-label="Cerrar editor de playlist">${icon("X", 15)}</button>
      </div>
      <form id="playlist-editor-form">
        <p class="modal__text" id="playlist-editor-description">Usa un nombre fácil de reconocer. Esta playlist se guardará solo en este dispositivo.</p>
        <label class="progress-style" for="playlist-name">Nombre de la playlist</label>
        <input id="playlist-name" type="text" maxlength="120" required autocomplete="off" aria-describedby="playlist-editor-error" />
        <p class="field-error" id="playlist-editor-error" role="alert"></p>
        <div class="modal__actions">
          <button class="btn-secondary" id="playlist-editor-cancel" type="button">Cancelar</button>
          <button class="btn-primary" id="playlist-editor-submit" type="submit">Crear playlist</button>
        </div>
      </form>
    </div>
  </div>

  <div class="modal hidden" id="playlist-picker-modal" role="dialog" aria-modal="true" aria-labelledby="playlist-picker-title" aria-describedby="playlist-picker-track">
    <div class="modal__box">
      <div class="modal__head">
        <h2 id="playlist-picker-title">Añadir a una playlist local</h2>
        <button class="icon-btn" id="playlist-picker-close" aria-label="Cerrar selector de playlists">${icon("X", 15)}</button>
      </div>
      <p class="modal__text" id="playlist-picker-track"></p>
      <div class="playlist-picker__list" id="playlist-picker-list"></div>
      <div class="modal__actions"><button class="btn-primary" id="playlist-picker-create" type="button">${icon("Plus", 16)} Crear nueva playlist</button></div>
    </div>
  </div>

  <div class="modal modal--replacement hidden" id="replacement-modal" role="dialog" aria-modal="true" aria-labelledby="replacement-title" aria-describedby="replacement-description">
    <div class="modal__box modal__box--replacement">
      <div class="modal__head">
        <h2 id="replacement-title">Elige una versión disponible</h2>
        <button class="icon-btn" id="replacement-close" aria-label="Cerrar">${icon("X", 15)}</button>
      </div>
      <p class="modal__text" id="replacement-description">La publicación original no está disponible. Estas opciones coinciden en título, artistas y duración, y ya tienen audio reproducible.</p>
      <div class="replacement-list" id="replacement-list"></div>
    </div>
  </div>
`;

const $ = <T extends HTMLElement>(selector: string) => app.querySelector<T>(selector)!;
const content = $<HTMLDivElement>("#content");
const searchInput = $<HTMLInputElement>("#search-input");
const queuePanel = $<HTMLElement>("#queue-panel");

function carouselHtml(title: string, tracks: Track[], key: string): string {
  if (!tracks.length) return "";
  return `
    <section class="home-carousel" data-carousel="${key}">
      <div class="home-carousel__head">
        <h2 class="home-carousel__title">${escapeHtml(title)}</h2>
        <button class="home-carousel__all" data-expand="${key}">Ver todos</button>
      </div>
      <div class="home-carousel__body">
        <button class="home-carousel__arrow home-carousel__arrow--left" data-scroll="-1" aria-label="Anterior">${icon("ChevronLeft", 20)}</button>
        <div class="home-carousel__viewport">
          <div class="home-carousel__track">
            ${tracks
              .map(
                (track, index) => `
              <article class="home-carousel-card" data-track="${key}:${index}">
                <div class="home-carousel-card__art">
                  <img ${coverAttrs(track, 180, "home-carousel-card__img")} alt="" loading="lazy" decoding="async" />
                  ${likeBadge(track.id)}
                  ${addBadge(key, index)}
                  <button type="button" class="home-carousel-card__play" data-track-play="${key}:${index}" title="Reproducir" aria-label="Reproducir ${escapeHtml(track.title)}">${icon("Play", 18)}</button>
                </div>
                <span class="home-carousel-card__title">${escapeHtml(track.title)}</span>
                <span class="home-carousel-card__artist">${escapeHtml(track.artist)}</span>
              </article>`,
              )
              .join("")}
          </div>
        </div>
        <button class="home-carousel__arrow home-carousel__arrow--right" data-scroll="1" aria-label="Siguiente">${icon("ChevronRight", 20)}</button>
      </div>
    </section>`;
}

function topArtists(): [string, Track[]][] {
  const groups = new Map<string, Track[]>();
  for (const track of liked) {
    for (const artist of trackArtists(track)) {
      const list = groups.get(artist.name) ?? [];
      list.push(track);
      groups.set(artist.name, list);
    }
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 8);
}

function artistIdForGroup(name: string, tracks: Track[]): string | null {
  for (const track of tracks) {
    const artist = trackArtists(track).find((item) => item.name === name && item.id);
    if (artist?.id) return artist.id;
  }
  return null;
}

function artistsHtml(): string {
  if (!liked.length) return "";
  const artists = topArtists();
  return `
    <section class="home-artists">
      <div class="home-carousel__head">
        <h2 class="home-carousel__title">Tus artistas</h2>
      </div>
      <div class="home-artists__grid">
        ${artists
          .map(
            ([artist, tracks], index) => `
          <button class="home-artist-card" data-artist="${index}" title="Abrir página de ${escapeHtml(artist)}">
            <img ${coverAttrs(tracks[0], 120)} alt="" loading="lazy" decoding="async" />
            <span class="home-artist-card__name">${escapeHtml(artist)}</span>
            <span class="home-artist-card__meta">${tracks.length} ${tracks.length === 1 ? "canción" : "canciones"}</span>
          </button>`,
          )
          .join("")}
      </div>
    </section>`;
}

function mosaicCard(title: string, tracks: Track[], key: string, iconName: string): string {
  const covers = tracks
    .slice(0, 4)
    .map(
      (track, index) => `
      <span class="home-mosaic-card__cover" style="--shift:${index * 14 - 21}px;--rot:${index * 3 - 4}deg">
        <img ${coverAttrs(track, 108, "home-mosaic-card__img")} alt="" loading="lazy" decoding="async" />
      </span>`,
    )
    .join("");
  return `
    <button class="home-mosaic-card ${covers ? "" : "home-mosaic-card--empty"}" data-jump="${key}" title="Ver ${escapeHtml(title)}">
      <span class="home-mosaic-card__collage">${covers}</span>
      ${covers ? "" : `<span class="home-mosaic-card__icon">${icon(iconName, 32)}</span>`}
      <span class="home-mosaic-card__body">
        <span class="home-mosaic-card__title">${escapeHtml(title)}</span>
        <span class="home-mosaic-card__meta">${tracks.length} canciones</span>
      </span>
    </button>`;
}

function detailTracks(): Track[] {
  if (!detailPage) return [];
  return detailPage.kind === "artist" ? detailPage.popular : detailPage.tracks;
}

function listFromKey(key?: string): Track[] {
  if (key === "liked") return liked;
  if (key === "recent") return recent;
  if (key === "detail") return detailTracks();
  if (key === "local") return player.localPlaylistEntries.find((playlist) => playlist.id === selectedLocalPlaylistId)?.tracks ?? [];
  return results;
}

function bindTrackRows(root: ParentNode) {
  const sections = root.querySelectorAll<HTMLElement>("[data-list]");
  const targets: { root: ParentNode; list: Track[] }[] = sections.length
    ? Array.from(sections).map((section) => ({
        root: section,
        list: listFromKey(section.dataset.list),
      }))
    : [{ root, list: listFromKey((root as HTMLElement).dataset?.list) }];

  for (const { root: scope, list } of targets) {
    scope.querySelectorAll<HTMLElement>(".track-row").forEach((row) => {
      const index = Number(row.dataset.index);
      const button = row.querySelector<HTMLButtonElement>("[data-play]");
      if (button) button.onclick = () => {
        debug("play:radio", { list: (scope as HTMLElement).dataset.list ?? "results", index, id: list[index]?.id ?? null });
        playIndependent(list[index]);
      };
      row.ondblclick = (event) => {
        if (event.button === 0 && !(event.target as HTMLElement).closest("button")) playIndependent(list[index]);
      };
      row.querySelectorAll<HTMLButtonElement>("[data-artist-id], [data-artist-name]").forEach((artistLink) => {
        artistLink.onclick = (event) => {
          event.stopPropagation();
          const id = artistLink.dataset.artistId;
          const name = artistLink.dataset.artistName;
          if (id) void openArtist(id);
          else if (name) void openArtistByName(name);
        };
      });
    });
    const playAll = scope.querySelector<HTMLButtonElement>("[data-playall]");
    if (playAll) playAll.onclick = () => void player.playQueue(list, 0);
    scope.querySelectorAll<HTMLButtonElement>("[data-playlist-add]").forEach((button) => {
      button.onclick = () => {
        const track = list[Number(button.dataset.playlistAdd)];
        if (track) openPlaylistPicker(track, button);
      };
    });
    if ((scope as HTMLElement).dataset.list === "local") {
      scope.querySelectorAll<HTMLButtonElement>("[data-local-remove]").forEach((button) => {
        button.onclick = () => {
          const id = selectedLocalPlaylistId;
          const track = list.find((entry) => entry.id === button.dataset.localRemove);
          if (!id || !track || !window.confirm(`¿Quitar «${track.title}» de esta playlist?`)) return;
          player.removeFromLocalPlaylist(id, track.id);
          renderContent();
          content.querySelector<HTMLElement>("#local-playlist-title")?.focus();
          showToast("Canción quitada de la playlist", "success");
        };
      });
    }
  }
}

function bindAddButtons() {
  document.querySelectorAll<HTMLElement>("[data-add]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      const [key, indexText] = (button.dataset.add ?? "").split(":");
      const index = Number(indexText);
      const list = listFromKey(key);
      const track = list[index];
      if (!track) return;
      player.addToQueue(track);
      renderQueue();
      showToast("Añadido a la cola", "success");
    };
  });
}

async function initPreline() {
  try {
    const { HSStaticMethods } = await import("preline");
    HSStaticMethods.autoInit();
  } catch {
    // Los componentes de Preline son opcionales; la UI sigue funcionando sin ellos.
  }
}

function applyColors(target: HTMLElement, url: string, global = false) {
  void getPalette(url).then((palette) => {
    target.style.setProperty("--hero-accent", palette.c1);
    target.style.setProperty("--hero-glow", `color-mix(in srgb, ${palette.c1} 22%, transparent)`);
    if (global) {
      target.style.setProperty("--c1", palette.c1);
      target.style.setProperty("--c2", palette.c2);
      target.style.setProperty("--c3", palette.c3);
      target.style.setProperty("--accent", palette.accent);
      target.style.setProperty("--accent-bright", palette.bright);
      target.style.setProperty("--text-on-accent", palette.text);
    }
  });
}

let recommendationPool: Track[] = [];
let recommendationBusy = false;
let recommendationGeneration = 0;
let recommendationSeedIndex = 0;
let recommendationRetryTimer = 0;
const requestedRecommendationSeeds = new Set<string>();

function resetRecommendations() {
  recommendationGeneration += 1;
  recommendationPool = [];
  recommendationBusy = false;
  recommendationSeedIndex = 0;
  requestedRecommendationSeeds.clear();
  window.clearTimeout(recommendationRetryTimer);
}

function normalized(value?: string | null): string {
  return (value ?? "").trim().toLocaleLowerCase("es");
}

function recommendationSeeds(anchor: Track): Track[] {
  const seen = new Set<string>();
  return [anchor, ...player.recentTracks, ...liked, ...recent, ...player.tracks]
    .filter((track) => {
      if (!track?.id || seen.has(track.id) || dislikedIds.has(track.id)) return false;
      seen.add(track.id);
      return true;
    });
}

function rankRecommendations(anchor: Track, limit: number): Track[] {
  const current = player.current ?? anchor;
  const next = player.tracks[player.currentIndex + 1];
  const currentArtists = new Set(trackArtists(current).map((artist) => normalized(artist.name)));
  const currentAlbum = normalized(current.album);
  const nextArtists = new Set(trackArtists(next).map((artist) => normalized(artist.name)));
  const nextAlbum = normalized(next?.album);
  const tasteTracks = [...liked, ...recent, ...player.recentTracks];
  const tasteArtists = new Set(tasteTracks.flatMap((track) => trackArtists(track).map((artist) => normalized(artist.name))));
  const tasteAlbums = new Set(tasteTracks.map((track) => normalized(track.album)));
  const scored = recommendationPool
    .filter((track) => !player.isSeen(track.id) && !dislikedIds.has(track.id))
    .map((track, index) => {
      const artists = trackArtists(track).map((artist) => normalized(artist.name));
      const album = normalized(track.album);
      const score =
        (artists.some((artist) => currentArtists.has(artist)) ? 6 : 0) +
        (album && album === currentAlbum ? 8 : 0) +
        (artists.some((artist) => nextArtists.has(artist)) ? 3 : 0) +
        (album && album === nextAlbum ? 4 : 0) +
        (artists.some((artist) => tasteArtists.has(artist)) ? 2 : 0) +
        (tasteAlbums.has(album) ? 2 : 0) -
        index * 0.02;
      return { track, artist: artists[0] ?? "", score };
    })
    .sort((a, b) => b.score - a.score);
  const selected: Track[] = [];
  const artistCounts = new Map<string, number>();
  for (const pass of [true, false]) {
    for (const item of scored) {
      if (selected.length >= limit) break;
      if (selected.some((track) => track.id === item.track.id)) continue;
      const count = artistCounts.get(item.artist) ?? 0;
      if (pass && count >= 2) continue;
      selected.push(item.track);
      artistCounts.set(item.artist, count + 1);
    }
    if (selected.length >= limit) break;
  }
  return selected;
}

function appendRecommendations(anchor: Track): number {
  const needed = Math.max(0, 20 - player.upcomingCount());
  if (!needed || !recommendationPool.length) return 0;
  const added = player.appendSuggestions(rankRecommendations(anchor, Math.min(15, needed)));
  recommendationPool = recommendationPool.filter((track) => !player.isSeen(track.id)).slice(0, 150);
  if (added) {
    renderQueue();
    player.prefetchNext();
  }
  return added;
}

async function ensureSuggestions(track: Track) {
  if (recommendationBusy || !player.needsSuggestions()) return;
  const generation = recommendationGeneration;
  recommendationBusy = true;
  debug("suggestions:start", { id: track.id, upcoming: player.upcomingCount() });
  try {
    appendRecommendations(track);
    for (let attempt = 0; attempt < 3 && player.needsSuggestions(); attempt += 1) {
      if (generation !== recommendationGeneration) return;
      const seeds = recommendationSeeds(player.current ?? track);
      if (!seeds.length) break;
      let seed = seeds[recommendationSeedIndex % seeds.length];
      let tries = 0;
      while (requestedRecommendationSeeds.has(seed.id) && tries < seeds.length) {
        recommendationSeedIndex += 1;
        seed = seeds[recommendationSeedIndex % seeds.length];
        tries += 1;
      }
      if (requestedRecommendationSeeds.has(seed.id)) break;
      requestedRecommendationSeeds.add(seed.id);
      recommendationSeedIndex += 1;
      const tracks = await api.suggestions(seed.id);
      if (generation !== recommendationGeneration) return;
      const known = new Set(recommendationPool.map((item) => item.id));
      for (const candidate of tracks) {
        if (known.has(candidate.id) || player.isSeen(candidate.id) || dislikedIds.has(candidate.id)) continue;
        recommendationPool.push(candidate);
        known.add(candidate.id);
      }
      appendRecommendations(player.current ?? track);
      debug("suggestions:ok", { id: seed.id, received: tracks.length, upcoming: player.upcomingCount() });
    }
  } catch (error) {
    debug("suggestions:error", { id: track.id, error: String(error) });
  } finally {
    if (generation === recommendationGeneration) recommendationBusy = false;
  }
  if (generation === recommendationGeneration && player.needsSuggestions()) {
    window.clearTimeout(recommendationRetryTimer);
    recommendationRetryTimer = window.setTimeout(() => {
      if (player.current) void ensureSuggestions(player.current);
    }, 10_000);
  }
}

function playIndependent(track?: Track) {
  if (!track) return;
  resetRecommendations();
  debug("play:radio", { id: track.id, title: track.title });
  void player.playRadio(track);
}

function applyHeroColor() {
  const hero = content.querySelector<HTMLElement>("#home-hero");
  const cover = hero?.querySelector<HTMLImageElement>("#home-hero-cover");
  if (hero && cover) applyColors(hero, cover.src);
}

let lastPointer: { x: number; y: number; at: number } | null = null;

function accentOrigin(): { x: number; y: number } {
  const cover = document.querySelector<HTMLElement>("#np-cover");
  if (lastPointer && Date.now() - lastPointer.at < 2000) {
    return { x: lastPointer.x, y: lastPointer.y };
  }
  if (!cover) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const rect = cover.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

function accentWave(c1: string, origin: { x: number; y: number }) {
  const wave = document.querySelector<HTMLElement>("#accent-wave");
  if (!wave) return;
  wave.style.setProperty("--wave-x", `${origin.x}px`);
  wave.style.setProperty("--wave-y", `${origin.y}px`);
  wave.style.setProperty("--wave-color", `color-mix(in srgb, ${c1} 30%, transparent)`);
  wave.classList.remove("accent-wave--active");
  void wave.offsetWidth;
  wave.classList.add("accent-wave--active");
}

let flashTimer = 0;
function applyGlobalAccent(track?: Track) {
  const root = document.documentElement;
  if (!track) {
    window.clearTimeout(flashTimer);
    document.querySelector(".app")?.classList.remove("theme-flash");
    $<HTMLElement>(".player").style.setProperty("--p", "0");
    $<HTMLElement>("#np-wave").style.setProperty("--p", "0");
    for (const name of ["--c1", "--c2", "--c3", "--accent", "--accent-bright", "--text-on-accent", "--hero-accent", "--hero-glow"]) {
      root.style.removeProperty(name);
    }
    return;
  }
  void getPalette(getCoverUrl(track, 56)).then((palette) => {
    accentWave(palette.c1, accentOrigin());
    const app = document.querySelector<HTMLElement>(".app");
    if (app) {
      window.clearTimeout(flashTimer);
      app.classList.remove("theme-flash");
      void app.offsetWidth;
      app.classList.add("theme-flash");
      flashTimer = window.setTimeout(() => app.classList.remove("theme-flash"), 700);
    }
    root.style.setProperty("--c1", palette.c1);
    root.style.setProperty("--c2", palette.c2);
    root.style.setProperty("--c3", palette.c3);
    root.style.setProperty("--accent", palette.accent);
    root.style.setProperty("--accent-bright", palette.bright);
    root.style.setProperty("--text-on-accent", palette.text);
    root.style.setProperty("--hero-accent", palette.c1);
    root.style.setProperty("--hero-glow", `color-mix(in srgb, ${palette.c1} 22%, transparent)`);
  });
}

/** Solo una portada visible y aún no cargada muestra el esqueleto de carga. */
const shimmerObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const image = entry.target as HTMLImageElement;
      if (entry.isIntersecting && !image.complete) image.classList.add("cover-loading");
      else image.classList.remove("cover-loading");
    }
  },
  { rootMargin: "120px" },
);
function bindShimmers() {
  shimmerObserver.disconnect();
  content.querySelectorAll<HTMLImageElement>("img.cover").forEach((image) => {
    if (!image.complete) shimmerObserver.observe(image);
  });
}

function localSuggestions(query: string): Track[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const track of [...recent, ...liked, ...player.tracks]) {
    if (seen.has(track.id)) continue;
    const haystack = `${track.title} ${track.artist} ${track.album ?? ""}`.toLowerCase();
    if (!haystack.includes(q)) continue;
    seen.add(track.id);
    out.push(track);
    if (out.length >= 6) break;
  }
  return out;
}

function renderSuggestions() {
  const box = $<HTMLElement>("#search-suggestions");
  const query = searchInput.value.trim();
  suggestIndex = -1;
  if (view === "search") {
    hideSuggestions();
    return;
  }
  const queries = query ? [] : recentQueries();
  const items = query ? localSuggestions(query) : [];
  if (!queries.length && !items.length) {
    hideSuggestions();
    return;
  }
  box.innerHTML = queries.length
    ? queries
        .map((text, index) => `<button class="search-suggestion" data-recent="${index}"><span>${escapeHtml(text)}</span><small>Búsqueda reciente</small></button>`)
        .join("")
    : items
        .map(
          (track, index) => `<button class="search-suggestion" data-suggest="${index}">
            <span>${escapeHtml(track.title)}</span><small>${escapeHtml(track.artist)}</small>
          </button>`,
        )
        .join("");
  box.hidden = false;
  box.querySelectorAll<HTMLButtonElement>("[data-recent]").forEach((button) => {
    button.onclick = () => {
      searchInput.value = queries[Number(button.dataset.recent)];
      hideSuggestions();
      void doSearch();
    };
  });
  box.querySelectorAll<HTMLButtonElement>("[data-suggest]").forEach((button) => {
    button.onclick = () => {
      const track = items[Number(button.dataset.suggest)];
      searchInput.value = track.title;
      hideSuggestions();
      void doSearch();
    };
  });
}

function groupTracks(tracks: Track[], by: "album" | "artist"): Array<[string, Track[]]> {
  const map = new Map<string, Track[]>();
  for (const track of tracks) {
    const keys = by === "album" ? [track.album || "Sin álbum"] : trackArtists(track).map((artist) => artist.name);
    for (const key of keys) {
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(track);
    }
  }
  return [...map.entries()].sort((a, b) => b[1].length - a[1].length);
}

function backFromDetail(fallback?: DetailPage | null) {
  const previous = fallback ?? detailHistory.pop();
  if (previous) {
    detailPage = previous;
    view = "detail";
    updateNav();
    renderContent();
    return;
  }
  view = detailFrom;
  updateNav();
  renderContent();
}

function showDetailError(kind: "artist" | "album", id: string, error: unknown, fallback?: DetailPage | null) {
  debug(`${kind}:error`, { id, error: String(error) });
  content.innerHTML = `
    <div class="empty">
      <div class="empty__mark">${icon(kind === "artist" ? "UserRound" : "Music2", 42)}</div>
      <h1>No se pudo cargar ${kind === "artist" ? "este artista" : "este álbum"}</h1>
      <p>Comprueba tu conexión y vuelve a intentarlo.</p>
      <div class="home-hero-actions">
        <button class="home-hero-play" id="detail-retry" type="button">${icon("RotateCcw", 16)} Reintentar</button>
        <button class="detail-shuffle-btn" id="detail-error-back" type="button">${icon("ChevronLeft", 16)} Volver</button>
      </div>
    </div>`;
  $<HTMLButtonElement>("#detail-retry").onclick = () => {
    if (kind === "artist") void openArtist(id);
    else void openAlbum(id);
  };
  $<HTMLButtonElement>("#detail-error-back").onclick = () => backFromDetail(fallback);
}

async function openArtist(browseId: string) {
  const fallback = view === "detail" ? detailPage : null;
  if (fallback) detailHistory.push(fallback);
  else detailHistory.length = 0;
  if (!fallback) detailFrom = view;
  showSkeleton("hero");
  try {
    detailPage = (await api.artistPage(browseId)) as DetailPage;
    debug("artist:ok", { id: browseId, popular: detailPage.kind === "artist" ? detailPage.popular.length : 0 });
    view = "detail";
    updateNav();
    renderContent();
  } catch (err) {
    if (fallback) detailHistory.pop();
    showDetailError("artist", browseId, err, fallback);
  }
}

async function openAlbum(browseId: string) {
  const fallback = view === "detail" ? detailPage : null;
  if (fallback) detailHistory.push(fallback);
  else detailHistory.length = 0;
  if (!fallback) detailFrom = view;
  showSkeleton("rows", 6);
  try {
    detailPage = (await api.albumPage(browseId)) as DetailPage;
    debug("album:ok", { id: browseId, tracks: detailPage.kind === "album" ? detailPage.tracks.length : 0 });
    view = "detail";
    updateNav();
    renderContent();
  } catch (err) {
    if (fallback) detailHistory.pop();
    showDetailError("album", browseId, err, fallback);
  }
}

/** Skeletons estáticos: mismas formas que el contenido real, sin animación infinita. */
function skeletonHtml(kind: "hero" | "rows" | "grid", count = 6): string {
  if (kind === "hero") {
    return `<div class="skeleton-list"><div class="skeleton-hero"></div><div class="skeleton-grid">${Array.from({ length: 4 }).map(() => `<div class="skeleton-card"></div>`).join("")}</div></div>`;
  }
  if (kind === "grid") {
    return `<div class="skeleton-grid">${Array.from({ length: count }).map(() => `<div class="skeleton-card"></div>`).join("")}</div>`;
  }
  return `<div class="skeleton-list">${Array.from({ length: count })
    .map(() => `<div class="skeleton-row"><span class="skeleton-art"></span><span class="skeleton-lines"><i></i><i></i></span></div>`)
    .join("")}</div>`;
}

function showSkeleton(kind: "hero" | "rows" | "grid", count = 6) {
  content.innerHTML = skeletonHtml(kind, count);
}

function searchToolbarHtml(): string {
  const filters: Array<[SearchFilter, string]> = [
    ["songs", "Canciones"],
    ["albums", "Álbumes"],
    ["artists", "Artistas"],
    ["playlists", "Playlists"],
  ];
  return `<div class="search-filters">
    ${filters.map(([key, label]) => `<button data-filter="${key}" class="${searchFilter === key ? "active" : ""}">${label}</button>`).join("")}
    <button id="favorites-only" class="${favoritesOnly ? "active" : ""}">Solo favoritas</button>
  </div>`;
}

function openPlaylistEditor(mode: "create" | "rename", playlist?: LocalPlaylist | null, opener?: HTMLElement) {
  playlistEditMode = mode;
  playlistEditId = playlist?.id ?? null;
  playlistEditError = "";
  setText($("#playlist-editor-title"), mode === "create" ? "Crear playlist local" : "Renombrar playlist");
  setText($("#playlist-editor-submit"), mode === "create" ? "Crear playlist" : "Guardar nombre");
  const input = $<HTMLInputElement>("#playlist-name");
  input.value = playlist?.title ?? "";
  input.setAttribute("aria-invalid", "false");
  setText($("#playlist-editor-error"), "");
  openModal("#playlist-editor-modal", opener ?? $<HTMLButtonElement>("#local-create"));
  input.focus();
  input.select();
}

function closePlaylistEditor() {
  pendingPlaylistTrack = null;
  playlistEditError = "";
  closeTopModal();
}

async function savePlaylistEditor() {
  const input = $<HTMLInputElement>("#playlist-name");
  const error = $<HTMLElement>("#playlist-editor-error");
  try {
    const pendingTrack = pendingPlaylistTrack;
    if (playlistEditMode === "create") {
      const playlist = player.createLocalPlaylist(input.value);
      if (pendingTrack) player.addToLocalPlaylist(playlist.id, [pendingTrack]);
      selectedLocalPlaylistId = playlist.id;
      view = "library";
      updateNav();
    } else if (playlistEditId) {
      player.renameLocalPlaylist(playlistEditId, input.value);
    }
    pendingPlaylistTrack = null;
    closeTopModal();
    renderContent();
    content.querySelector<HTMLElement>("#local-playlist-title")?.focus();
    showToast(playlistEditMode === "create" ? "Playlist creada" : "Nombre de la playlist actualizado", "success");
  } catch (err) {
    playlistEditError = err instanceof Error ? err.message : String(err);
    input.setAttribute("aria-invalid", "true");
    error.textContent = playlistEditError;
    input.focus();
  }
}

function renderPlaylistPicker() {
  const list = $<HTMLElement>("#playlist-picker-list");
  const playlists = player.localPlaylistEntries;
  list.innerHTML = playlists.length
    ? playlists.map((playlist) => {
        const added = Boolean(pendingPlaylistTrack && playlist.tracks.some((track) => track.id === pendingPlaylistTrack?.id));
        return `<button class="playlist-picker__item" data-pick-playlist="${escapeHtml(playlist.id)}" ${added ? "disabled" : ""}>
          <span>${icon("ListMusic", 17)}</span>
          <span><strong>${escapeHtml(playlist.title)}</strong><small>${playlist.tracks.length} ${playlist.tracks.length === 1 ? "canción" : "canciones"}${added ? " · Ya está añadida" : ""}</small></span>
          ${added ? icon("Check", 16) : icon("Plus", 16)}
        </button>`;
      }).join("")
    : `<p class="modal__text">Aún no tienes playlists locales. Crea una para añadir esta canción.</p>`;
  list.querySelectorAll<HTMLButtonElement>("[data-pick-playlist]").forEach((button) => {
    button.onclick = () => {
      if (!pendingPlaylistTrack) return;
      try {
        const added = player.addToLocalPlaylist(button.dataset.pickPlaylist ?? "", [pendingPlaylistTrack]);
        pendingPlaylistTrack = null;
        closeTopModal();
        showToast(added ? "Canción añadida a la playlist" : "La canción ya estaba en la playlist", added ? "success" : "info");
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), "error");
      }
    };
  });
}

function openPlaylistPicker(track: Track, opener: HTMLElement) {
  pendingPlaylistTrack = track;
  playlistPickerOpener = opener;
  setText($("#playlist-picker-track"), `${track.title} · ${track.artist}`);
  renderPlaylistPicker();
  openModal("#playlist-picker-modal", opener);
  listFocusTarget();
}

function listFocusTarget() {
  $<HTMLElement>("#playlist-picker-list").querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
}

function closePlaylistPicker() {
  pendingPlaylistTrack = null;
  closeTopModal();
}

async function playLocalPlaylist(id: string) {
  try {
    await player.playLocalPlaylist(id);
    if (!player.isPlaying) throw new Error(player.lastError ?? "No se pudo iniciar la reproducción.");
    showToast("Playlist en reproducción", "success");
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  }
}

function renderContent() {
  hideSuggestions();
  content.classList.toggle("home-view", view === "home");
  if (view === "home") {
    const hour = new Date().getHours();
    const greeting = hour < 12 ? "Buenos días" : hour < 20 ? "Buenas tardes" : "Buenas noches";
    const last = recent[0] ?? player.current ?? null;
    const hasProgress = Boolean(
      last &&
        player.current?.id === last.id &&
        Number.isFinite(player.audio.duration) &&
        player.audio.currentTime > 0,
    );
    const progressPercent = hasProgress
      ? Math.min(100, Math.round((player.audio.currentTime / player.audio.duration) * 100))
      : 0;
    const localPlaylists = player.localPlaylistEntries;
    content.innerHTML = `
      <section class="home-hero" id="home-hero">
        ${last
          ? `
            <img ${coverAttrs(last, 300, "home-hero-bg")} alt="" aria-hidden="true" loading="lazy" decoding="async" />
            <div class="home-hero-overlay"></div>
            <img ${coverAttrs(last, 220, "home-hero-cover")} id="home-hero-cover" alt="" loading="lazy" decoding="async" />
            <div class="home-hero-info">
              <span class="home-hero-greeting">${greeting}</span>
              <h1 class="home-hero-title">${escapeHtml(last.title)}</h1>
              <p class="home-hero-artist">${escapeHtml(last.artist)}</p>
              ${hasProgress ? `<div class="home-hero-progress"><div class="home-hero-progress-fill" style="width:${progressPercent}%"></div></div><p class="home-hero-progress-label">${progressPercent}% completado</p>` : ""}
              <div class="home-hero-actions">
                <button class="home-hero-play" id="home-hero-play" aria-label="Reproducir ${escapeHtml(last.title)}">${icon("Play", 16)} ${hasProgress ? "Continuar" : "Reproducir"}</button>
                <button class="home-hero-like" id="home-hero-like" aria-label="Me gusta">${icon("Heart", 20)}</button>
              </div>
            </div>`
          : `
            <div class="home-hero-empty">
              <span class="home-hero-greeting">${greeting}</span>
              <h1 class="home-hero-title">Tu música</h1>
              <p class="home-hero-empty-hint">Busca una canción para empezar.</p>
              <div class="home-hero-actions">
                <button class="home-hero-play" id="home-hero-play" aria-label="Buscar música">${icon("Search", 16)} Buscar</button>
              </div>
            </div>`}
      </section>

      <section class="home-quick-actions" aria-label="Acciones rápidas">
        <button class="home-quick-action" data-quick="search" type="button">${icon("Search", 16)} Buscar</button>
        <button class="home-quick-action" data-quick="dj" type="button">${icon("Blend", 16)} Iniciar DJ</button>
        <button class="home-quick-action" data-quick="library" type="button">${icon("Library", 16)} Biblioteca</button>
        <button class="home-quick-action" data-quick="backup" type="button">${icon("Download", 16)} Respaldo</button>
        <button class="home-quick-action" data-quick="diagnostics" type="button">${icon("ShieldCheck", 16)} Diagnóstico</button>
      </section>

      <div class="home-mosaic">
        ${mosaicCard("Tus favoritos", liked, "liked", "Heart")}
        ${mosaicCard("Recientes", recent, "recent", "History")}
      </div>

      ${carouselHtml("Tus favoritos", liked, "liked")}
      ${carouselHtml("Escuchado recientemente", recent, "recent")}
      ${artistsHtml()}

      ${localPlaylists.length ? `
        <section class="home-section" aria-labelledby="home-local-playlists-title">
          <div class="home-section__head">
            <div>
              <h2 id="home-local-playlists-title">Playlists locales</h2>
              <p class="modal__text">${localPlaylists.length} ${localPlaylists.length === 1 ? "playlist guardada en este dispositivo" : "playlists guardadas en este dispositivo"}</p>
            </div>
            <button class="btn-secondary" data-home-library type="button">Ver biblioteca</button>
          </div>
          <div class="playlist-grid">
            ${localPlaylists.slice(0, 4).map((playlist) => `
              <article class="playlist-card playlist-card--local">
                <button class="playlist-card__open" data-home-pl="${escapeHtml(playlist.id)}" aria-label="${escapeHtml(playlist.title)}. ${playlist.tracks.length} ${playlist.tracks.length === 1 ? "canción" : "canciones"}. Abrir playlist">
                  <span class="playlist-card__icon">${icon("ListMusic", 24)}</span>
                  <span class="playlist-card__title">${escapeHtml(playlist.title)}</span>
                  <span class="playlist-card__count">${playlist.tracks.length} ${playlist.tracks.length === 1 ? "canción" : "canciones"}</span>
                </button>
                <div class="playlist-card__actions">
                  <button class="icon-btn" data-home-pl-play="${escapeHtml(playlist.id)}" title="Reproducir ${escapeHtml(playlist.title)}" aria-label="Reproducir la playlist ${escapeHtml(playlist.title)}" ${playlist.tracks.length ? "" : "disabled"}>${icon("Play", 15)}</button>
                </div>
              </article>`).join("")}
          </div>
        </section>` : `
        <section class="home-section home-section--empty" aria-labelledby="home-local-playlists-title">
          <div class="empty empty--inline">
            <div class="empty__mark">${icon("ListMusic", 32)}</div>
            <h2 id="home-local-playlists-title">Playlists locales</h2>
            <p>Organiza tu música sin iniciar sesión. Se guardan solo en este dispositivo.</p>
            <button class="btn-secondary" data-home-create-playlist type="button">Crear playlist</button>
          </div>
        </section>`}

      ${!liked.length && !recent.length ? `
        <section class="home-empty" aria-labelledby="home-empty-title">
          <div class="empty empty--inline">
            <div class="empty__mark">${icon("Music2", 40)}</div>
            <h2 id="home-empty-title">Empieza a escuchar</h2>
            <p>Busca una canción o inicia sesión para ver tus «Me gusta».</p>
            <div class="empty__actions">
              <button class="btn-primary" data-home-search type="button">${icon("Search", 16)} Buscar música</button>
              ${!player.cookiePath ? `<button class="btn-secondary" data-home-login type="button">${icon("UserRound", 16)} Iniciar sesión</button>` : ""}
            </div>
          </div>
        </section>` : ""}`;

    applyHeroColor();
    const heroCover = content.querySelector<HTMLImageElement>("#home-hero-cover");
    heroCover?.addEventListener("load", applyHeroColor, { once: true });
    const heroPlay = content.querySelector<HTMLButtonElement>("#home-hero-play");
    if (heroPlay) heroPlay.onclick = () => {
      if (last) playIndependent(last);
      else searchInput.focus();
    };
    const heroLike = content.querySelector<HTMLButtonElement>("#home-hero-like");
    if (heroLike && last) heroLike.onclick = () => void rateCurrent(likedIds.has(last.id) ? "remove" : "like");

    content.querySelectorAll<HTMLButtonElement>("[data-quick]").forEach((button) => {
      button.onclick = () => {
        const action = button.dataset.quick;
        if (action === "search") {
          view = "search";
          updateNav();
          renderContent();
          window.setTimeout(() => searchInput.focus(), 0);
          return;
        }
        if (action === "dj") {
          void startDjSession();
          return;
        }
        if (action === "library") {
          void (async () => {
            view = "library";
            updateNav();
            if (!libraryLoaded) showSkeleton("grid", 6);
            await loadLibrary();
            renderContent();
          })();
          return;
        }
        if (action === "backup") {
          openModal("#shortcuts-modal", button);
          return;
        }
        if (action === "diagnostics") {
          openPrivacy();
        }
      };
    });

    content.querySelector<HTMLButtonElement>("[data-home-library]")?.addEventListener("click", () => {
      void (async () => {
        view = "library";
        updateNav();
        if (!libraryLoaded) showSkeleton("grid", 6);
        await loadLibrary();
        renderContent();
      })();
    });

    content.querySelectorAll<HTMLButtonElement>("[data-home-pl]").forEach((button) => {
      button.onclick = () => {
        void (async () => {
          selectedLocalPlaylistId = button.dataset.homePl ?? null;
          view = "library";
          updateNav();
          if (!libraryLoaded) showSkeleton("grid", 6);
          await loadLibrary();
          renderContent();
          content.querySelector<HTMLElement>("#local-playlist-title")?.focus();
        })();
      };
    });

    content.querySelectorAll<HTMLButtonElement>("[data-home-pl-play]").forEach((button) => {
      button.onclick = () => void playLocalPlaylist(button.dataset.homePlPlay ?? "");
    });

    content.querySelector<HTMLButtonElement>("[data-home-create-playlist]")?.addEventListener("click", () => {
      openPlaylistEditor("create", null, content.querySelector<HTMLButtonElement>("[data-home-create-playlist]") ?? undefined);
    });

    content.querySelector<HTMLButtonElement>("[data-home-search]")?.addEventListener("click", () => searchInput.focus());
    content.querySelector<HTMLButtonElement>("[data-home-login]")?.addEventListener("click", openCookies);
    content.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach((button) => {
      button.onclick = () => {
        const carousel = content.querySelector<HTMLElement>(
          `[data-carousel="${button.dataset.jump}"]`,
        );
        if (!carousel) return;
        carousel.scrollIntoView({ behavior: "smooth", block: "start" });
        carousel.classList.add("home-carousel--expanded");
        const toggle = carousel.querySelector<HTMLButtonElement>("[data-expand]");
        if (toggle) toggle.textContent = "Ver menos";
      };
    });
    const artistGroups = topArtists();
    content.querySelectorAll<HTMLButtonElement>("[data-artist]").forEach((card) => {
      card.onclick = () => {
        const group = artistGroups[Number(card.dataset.artist)];
        if (!group) return;
        const browseId = artistIdForGroup(group[0], group[1]);
        if (browseId) void openArtist(browseId);
        else void openArtistByName(group[0]);
        return;
        void player.playQueue(group[1], 0);
      };
    });
    content.querySelectorAll<HTMLElement>("[data-carousel]").forEach((carousel) => {
      const key = carousel.dataset.carousel ?? "";
      const list = key === "liked" ? liked : recent;
      const viewport = carousel.querySelector<HTMLElement>(".home-carousel__viewport");
      const vp = viewport;
      if (!vp) return;
      const leftArrow = carousel.querySelector<HTMLButtonElement>(".home-carousel__arrow--left");
      const rightArrow = carousel.querySelector<HTMLButtonElement>(".home-carousel__arrow--right");
      const updateArrows = () => {
        if (leftArrow) leftArrow.disabled = vp.scrollLeft <= 1;
        if (rightArrow) rightArrow.disabled = vp.scrollLeft + vp.clientWidth >= vp.scrollWidth - 1;
      };
      vp.addEventListener("scroll", updateArrows, { passive: true });
      window.addEventListener("resize", updateArrows, { passive: true });
      updateArrows();
      let dragging = false;
      let startX = 0;
      let startScroll = 0;

      const playCard = (index: number) => {
        debug("play:carousel", { list: key, index, id: list[index]?.id ?? null });
        playIndependent(list[index]);
      };
      const endDrag = () => {
        if (!dragging) return;
        dragging = false;
        vp.classList.remove("home-carousel__viewport--dragging");
      };

      vp.addEventListener("pointerdown", (event) => {
        const target = event.target as HTMLElement;
        if (event.button !== 0 || target.closest("[data-scroll], [data-add], [data-like-id], [data-track-play]")) return;
        event.preventDefault();
        dragging = true;
        startX = event.clientX;
        startScroll = vp.scrollLeft;
        vp.setPointerCapture(event.pointerId);
        vp.classList.add("home-carousel__viewport--dragging");
      });
      vp.addEventListener("pointermove", (event) => {
        if (!dragging) return;
        vp.scrollLeft = startScroll - (event.clientX - startX);
      });
      vp.addEventListener("pointerup", endDrag);
      vp.addEventListener("pointercancel", endDrag);

      carousel.querySelectorAll<HTMLButtonElement>("[data-track-play]").forEach((button) => {
        button.onclick = () => playCard(Number(button.dataset.trackPlay?.split(":")[1]));
      });
      carousel.querySelectorAll<HTMLButtonElement>("[data-scroll]").forEach((arrow) => {
        arrow.onclick = () => {
          const direction = Number((arrow as HTMLElement).dataset.scroll) || 1;
          viewport?.scrollBy({ left: direction * 396, behavior: "smooth" });
        };
      });
      const expand = carousel.querySelector<HTMLButtonElement>("[data-expand]");
      if (expand) {
        expand.onclick = () => {
          const expanded = carousel.classList.toggle("home-carousel--expanded");
          expand.textContent = expanded ? "Ver menos" : "Ver todos";
        };
      }
    });
    content.querySelectorAll(".home-carousel-card__img").forEach((image) => {
      image.addEventListener("error", () => {
        const parent = (image as HTMLElement).parentElement;
        if (parent) parent.classList.add("home-carousel-card__art--fallback");
      }, { once: true });
    });
    content.querySelectorAll(".home-mosaic-card__img").forEach((image) => {
      image.addEventListener("error", () => {
        const parent = (image as HTMLElement).parentElement;
        if (parent) parent.classList.add("home-mosaic-card__cover--fallback");
      }, { once: true });
    });
    content.querySelectorAll<HTMLElement>("#home-hero, .home-mosaic-card, .home-carousel-card, .home-artist-card").forEach((element, index) => {
      element.classList.add("home-enter");
      element.style.animationDelay = `${Math.min(index * 40, 280)}ms`;
    });
    bindTrackRows(content);
    bindAddButtons();
    return;
  }
  if (view === "detail" && detailPage) {
    const page = detailPage;
    const tracks = page.kind === "artist" ? page.popular : page.tracks;
    const coverUrl = getArtworkUrl(page.thumbnail, 196);
    const backdropUrl = getArtworkUrl(page.thumbnail, 640);
    const albumCount = page.kind === "artist" ? page.albums.length : 0;
    const meta = page.kind === "artist"
      ? [page.subscribers, albumCount ? `${albumCount} ${albumCount === 1 ? "álbum" : "álbumes"}` : ""].filter(Boolean).join(" · ")
      : [page.artist, page.year, `${tracks.length} ${tracks.length === 1 ? "canción" : "canciones"}`].filter(Boolean).join(" · ");
    const metaHtml = page.kind === "album" && page.artistId
      ? `<button class="detail-header__artist" data-detail-artist>${escapeHtml(page.artist)}</button>${page.year ? ` · ${escapeHtml(page.year)}` : ""} · ${tracks.length} ${tracks.length === 1 ? "canción" : "canciones"}`
      : escapeHtml(meta);
    content.innerHTML = `
      <div class="detail-view">
        <header class="detail-header" id="detail-header">
          ${backdropUrl ? artworkHtml(page.thumbnail, 640, "detail-header__backdrop") : ""}
          <div class="detail-header__scrim"></div>
          <div class="detail-header__art ${page.kind === "artist" ? "detail-header__art--artist" : ""}">
            <span class="detail-header__fallback" aria-hidden="true">${icon(page.kind === "artist" ? "UserRound" : "Music2", 56)}</span>
            ${coverUrl ? artworkHtml(page.thumbnail, 196, "detail-header__cover") : ""}
          </div>
          <div class="detail-header__info">
            <button class="detail-back" id="detail-back" type="button">${icon("ChevronLeft", 16)} Volver</button>
            <span class="detail-header__kind">${page.kind === "artist" ? "Artista" : "Álbum"}</span>
            <h1 class="detail-header__title" title="${escapeHtml(page.name)}">${escapeHtml(page.name)}</h1>
            <p class="detail-header__meta">${metaHtml}</p>
            <div class="home-hero-actions">
              <button class="home-hero-play" id="detail-play" type="button" ${tracks.length ? "" : "disabled"}>${icon("Play", 16)} Reproducir</button>
              <button class="detail-shuffle-btn" id="detail-shuffle" type="button" ${tracks.length ? "" : "disabled"}>${icon("Shuffle", 16)} Aleatorio</button>
            </div>
          </div>
        </header>
        <section class="detail-section">
          <div class="section-head"><h2>${page.kind === "artist" ? "Populares" : "Canciones"}</h2><span>${tracks.length} ${tracks.length === 1 ? "canción" : "canciones"}</span></div>
          ${tracks.length ? `<div class="track-list" data-list="detail">
            ${tracks.map((track, index) => `
              <div class="track-row" data-index="${index}">
                <div class="track-row__art"><img ${coverAttrs(track, 52)} alt="" loading="lazy" />${likeBadge(track.id)}${addBadge("detail", index)}</div>
                <div class="track-row__main">
                  <div class="track-row__title">${escapeHtml(track.title)}</div>
                  <div class="track-row__sub">${artistLinksHtml(track)}${page.kind === "artist" && track.album ? " · " + escapeHtml(track.album) : ""}</div>
                </div>
                <div class="track-row__duration">${escapeHtml(track.duration)}</div>
                ${trackRowActionsHtml(track, index)}
              </div>`).join("")}
          </div>` : `<div class="empty empty--inline"><p>No hay canciones disponibles en esta sección.</p></div>`}
        </section>
        ${page.kind === "artist" && page.albums.length ? `
          <section class="detail-section">
            <div class="section-head"><h2>Discografía</h2><span>${albumCount} ${albumCount === 1 ? "álbum" : "álbumes"}</span></div>
            <div class="detail-albums-grid">${page.albums.map((album, index) => `
              <button class="detail-album-card" data-detail-album="${index}" type="button" aria-label="Abrir álbum ${escapeHtml(album.title)}${album.year ? ` (${escapeHtml(album.year)})` : ""}">
                <span class="detail-album-card__art">
                  <span class="detail-album-card__fallback" aria-hidden="true">${icon("Music2", 36)}</span>
                  ${album.thumbnail ? artworkHtml(album.thumbnail, 180, "detail-album-card__img") : ""}
                </span>
                <span class="detail-album-card__title" title="${escapeHtml(album.title)}">${escapeHtml(album.title)}</span>
                ${album.year ? `<span class="detail-album-card__meta">${escapeHtml(album.year)}</span>` : ""}
              </button>`).join("")}</div>
          </section>` : ""}
      </div>`;
    bindArtworkFallbacks(content);
    const header = content.querySelector<HTMLElement>("#detail-header");
    if (header && coverUrl) applyColors(header, coverUrl);
    $<HTMLButtonElement>("#detail-back").onclick = () => backFromDetail();
    $<HTMLButtonElement>("#detail-play").onclick = () => void player.playQueue(tracks, 0);
    $<HTMLButtonElement>("#detail-shuffle").onclick = () => {
      if (!player.isShuffled) player.toggleShuffle();
      void player.playQueue(tracks, 0);
    };
    content.querySelector<HTMLButtonElement>("[data-detail-artist]")?.addEventListener("click", () => {
      if (page.kind === "album" && page.artistId) void openArtist(page.artistId);
    });
    content.querySelectorAll<HTMLButtonElement>("[data-detail-album]").forEach((button) => {
      button.onclick = () => {
        if (page.kind !== "artist") return;
        const album = page.albums[Number(button.dataset.detailAlbum)];
        if (album) void openAlbum(album.browseId);
      };
    });
    bindTrackRows(content);
    bindAddButtons();
    return;
  }
  if (view === "search") {
    const query = searchInput.value.trim();
    let body = `<div class="empty"><div class="empty__mark">${icon("Music2", 46)}</div><h1>Busca tu música</h1><p>Escribe un artista, canción o álbum y pulsa Enter.</p></div>`;
    if (query) {
      if (searchFilter === "songs") {
        body = results.length
          ? `<div class="section-head"><h1>Resultados</h1><span>${results.length} canciones</span></div>
            <div class="track-list">${results.map((track, index) => `
              <div class="track-row" data-index="${index}">
                <div class="track-row__art"><img ${coverAttrs(track, 52)} alt="" loading="lazy" />${likeBadge(track.id)}${addBadge("results", index)}</div>
                <div class="track-row__main">
                  <div class="track-row__title">${escapeHtml(track.title)}</div>
                  <div class="track-row__sub">${artistLinksHtml(track)}${track.album ? " · " + escapeHtml(track.album) : ""}</div>
                </div>
                <div class="track-row__duration">${escapeHtml(track.duration)}</div>
                ${trackRowActionsHtml(track, index)}
              </div>`).join("")}</div>`
          : `<div class="empty"><h1>Sin resultados</h1><p>Prueba con otro texto o desactiva «Solo favoritas».</p></div>`;
      } else if (searchFilter === "albums" || searchFilter === "artists") {
        searchGroups = searchFilter === "albums" ? groupTracks(results, "album") : groupTracks(results, "artist");
        const groups = searchGroups;
        body = groups.length
          ? `<div class="section-head"><h1>${searchFilter === "albums" ? "Álbumes" : "Artistas"}</h1><span>${groups.length}</span></div>
            <div class="home-artists__grid">${groups.map(([name, tracks], index) => `
              <button class="home-artist-card" data-group="${index}" title="Abrir página de ${escapeHtml(name)}">
                <img ${coverAttrs(tracks[0], 120)} alt="" loading="lazy" decoding="async" />
                <span class="home-artist-card__name">${escapeHtml(name)}</span>
                <span class="home-artist-card__meta">${tracks.length} ${tracks.length === 1 ? "canción" : "canciones"}</span>
              </button>`).join("")}</div>`
          : `<div class="empty"><h1>Sin resultados</h1></div>`;
      } else {
        body = searchPlaylists.length
          ? `<div class="section-head"><h1>Playlists</h1><span>${searchPlaylists.length}</span></div>
            <div class="playlist-grid">${searchPlaylists.map((pl, index) => `
              <button class="playlist-card" data-search-pl="${index}">
                <span class="playlist-card__icon">${icon("Music2", 24)}</span>
                <span class="playlist-card__title">${escapeHtml(pl.title)}</span>
                <span class="playlist-card__count">${pl.count} canciones</span>
              </button>`).join("")}</div>`
          : `<div class="empty"><h1>Sin playlists</h1></div>`;
      }
    }
    content.innerHTML = searchToolbarHtml() + body;
    content.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((button) => {
      button.onclick = () => {
        searchFilter = button.dataset.filter as SearchFilter;
        renderContent();
      };
    });
    const favButton = content.querySelector<HTMLButtonElement>("#favorites-only");
    if (favButton) {
      favButton.onclick = () => {
        favoritesOnly = !favoritesOnly;
        if (searchInput.value.trim()) void doSearch();
        else renderContent();
      };
    }
    content.querySelectorAll<HTMLButtonElement>("[data-group]").forEach((button) => {
      button.onclick = () => {
        const group = searchGroups[Number(button.dataset.group)];
        if (!group) return;
        const browseId = searchFilter === "artists" ? artistIdForGroup(group[0], group[1]) : group[1][0]?.albumId;
        if (searchFilter === "artists") {
          if (browseId) void openArtist(browseId);
          else void openArtistByName(group[0]);
          return;
        }
        if (browseId) {
          void openAlbum(browseId);
          return;
        }
        const track = group[1][0];
        if (track?.album) void openAlbumByTrack(track);
        else void player.playQueue(group[1], 0);
      };
    });
    content.querySelectorAll<HTMLButtonElement>("[data-search-pl]").forEach((button) => {
      button.onclick = async () => {
        const pl = searchPlaylists[Number(button.dataset.searchPl)];
        if (!pl) return;
        showSkeleton("rows", 6);
        try {
          const tracks = await api.playlistTracks(pl.id);
          if (tracks.length) void player.playQueue(tracks, 0);
        } catch (err) {
          showError(String(err));
        }
      };
    });
    bindTrackRows(content);
  } else {
    const localPlaylists = player.localPlaylistEntries;
    const selected = localPlaylists.find((playlist) => playlist.id === selectedLocalPlaylistId) ?? null;
    if (selectedLocalPlaylistId && !selected) selectedLocalPlaylistId = null;
    if (selected) {
      const currentAdded = Boolean(player.current && selected.tracks.some((track) => track.id === player.current?.id));
      content.innerHTML = `
        <div class="local-playlist-view">
          <button class="detail-back" id="local-back" type="button">${icon("ChevronLeft", 16)} Biblioteca</button>
          <header class="local-playlist-head">
            <div>
              <span class="detail-header__kind">Playlist local</span>
              <h1 id="local-playlist-title" tabindex="-1">${escapeHtml(selected.title)}</h1>
              <p class="modal__text">${selected.tracks.length} ${selected.tracks.length === 1 ? "canción" : "canciones"} · Guardada en este dispositivo</p>
            </div>
            <div class="local-playlist-head__actions">
              <button class="btn-primary" id="local-play-all" ${selected.tracks.length ? "" : "disabled"}>${icon("Play", 16)} Reproducir</button>
              <button class="btn-secondary" id="local-rename">${icon("Pencil", 15)} Renombrar</button>
              <button class="btn-danger" id="local-delete">${icon("Trash2", 15)} Eliminar</button>
            </div>
          </header>
          <div class="local-playlist-tools">
            <button class="btn-secondary" id="local-add-current" ${!player.current || currentAdded ? "disabled" : ""}>${icon("Plus", 15)} ${currentAdded ? "Canción actual añadida" : "Añadir canción actual"}</button>
          </div>
          ${selected.tracks.length ? `<div class="track-list" data-list="local">
            ${selected.tracks.map((track, index) => `
              <div class="track-row" data-index="${index}">
                <div class="track-row__art"><img ${coverAttrs(track, 52)} alt="" loading="lazy" />${likeBadge(track.id)}${addBadge("local", index)}</div>
                <div class="track-row__main">
                  <div class="track-row__title">${escapeHtml(track.title)}</div>
                  <div class="track-row__sub">${artistLinksHtml(track)}${track.album ? " · " + escapeHtml(track.album) : ""}</div>
                </div>
                <div class="track-row__duration">${escapeHtml(track.duration)}</div>
                ${trackRowActionsHtml(track, index, true)}
              </div>`).join("")}
          </div>` : `<div class="empty empty--inline"><div class="empty__mark">${icon("ListMusic", 40)}</div><h2>Esta playlist está vacía</h2><p>Añade la canción actual o usa el botón de playlist junto a cualquier canción.</p><button class="btn-primary" id="local-find">Buscar canciones</button></div>`}
        </div>`;
      $<HTMLButtonElement>("#local-back").onclick = () => {
        selectedLocalPlaylistId = null;
        renderContent();
        $<HTMLButtonElement>("#local-create").focus();
      };
      $<HTMLButtonElement>("#local-play-all").onclick = () => void playLocalPlaylist(selected.id);
      $<HTMLButtonElement>("#local-rename").onclick = () => openPlaylistEditor("rename", selected);
      $<HTMLButtonElement>("#local-delete").onclick = () => {
        if (!window.confirm(`¿Eliminar la playlist «${selected.title}»? Esta acción no se puede deshacer.`)) return;
        player.deleteLocalPlaylist(selected.id);
        selectedLocalPlaylistId = null;
        renderContent();
        $<HTMLButtonElement>("#local-create").focus();
        showToast("Playlist eliminada", "success");
      };
      $<HTMLButtonElement>("#local-add-current").onclick = () => {
        if (!player.current) return;
        const added = player.addToLocalPlaylist(selected.id, [player.current]);
        renderContent();
        content.querySelector<HTMLElement>("#local-playlist-title")?.focus();
        showToast(added ? "Canción añadida a la playlist" : "La canción ya estaba en la playlist", added ? "success" : "info");
      };
      content.querySelector<HTMLButtonElement>("#local-find")?.addEventListener("click", () => {
        view = "search";
        updateNav();
        renderContent();
        searchInput.focus();
      });
      bindTrackRows(content);
      bindAddButtons();
      return;
    }

    content.innerHTML = `
      <div class="section-head"><h1>Tu biblioteca</h1><span>${localPlaylists.length} ${localPlaylists.length === 1 ? "playlist local" : "playlists locales"}</span></div>
      <section class="library-section" aria-labelledby="local-playlists-title">
        <div class="library-section__head">
          <div><h2 id="local-playlists-title">Playlists locales</h2><p class="modal__text">Organiza tu música sin iniciar sesión. Se guardan solo en este dispositivo.</p></div>
          <button class="btn-primary" id="local-create">${icon("Plus", 16)} Crear playlist</button>
        </div>
        ${localPlaylists.length ? `<div class="playlist-grid">
          ${localPlaylists.map((playlist) => `
            <article class="playlist-card playlist-card--local">
              <button class="playlist-card__open" data-local-open="${escapeHtml(playlist.id)}" aria-label="${escapeHtml(playlist.title)}. ${playlist.tracks.length} ${playlist.tracks.length === 1 ? "canción" : "canciones"}. Abrir playlist">
                <span class="playlist-card__icon">${icon("ListMusic", 24)}</span>
                <span class="playlist-card__title">${escapeHtml(playlist.title)}</span>
                <span class="playlist-card__count">${playlist.tracks.length} ${playlist.tracks.length === 1 ? "canción" : "canciones"}</span>
              </button>
              <div class="playlist-card__actions">
                <button class="icon-btn" data-local-play="${escapeHtml(playlist.id)}" title="Reproducir ${escapeHtml(playlist.title)}" aria-label="Reproducir la playlist ${escapeHtml(playlist.title)}" ${playlist.tracks.length ? "" : "disabled"}>${icon("Play", 15)}</button>
                <button class="icon-btn" data-local-rename="${escapeHtml(playlist.id)}" title="Renombrar ${escapeHtml(playlist.title)}" aria-label="Renombrar la playlist ${escapeHtml(playlist.title)}">${icon("Pencil", 15)}</button>
                <button class="icon-btn icon-btn--danger" data-local-delete="${escapeHtml(playlist.id)}" title="Eliminar ${escapeHtml(playlist.title)}" aria-label="Eliminar la playlist ${escapeHtml(playlist.title)}">${icon("Trash2", 15)}</button>
              </div>
            </article>`).join("")}
        </div>` : `<div class="library-empty"><p>Aún no tienes playlists locales.</p><button class="btn-secondary" id="local-create-empty">Crear la primera playlist</button></div>`}
      </section>
      <section class="library-section" aria-labelledby="account-playlists-title">
        <div class="library-section__head"><div><h2 id="account-playlists-title">Playlists de tu cuenta</h2><p class="modal__text">${player.cookiePath ? "Sincronizadas con tu sesión de YouTube Music." : "Inicia sesión para ver las playlists de tu cuenta."}</p></div></div>
        ${!player.cookiePath ? `<div class="library-empty"><button class="btn-secondary" id="library-cookies">Configurar cookies</button></div>` : playlists.length ? `<div class="playlist-grid">
          ${playlists.map((pl, i) => `<button class="playlist-card" data-pl="${i}">
            <span class="playlist-card__icon">${icon("Music2", 24)}</span>
            <span class="playlist-card__title">${escapeHtml(pl.title)}</span>
            <span class="playlist-card__count">${pl.count} canciones</span>
          </button>`).join("")}
        </div>` : `<div class="library-empty"><p>No se encontraron playlists en esta cuenta.</p></div>`}
      </section>`;
    $<HTMLButtonElement>("#local-create").onclick = () => openPlaylistEditor("create");
    content.querySelector<HTMLButtonElement>("#local-create-empty")?.addEventListener("click", () => openPlaylistEditor("create", null, content.querySelector<HTMLButtonElement>("#local-create-empty") ?? undefined));
    content.querySelector<HTMLButtonElement>("#library-cookies")?.addEventListener("click", openCookies);
    content.querySelectorAll<HTMLButtonElement>("[data-local-open]").forEach((button) => {
      button.onclick = () => {
        selectedLocalPlaylistId = button.dataset.localOpen ?? null;
        renderContent();
        content.querySelector<HTMLElement>("#local-playlist-title")?.focus();
      };
    });
    content.querySelectorAll<HTMLButtonElement>("[data-local-play]").forEach((button) => {
      button.onclick = () => void playLocalPlaylist(button.dataset.localPlay ?? "");
    });
    content.querySelectorAll<HTMLButtonElement>("[data-local-rename]").forEach((button) => {
      button.onclick = () => {
        const playlist = localPlaylists.find((entry) => entry.id === button.dataset.localRename);
        if (playlist) openPlaylistEditor("rename", playlist, button);
      };
    });
    content.querySelectorAll<HTMLButtonElement>("[data-local-delete]").forEach((button) => {
      button.onclick = () => {
        const playlist = localPlaylists.find((entry) => entry.id === button.dataset.localDelete);
        if (!playlist || !window.confirm(`¿Eliminar la playlist «${playlist.title}»? Esta acción no se puede deshacer.`)) return;
        player.deleteLocalPlaylist(playlist.id);
        renderContent();
        $<HTMLButtonElement>("#local-create").focus();
        showToast("Playlist eliminada", "success");
      };
    });
    content.querySelectorAll<HTMLButtonElement>("[data-pl]").forEach((button) => {
      button.onclick = async () => {
        const pl = playlists[Number(button.dataset.pl)];
        showSkeleton("rows", 6);
        try {
          results = await api.playlistTracks(pl.id);
          view = "search";
          updateNav();
          renderContent();
        } catch (err) {
          showError(String(err));
        }
      };
    });
  }
  bindShimmers();
  bindAddButtons();
  void initPreline();
}

function updateNav() {
  const current = view === "detail" ? detailFrom : view;
  document.querySelectorAll<HTMLButtonElement>(".nav__item").forEach((button) => {
    const active = button.dataset.view === current;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
}

function renderQueue() {
  const list = $<HTMLDivElement>("#queue-list");
  if (!player.tracks.length) {
    list.innerHTML = `<div class="queue-empty">La cola está vacía.</div>`;
    return;
  }
  list.innerHTML = player.tracks
    .map(
      (track, index) => `
      <div class="queue-row ${index === player.currentIndex ? "queue-row--active" : ""}" data-q="${index}" draggable="true" data-order="${index}">
        <img ${coverAttrs(track, 42)} alt="" loading="lazy" />
        <div class="queue-row__meta">
          <div class="queue-row__title">${escapeHtml(track.title)}</div>
          <div class="queue-row__sub">${artistLinksHtml(track)}</div>
        </div>
        ${index === player.currentIndex ? "" : `<span class="queue-row__remove" data-remove="${index}" role="button" tabindex="0" aria-label="Quitar de la cola">${icon("X", 13)}</span>`}
      </div>`,
    )
    .join("");
  list.querySelectorAll<HTMLElement>("[data-q]").forEach((row) => {
    row.onclick = (event) => {
      if ((event.target as HTMLElement).closest("[data-remove], [data-artist-id], [data-artist-name]")) return;
      void player.playAt(Number(row.dataset.q));
    };
  });
  list.querySelectorAll<HTMLButtonElement>("[data-artist-id], [data-artist-name]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      const id = button.dataset.artistId;
      const name = button.dataset.artistName;
      if (id) void openArtist(id);
      else if (name) void openArtistByName(name);
    };
  });
  list.querySelectorAll<HTMLElement>("[data-remove]").forEach((button) => {
    button.onclick = (event) => {
      event.stopPropagation();
      player.removeFromQueue(Number(button.dataset.remove));
    };
  });
  let draggedFrom = -1;
  list.querySelectorAll<HTMLElement>("[data-order]").forEach((row) => {
    row.ondragstart = () => { draggedFrom = Number(row.dataset.order); };
    row.ondragover = (event) => event.preventDefault();
    row.ondrop = (event) => {
      event.preventDefault();
      if (draggedFrom >= 0) player.reorderQueue(draggedFrom, Number(row.dataset.order));
      draggedFrom = -1;
    };
  });
}

let lastRenderedTrack = "";
let lastLoading = false;
let lastPlaying = false;
let lastShuffle = false;
let lastRepeat = "";
let lastMix = -1;
let lastMixSetting: "auto" | number | null = null;
let pinned = false;
let lastLyricIndex = -1;
let seeking = false;
let lastSeekRatio = 0;

/** Actualiza siempre la info de la pista; la cola solo se reconstruye al cambiar de pista. */
function renderTrackInfo(rebuildQueue: boolean) {
  const track = player.current;
  const cover = $<HTMLImageElement>("#np-cover");
  const wanted = track ? getCoverUrl(track, 56) : "";
  if (cover.getAttribute("src") !== wanted) {
    cover.parentElement?.classList.remove("cover--fallback");
    cover.src = wanted;
  }
  setAttr(cover, "data-cover-id", track?.id ?? "");
  cover.classList.toggle("cover--letterbox", Boolean(track && isCoverLetterboxed(wanted)));
  const likedBadge = $<HTMLElement>("#np-liked");
  setAttr(likedBadge, "data-like-id", track?.id ?? "");
  likedBadge.classList.toggle("cover-like--on", Boolean(track && likedIds.has(track.id)));
  const titleLink = $<HTMLButtonElement>("#np-title");
  const artistLink = $<HTMLButtonElement>("#np-artist");
  const titleText = track?.title ?? "Nada en reproducción";
  const artistText = track?.artist ?? "—";
  setText(titleLink, titleText);
  setText(artistLink, artistText);
  const artists = trackArtists(track);
  titleLink.disabled = !track;
  artistLink.disabled = !artists.length;
  titleLink.title = track ? `Abrir álbum ${track.album ?? track.title}` : "Álbum no disponible";
  artistLink.title = artists.length > 1 ? "Elegir artista" : artists.length === 1 ? `Abrir página de ${artists[0].name}` : "Artista no disponible";
  setAttr(titleLink, "aria-label", track ? `${titleText}. Abrir álbum: ${track.album ?? track.title}` : titleText);
  setAttr(artistLink, "aria-label", `${artistText}. ${artists.length > 1 ? "Elegir artista" : artists.length === 1 ? `Abrir página de ${artists[0].name}` : "Artista no disponible"}`);
  const app = document.querySelector<HTMLElement>(".app");
  if (app) setVar(app, "--now-cover", track ? `url("${track.thumbnail.replace(/"/g, "%22")}")` : "none");
  if (rebuildQueue) {
    renderRating();
    renderQueue();

  }
  if (track) void loadLyrics(track.id);
  if (npViewOpen && rebuildQueue) updateNowPlayingTrack();
}

function renderTransport() {
  const playBtn = $<HTMLButtonElement>("#btn-play");
  if (player.isLoading !== lastLoading || player.isPlaying !== lastPlaying) {
    lastLoading = player.isLoading;
    lastPlaying = player.isPlaying;
    playBtn.disabled = lastLoading;
    playBtn.innerHTML = lastLoading
      ? '<span class="spinner spinner--button"></span>'
      : lastPlaying
        ? icon("Pause", 16)
        : icon("Play", 16);
    setAttr(playBtn, "aria-label", lastLoading ? "Cargando audio" : lastPlaying ? "Pausar" : "Reproducir");
    const npPlay = document.querySelector<HTMLButtonElement>("#np-view [data-np-action='play']");
    if (npPlay) {
      npPlay.disabled = lastLoading;
      npPlay.innerHTML = lastLoading
        ? '<span class="spinner spinner--button"></span>'
        : lastPlaying
          ? icon("Pause", 20)
          : icon("Play", 20);
      setAttr(npPlay, "aria-label", lastLoading ? "Cargando audio" : lastPlaying ? "Pausar" : "Reproducir");
    }
    (document.querySelector(".app") as HTMLElement)?.classList.toggle("playing", lastPlaying && !lastLoading);
  }
  document.body.classList.toggle("app-paused", !player.isPlaying || player.isLoading);
  $<HTMLButtonElement>("#btn-retry").classList.toggle("hidden", !player.lastError);
  if (player.isShuffled !== lastShuffle) {
    lastShuffle = player.isShuffled;
    const shuffleBtn = $<HTMLButtonElement>("#btn-shuffle");
    shuffleBtn.classList.toggle("active", lastShuffle);
    shuffleBtn.setAttribute("aria-pressed", String(lastShuffle));
    const npShuffle = document.querySelector<HTMLElement>("#np-view [data-np-action='shuffle']");
    npShuffle?.classList.toggle("active", lastShuffle);
  }
  const mix = player.crossfade;
  const mixSetting = player.crossfadeSetting;
  if (mix !== lastMix || mixSetting !== lastMixSetting) {
    lastMix = mix;
    lastMixSetting = mixSetting;
    const mixBtn = $<HTMLButtonElement>("#btn-mix");
    mixBtn.title = mixSetting === "auto"
      ? `Mezcla automática: ${mix / 1000} s`
      : mix === 0 ? "Mezcla: desactivada" : `Mezcla: ${mix / 1000} s`;
    mixBtn.classList.toggle("active", mix > 0);
    mixBtn.setAttribute("aria-pressed", String(mix > 0));
    if (mix > 0) mixBtn.dataset.badge = mixSetting === "auto" ? "A" : String(mix / 1000);
    else delete mixBtn.dataset.badge;
  }
  if (player.repeatMode !== lastRepeat) {
    lastRepeat = player.repeatMode;
    const repeatBtn = $<HTMLButtonElement>("#btn-repeat");
    repeatBtn.classList.toggle("active", lastRepeat !== "off");
    repeatBtn.setAttribute("aria-pressed", String(lastRepeat !== "off"));
    repeatBtn.title = lastRepeat === "one" ? "Repetir: una canción" : lastRepeat === "all" ? "Repetir: toda la cola" : "Repetir: desactivado";
    if (lastRepeat === "one") repeatBtn.dataset.badge = "1";
    else if (lastRepeat === "all") repeatBtn.dataset.badge = "∞";
    else delete repeatBtn.dataset.badge;
    const npRepeat = document.querySelector<HTMLElement>("#np-view [data-np-action='repeat']");
    npRepeat?.classList.toggle("active", lastRepeat !== "off");
  }
  renderToggleStates();
}

function renderToggleStates() {
  const set = (selector: string, active: boolean, title: string, badge = "") => {
    const button = $<HTMLButtonElement>(selector);
    button.classList.toggle("active", active);
    setAttr(button, "aria-pressed", String(active));
    setAttr(button, "title", title);
    if (badge) setAttr(button, "data-badge", badge);
    else if (button.hasAttribute("data-badge")) button.removeAttribute("data-badge");
  };
  set("#btn-lyrics", lyricsOpen, "Letra");
  set("#btn-queue", !queuePanel.classList.contains("hidden"), "Cola de reproducción");
  const sleep = player.sleepRemaining;
  set(
    "#btn-sleep",
    sleep > 0,
    sleep > 0 ? `Temporizador: ${Math.ceil(sleep / 60_000)} min` : "Temporizador de sueño",
    sleep > 0 ? String(Math.ceil(sleep / 60_000)) : "",
  );
  set("#btn-pin", pinned || miniPinned, "Siempre arriba");
  renderDjSession();
}

function renderProgress() {
  const ratio = player.audio.duration
    ? player.audio.currentTime / player.audio.duration
    : 0;
  const percent = `${Math.min(100, Math.max(0, ratio * 100))}%`;
  const track = player.current;
  const loop = track ? djTracks[track.id] : undefined;
  if (loop?.loopEnabled && loop.loopIn != null && loop.loopOut != null && loop.loopOut > loop.loopIn && Number.isFinite(player.audio.duration) && player.audio.currentTime >= loop.loopOut) {
    player.seek(loop.loopIn / player.audio.duration);
  }
  const seek = $<HTMLInputElement>("#seek");
  if (!seeking) {
    const value = String(ratio * 1000);
    if (seek.value !== value) seek.value = value;
  }
  setVar(seek, "--fill", percent);
  const progress = String(Math.min(1, Math.max(0, ratio)));
  setVar($<HTMLElement>(".player"), "--p", progress);
  if (npViewOpen) {
    setVar($<HTMLElement>("#np-wave"), "--p", progress);
    setText($<HTMLElement>("#np-time-current"), formatTime(player.audio.currentTime));
    setText($<HTMLElement>("#np-time-total"), formatTime(player.audio.duration));
    const npSeek = $<HTMLInputElement>("#np-seek");
    if (!npDragging) {
      const value = String(Math.round(ratio * 1000));
      if (npSeek.value !== value) npSeek.value = value;
    }
    setAttr(npSeek, "aria-valuetext", `${formatTime(player.audio.currentTime)} de ${formatTime(player.audio.duration)}`);
  }
  const volume = $<HTMLInputElement>("#volume");
  setVar(volume, "--fill", `${Math.round(player.vol * 100)}%`);
  setText($<HTMLElement>("#time-current"), formatTime(player.audio.currentTime));
  setText($<HTMLElement>("#time-total"), formatTime(player.audio.duration));
  setText($<HTMLElement>("#player-error"), player.lastError ?? "");
  const remaining = player.sleepRemaining;
  const label = $<HTMLElement>("#sleep-label");
  setText(label, remaining ? `${Math.ceil(remaining / 60_000)} min` : "");
  label.classList.toggle("visible", remaining > 0);
  $<HTMLButtonElement>("#btn-sleep").classList.toggle("active", remaining > 0);
  const now = player.audio.currentTime;
  if (!player.audio.paused && !player.audio.ended && player.current && !seeking && lastStatsTime > 0) {
    const delta = now - lastStatsTime;
    if (delta > 0 && delta < 5) player.addListening(player.current, delta);
  }
  lastStatsTime = now;
}

function renderPlayer() {
  const trackId = player.current?.id ?? "";
  const changed = trackId !== lastRenderedTrack;
  lastRenderedTrack = trackId;
  renderTrackInfo(changed);
  renderTransport();
  if (!$("#dj-modal").classList.contains("hidden")) renderDj();
  renderProgress();
  const playerError = player.lastError;
  if (playerError && playerError !== lastLoggedPlayerError) {
    debug("player:error", { id: player.current?.id ?? null, error: playerError });
  }
  lastLoggedPlayerError = playerError ?? "";
  updateLyricsHighlight();
  refreshLikeBadges();
  syncMediaSession();
}

function showError(message: string) {
  $<HTMLElement>("#player-error").textContent = message;
  showToast(message, "error");
}

let toastTimer: number | undefined;
function showToast(message: string, kind: "info" | "error" | "success" = "info") {
  const toast = $<HTMLElement>("#toast");
  toast.textContent = message;
  toast.className = `toast${kind === "error" ? " toast--error" : kind === "success" ? " toast--success" : ""}`;
  window.clearTimeout(toastTimer);
  if (kind !== "error") toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 3200);
}

async function doSearch() {
  const query = searchInput.value.trim();
  if (!query) return;
  rememberQuery(query);
  debug("search:start", { query });
  showToast(`Buscando «${query}»...`);
  showSkeleton("rows", 6);
  try {
    const q = query.toLowerCase();
    const seenFavorites = new Set<string>();
    results = favoritesOnly
      ? [...liked, ...recent]
          .filter((track) => `${track.title} ${track.artist} ${track.album ?? ""}`.toLowerCase().includes(q))
          .filter((track) => {
            if (seenFavorites.has(track.id)) return false;
            seenFavorites.add(track.id);
            return true;
          })
      : await api.search(query);
    searchGroups = groupTracks(results, searchFilter === "albums" ? "album" : "artist");
    searchPlaylists = playlists.filter((pl) => pl.title.toLowerCase().includes(q));
    debug("search:ok", { count: results.length, filter: searchFilter, favoritesOnly });
    view = "search";
    updateNav();
    renderContent();
    showToast(results.length ? `${results.length} canciones encontradas` : "Sin resultados", results.length ? "success" : "info");
  } catch (err) {
    debug("search:error", { error: String(err) });
    showError(String(err));
  }
}

let libraryLoaded = false;
let libraryLoading: Promise<void> | null = null;

async function loadLibrary(force = false) {
  if (!force && libraryLoaded) return;
  if (libraryLoading) {
    await libraryLoading;
    return;
  }
  libraryLoading = (async () => {
    if (!player.cookiePath) {
      playlists = [];
      libraryLoaded = true;
      return;
    }
    try {
      playlists = await api.accountPlaylists();
      debug("library:ok", { source: "webview", count: playlists.length });
      libraryLoaded = true;
    } catch (err) {
      debug("library:webview-error", { error: String(err) });
      try {
        playlists = await api.playlists();
        debug("library:fallback", { count: playlists.length });
        libraryLoaded = true;
      } catch (err2) {
        debug("library:fallback-error", { error: String(err2) });
        playlists = [];
        libraryLoaded = false;
      }
    }
  })();
  try {
    await libraryLoading;
  } finally {
    libraryLoading = null;
  }
}

let homeLoaded = false;
let homeLoading: Promise<void> | null = null;

async function loadHome(force = false) {
  if (!force && homeLoaded) return;
  if (homeLoading) {
    await homeLoading;
    return;
  }
  homeLoading = (async () => {
    if (!player.cookiePath) {
      liked = [];
      recent = [];
      likedIds = new Set();
      homeLoaded = true;
      return;
    }
    try {
      const [songs, state] = await Promise.all([api.liked(), api.getState()]);
      liked = songs;
      recent = state.recent ?? [];
      likedIds = new Set(liked.map((track) => track.id));
      debug("home:ok", { liked: liked.length, recent: recent.length });
      homeLoaded = true;
    } catch (err) {
      debug("home:error", { error: String(err) });
      showError(String(err));
      homeLoaded = false;
    }
  })();
  try {
    await homeLoading;
  } finally {
    homeLoading = null;
  }
}

function formatListening(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return hours ? `${hours} h ${minutes} min` : `${minutes} min`;
}

function renderStats() {
  const stats = player.stats;
  const items = Object.values(stats.items);
  const total = items.reduce((sum, item) => sum + item.seconds, 0);
  const songs = [...items].sort((a, b) => b.seconds - a.seconds).slice(0, 5);
  const artists = new Map<string, number>();
  for (const item of items) artists.set(item.artist, (artists.get(item.artist) ?? 0) + item.seconds);
  const topArtists = [...artists.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const weeks = Object.entries(stats.weeks).sort((a, b) => a[0].localeCompare(b[0])).slice(-8);
  const maxWeek = Math.max(1, ...weeks.map(([, seconds]) => seconds));
  const year = String(new Date().getFullYear());
  $<HTMLElement>("#stats-body").innerHTML = `
    <p class="modal__text">Tiempo total: <strong>${formatListening(total)}</strong> · Este año: <strong>${formatListening(stats.years[year] ?? 0)}</strong></p>
    <div class="section-head"><h2>Tus canciones</h2><span>${songs.length}</span></div>
    <div class="stats-list">${songs.map((song, i) => `<div class="stats-row"><span>${i + 1}</span><span>${escapeHtml(song.title)}</span><small>${escapeHtml(song.artist)} · ${song.plays} veces · ${formatListening(song.seconds)}</small></div>`).join("") || "<p class='lyrics-empty'>Aún no hay datos.</p>"}</div>
    <div class="section-head"><h2>Tus artistas</h2><span>${topArtists.length}</span></div>
    <div class="stats-list">${topArtists.map(([artist, seconds], i) => `<div class="stats-row"><span>${i + 1}</span><span>${escapeHtml(artist)}</span><small>${formatListening(seconds)}</small></div>`).join("") || "<p class='lyrics-empty'>Aún no hay datos.</p>"}</div>
    <div class="section-head"><h2>Por semana</h2><span>últimas 8</span></div>
    <div class="stats-weeks">${weeks.map(([week, seconds]) => `<div class="stats-week"><span>${week}</span><i style="width:${Math.round((seconds / maxWeek) * 100)}%"></i><small>${formatListening(seconds)}</small></div>`).join("") || "<p class='lyrics-empty'>Aún no hay datos.</p>"}</div>`;
}

async function exportBackup() {
  const path = $<HTMLInputElement>("#backup-path").value.trim();
  if (!path) {
    showToast("Escribe la ruta del archivo de respaldo", "error");
    return;
  }
  try {
    const [state, favorites] = await Promise.all([api.getState(), api.liked().catch(() => [])]);
    const { streamCache: _signedStreams, ...safeState } = state;
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      state: safeState,
      liked: favorites,
      playlists,
      aliases: player.exportAliases(),
    };
    await api.backupExport(path, JSON.stringify(payload, null, 2));
    debug("backup:export", { path, liked: favorites.length, recent: state.recent?.length ?? 0, playlists: playlists.length, aliases: Object.keys(payload.aliases).length });
    showToast(`Respaldo exportado en ${path}`, "success");
  } catch (err) {
    debug("backup:export-error", { error: String(err) });
    showToast(`No se pudo exportar: ${String(err)}`, "error");
  }
}

async function importBackup() {
  const path = $<HTMLInputElement>("#backup-path").value.trim();
  if (!path) {
    showToast("Escribe la ruta del archivo de respaldo", "error");
    return;
  }
  try {
    const raw = await api.backupImport(path);
    const data = JSON.parse(raw) as { version?: number; state?: PersistedState; liked?: Track[]; playlists?: Playlist[]; aliases?: unknown };
    if ((data.version !== 1 && data.version !== 2) || !data.state || !Array.isArray(data.state.queue)) {
      throw new Error("Formato de respaldo no válido");
    }
    const aliasCount = data.aliases === undefined ? 0 : player.importAliases(data.aliases);
    const { streamCache: _signedStreams, ...safeState } = data.state;
    await api.saveState(safeState);
    liked = data.liked ?? [];
    likedIds = new Set(liked.map((track) => track.id));
    playlists = data.playlists ?? [];
    debug("backup:import", { path, liked: liked.length, recent: data.state.recent?.length ?? 0, playlists: playlists.length, aliases: aliasCount });
    showToast("Respaldo importado; reiniciando…", "success");
    window.setTimeout(() => window.location.reload(), 600);
  } catch (err) {
    debug("backup:import-error", { error: String(err) });
    showToast(`No se pudo importar: ${String(err)}`, "error");
  }
}

function openPrivacy() {
  privacyStatus = "";
  setText($("#privacy-status"), privacyStatus);
  renderPrivacyState();
  openModal("#privacy-modal", $<HTMLButtonElement>("#privacy-btn"));
}

function renderPrivacyState() {
  const labels: Record<PrivacyAction, string> = {
    history: "Borrando historial…",
    cookies: "Borrando cookies…",
    cache: "Borrando caché…",
    diagnostics: "Exportando diagnóstico…",
  };
  const buttons: Record<PrivacyAction, HTMLButtonElement> = {
    history: $<HTMLButtonElement>("#privacy-history"),
    cookies: $<HTMLButtonElement>("#privacy-cookies"),
    cache: $<HTMLButtonElement>("#privacy-cache"),
    diagnostics: $<HTMLButtonElement>("#diagnostics-export"),
  };
  for (const [action, button] of Object.entries(buttons) as Array<[PrivacyAction, HTMLButtonElement]>) {
    button.disabled = privacyBusy !== null;
    button.setAttribute("aria-busy", String(privacyBusy === action));
  }
  if (privacyBusy) setText($("#privacy-status"), labels[privacyBusy]);
  else setText($("#privacy-status"), privacyStatus);
}

async function clearLocalHistory() {
  if (!window.confirm("¿Borrar el historial de escucha y las búsquedas recientes de este dispositivo? No se eliminarán playlists ni favoritos.")) return;
  privacyBusy = "history";
  renderPrivacyState();
  try {
    player.clearHistory();
    recent = [];
    try { localStorage.removeItem(RECENT_QUERIES_KEY); } catch { /* Sin almacenamiento local. */ }
    privacyStatus = "Historial local borrado. Las playlists y favoritos se conservaron.";
    renderContent();
    showToast("Historial borrado", "success");
  } catch (error) {
    privacyStatus = "No se pudo borrar el historial. Inténtalo de nuevo.";
    showToast(privacyStatus, "error");
    debug("privacy:history-error", { error: String(error) });
  } finally {
    privacyBusy = null;
    renderPrivacyState();
  }
}

async function clearAccountCookies() {
  if (!window.confirm("¿Borrar las cookies guardadas y desconectar la cuenta? Las playlists locales y el historial se conservarán.")) return;
  privacyBusy = "cookies";
  renderPrivacyState();
  try {
    await api.clearCookies();
    player.setCookiesPath(null);
    liked = [];
    playlists = [];
    likedIds.clear();
    dislikedIds.clear();
    setText($("#account-label"), "Sin iniciar sesión");
    privacyStatus = "Cookies borradas. La cuenta quedó desconectada.";
    renderContent();
    showToast("Cookies borradas y cuenta desconectada", "success");
  } catch (error) {
    privacyStatus = "No se pudieron borrar las cookies. Comprueba los permisos e inténtalo de nuevo.";
    showToast(privacyStatus, "error");
    debug("privacy:cookies-error", { error: String(error) });
  } finally {
    privacyBusy = null;
    renderPrivacyState();
  }
}

function clearLocalCaches() {
  if (!window.confirm("¿Borrar streams, portadas, alias y análisis guardados en este dispositivo? La reproducción y las playlists actuales se conservarán.")) return;
  privacyBusy = "cache";
  renderPrivacyState();
  try {
    player.clearCaches();
    clearCoverCaches();
    lyricsCache.clear();
    resolvedArtistIds.clear();
    resolvedAlbumIds.clear();
    privacyStatus = "Caché local borrada. Las URLs firmadas no se guardan en el estado.";
    showToast("Caché borrada", "success");
  } catch (error) {
    privacyStatus = "No se pudo completar la limpieza de caché. Inténtalo de nuevo.";
    showToast(privacyStatus, "error");
    debug("privacy:cache-error", { error: String(error) });
  } finally {
    privacyBusy = null;
    renderPrivacyState();
  }
}

async function exportDiagnostics() {
  const path = $<HTMLInputElement>("#diagnostics-path").value.trim();
  if (!path) {
    privacyStatus = "Escribe la ruta del archivo de diagnóstico.";
    renderPrivacyState();
    $<HTMLInputElement>("#diagnostics-path").focus();
    return;
  }
  if (!/\.(txt|log)$/i.test(path)) {
    privacyStatus = "El diagnóstico debe terminar en .txt o .log.";
    renderPrivacyState();
    $<HTMLInputElement>("#diagnostics-path").focus();
    return;
  }
  privacyBusy = "diagnostics";
  renderPrivacyState();
  try {
    await api.exportDiagnostics(path);
    privacyStatus = `Diagnóstico exportado en ${path}`;
    debug("diagnostics:export", { path, covers: getCoverCacheStats() });
    showToast(privacyStatus, "success");
  } catch (error) {
    privacyStatus = "No se pudo exportar el diagnóstico. Comprueba la ruta y los permisos de escritura.";
    showToast(privacyStatus, "error");
    debug("diagnostics:export-error", { path, error: String(error) });
  } finally {
    privacyBusy = null;
    renderPrivacyState();
  }
}

type OutputMediaDevices = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };

function outputSelectionSupported(): boolean {
  const setSinkId = (player.audio as unknown as { setSinkId?: unknown }).setSinkId;
  const mediaDevices = (navigator as unknown as { mediaDevices?: { enumerateDevices?: unknown } }).mediaDevices;
  return Boolean(mediaDevices && typeof mediaDevices.enumerateDevices === "function" && typeof setSinkId === "function");
}

function renderOutputStatus(message: string, error = false): void {
  setText($("#output-device-status"), message);
  $("#output-device-status").classList.toggle("field-status--error", error);
}

async function refreshOutputDevices(): Promise<void> {
  const select = $<HTMLSelectElement>("#output-device");
  const authorize = $<HTMLButtonElement>("#output-authorize");
  if (!outputSelectionSupported()) {
    outputDeviceSupported = false;
    select.disabled = true;
    authorize.hidden = true;
    renderOutputStatus("WebView2 no permite cambiar la salida. Se conserva el dispositivo actual.", true);
    return;
  }
  outputDeviceSupported = true;
  outputDeviceBusy = true;
  select.disabled = true;
  authorize.disabled = true;
  renderOutputStatus("Buscando dispositivos…");
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    outputDevices = devices.filter((device, index, all) => device.kind === "audiooutput" && all.findIndex((entry) => entry.deviceId === device.deviceId) === index);
    select.replaceChildren(new Option("Predeterminado del sistema", ""));
    outputDevices.forEach((device, index) => select.add(new Option(device.label || `Dispositivo de salida ${index + 1}`, device.deviceId)));
    if (player.selectedOutputDeviceId && !outputDevices.some((device) => device.deviceId === player.selectedOutputDeviceId)) {
      select.add(new Option("Dispositivo guardado no disponible", player.selectedOutputDeviceId));
    }
    select.value = player.selectedOutputDeviceId;
    select.disabled = false;
    authorize.hidden = !(navigator.mediaDevices as OutputMediaDevices).selectAudioOutput;
    authorize.disabled = false;
    const unnamed = outputDevices.some((device) => !device.label);
    renderOutputStatus(player.outputError
      ? player.outputError
      : unnamed
        ? "Algunos nombres requieren autorización de Windows. Si el cambio se rechaza, se conservará el dispositivo actual."
        : outputDevices.length
          ? "Selecciona la salida de audio. El cambio se aplica a la reproducción y a las mezclas."
          : "No se detectaron salidas adicionales. Se usa el dispositivo del sistema.",
      Boolean(player.outputError));
  } catch (error) {
    select.disabled = true;
    authorize.hidden = true;
    renderOutputStatus("No se pudieron enumerar las salidas de audio. Se conserva el dispositivo actual.", true);
    debug("audio-output:enumerate-error", { error: String(error) });
  } finally {
    outputDeviceBusy = false;
  }
}

async function applySelectedOutput(): Promise<void> {
  const select = $<HTMLSelectElement>("#output-device");
  const previous = player.selectedOutputDeviceId;
  const label = select.selectedOptions[0]?.textContent ?? "Predeterminado del sistema";
  outputDeviceBusy = true;
  select.disabled = true;
  $<HTMLButtonElement>("#output-authorize").disabled = true;
  renderOutputStatus("Aplicando dispositivo de salida…");
  try {
    await player.setOutputDevice(select.value);
    renderOutputStatus(select.value ? `Salida aplicada: ${label}` : "Usando el dispositivo predeterminado del sistema.");
    showToast(`Salida de audio: ${label}`, "success");
  } catch (error) {
    select.value = previous;
    renderOutputStatus(error instanceof Error ? error.message : "No se pudo cambiar la salida. Se conserva el dispositivo actual.", true);
  } finally {
    outputDeviceBusy = false;
    select.disabled = false;
    $<HTMLButtonElement>("#output-authorize").disabled = false;
  }
}

async function authorizeOutputDevice(): Promise<void> {
  const mediaDevices = navigator.mediaDevices as OutputMediaDevices;
  if (!mediaDevices.selectAudioOutput) return;
  outputDeviceBusy = true;
  $<HTMLSelectElement>("#output-device").disabled = true;
  $<HTMLButtonElement>("#output-authorize").disabled = true;
  renderOutputStatus("Esperando la autorización de Windows…");
  try {
    const device = await mediaDevices.selectAudioOutput();
    await player.setOutputDevice(device.deviceId);
    await refreshOutputDevices();
    $<HTMLSelectElement>("#output-device").value = device.deviceId;
    renderOutputStatus(`Salida autorizada y aplicada: ${device.label || "Dispositivo elegido"}`);
    showToast("Dispositivo de salida autorizado", "success");
  } catch (error) {
    const cancelled = error instanceof DOMException && error.name === "AbortError";
    renderOutputStatus(cancelled ? "Selección cancelada. Se conserva el dispositivo actual." : "Windows no permitió elegir otra salida. Se conserva el dispositivo actual.", !cancelled);
  } finally {
    outputDeviceBusy = false;
    $<HTMLSelectElement>("#output-device").disabled = false;
    $<HTMLButtonElement>("#output-authorize").disabled = false;
  }
}

function setupMediaSession(): void {
  if (!("mediaSession" in navigator)) return;
  const actions: Array<[MediaSessionAction, () => void]> = [
    ["play", () => { player.handleMediaCommand("play", "session"); }],
    ["pause", () => { player.handleMediaCommand("pause", "session"); }],
    ["previoustrack", () => { player.handleMediaCommand("previoustrack", "session"); }],
    ["nexttrack", () => { player.handleMediaCommand("nexttrack", "session"); }],
  ];
  for (const [action, handler] of actions) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* Acción no soportada por este runtime. */ }
  }
  try {
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (details.seekTime != null) player.seekTo(details.seekTime);
    });
  } catch { /* WebView2 puede no exponer seekto. */ }
}

function syncMediaSession(): void {
  if (!("mediaSession" in navigator)) return;
  const track = player.current;
  try {
    const trackId = track?.id ?? "";
    if (trackId !== lastMediaSessionTrackId) {
      lastMediaSessionTrackId = trackId;
      if (track && typeof MediaMetadata !== "undefined") {
        const artwork256 = getArtworkUrl(track.thumbnail, 256);
        const artwork512 = getArtworkUrl(track.thumbnail, 512);
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album ?? "",
          artwork: [artwork256, artwork512].filter(Boolean).map((src, index) => ({ src, sizes: index ? "512x512" : "256x256" })),
        });
      } else {
        navigator.mediaSession.metadata = null;
      }
    }
    const playbackState = player.isPlaying ? "playing" : track ? "paused" : "none";
    if (navigator.mediaSession.playbackState !== playbackState) navigator.mediaSession.playbackState = playbackState;
  } catch {
    // Media Session es complementario; un runtime limitado no bloquea la reproducción.
  }
}

async function rateCurrent(rating: "like" | "dislike" | "remove") {
  const track = player.current;
  if (!track) return;
  if (!player.cookiePath) {
    showToast("Inicia sesión para valorar canciones", "error");
    return;
  }
  try {
    debug("rate:start", { id: track.id, rating });
    await api.rateTrack(track.id, rating);
    debug("rate:ok", { id: track.id, rating });
    if (rating === "like") {
      likedIds.add(track.id);
      dislikedIds.delete(track.id);
    } else if (rating === "dislike") {
      dislikedIds.add(track.id);
      likedIds.delete(track.id);
    } else {
      likedIds.delete(track.id);
      dislikedIds.delete(track.id);
    }
    renderRating();
    showToast(rating === "like" ? "Añadido a Me gusta" : rating === "dislike" ? "Marcado como no me gusta" : "Valoración eliminada", "success");
  } catch (err) {
    debug("rate:error", { id: track.id, rating, error: String(err) });
    showError(String(err));
  }
}

function renderRating() {
  const id = player.current?.id ?? "";
  const likeBtn = $<HTMLButtonElement>("#btn-like");
  const dislikeBtn = $<HTMLButtonElement>("#btn-dislike");
  likeBtn.classList.toggle("active", likedIds.has(id));
  dislikeBtn.classList.toggle("active", dislikedIds.has(id));
  setAttr(likeBtn, "aria-pressed", String(likedIds.has(id)));
  setAttr(dislikeBtn, "aria-pressed", String(dislikedIds.has(id)));
  const heroTrack = recent[0] ?? player.current;
  const heroLike = document.querySelector<HTMLButtonElement>("#home-hero-like");
  if (heroLike && heroTrack) {
    const isLiked = likedIds.has(heroTrack.id);
    heroLike.classList.toggle("active", isLiked);
    heroLike.setAttribute("aria-pressed", String(isLiked));
    heroLike.title = isLiked ? "Quitar de Me gusta" : "Me gusta";
  }
  refreshLikeBadges();
}

async function openLoginWindow() {
  try {
    debug("login:open:start");
    await api.openLogin();
    debug("login:open:ok");
    $<HTMLElement>("#login-status").classList.remove("hidden");
    showToast("Completa el inicio de sesión en la ventana abierta");
  } catch (err) {
    debug("login:open:error", { error: String(err) });
    showError(String(err));
  }
}

async function completeLogin() {
  if (loginBusy) return;
  loginBusy = true;
  const button = $<HTMLButtonElement>("#btn-login-done");
  button.setAttribute("disabled", "true");
  try {
    debug("login:finish:start");
    const ok = await api.finishLogin();
    debug("login:finish:result", { ok });
    if (!ok) {
      showToast("Aún no detectamos la sesión. Inicia sesión y vuelve a pulsar.", "error");
      return;
    }
    await player.refreshAccount();
    $<HTMLElement>("#account-label").textContent = "Cuenta conectada";
    closeCookies();
    showToast("Sesión iniciada correctamente", "success");
    await loadHome(true);
    await loadLibrary(true);
    renderContent();
    debug("login:done");
  } catch (err) {
    debug("login:finish:error", { error: String(err) });
    showError(String(err));
  } finally {
    loginBusy = false;
    button.removeAttribute("disabled");
    $<HTMLElement>("#login-status").classList.add("hidden");
  }
}

/** La silueta se dibuja una vez por canción y al redimensionar, nunca en cada tick. */
function paintWave(strip: HTMLElement, id: string) {
  const canvas = strip.querySelector<HTMLCanvasElement>("canvas");
  if (!canvas) return;
  const rect = strip.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  const mask = drawWave(canvas, id, rect.width, rect.height, window.devicePixelRatio || 1);
  if (mask) strip.style.setProperty("--wave-mask", `url("${mask}")`);
}

function updateNowPlayingTrack() {
  const track = player.current;
  if (!track || track.id === lastNpTrackId) return;
  lastNpTrackId = track.id;
  const url = getCoverUrl(track, 512);
  const cover = $<HTMLImageElement>("#np-view-cover");
  const backdrop = $<HTMLImageElement>("#np-view-backdrop");
  if (cover.getAttribute("src") !== url) cover.src = url;
  if (backdrop.getAttribute("src") !== url) backdrop.src = url;
  $<HTMLElement>("#np-view-title").textContent = track.title;
  const npArtist = $<HTMLButtonElement>("#np-view-artist");
  const artists = trackArtists(track);
  npArtist.textContent = track.artist;
  npArtist.disabled = !artists.length;
  npArtist.title = artists.length > 1 ? "Elegir artista" : artists.length === 1 ? `Abrir página de ${artists[0].name}` : "Artista no disponible";
  npArtist.setAttribute("aria-label", `${track.artist}. ${artists.length > 1 ? "Elegir artista" : artists.length === 1 ? `Abrir página de ${artists[0].name}` : "Artista no disponible"}`);
  npArtist.setAttribute("aria-haspopup", "menu");
  npArtist.setAttribute("aria-expanded", "false");
  window.clearTimeout(manualTimer);
  manualOffset = 0;
  manualUntil = 0;
  $<HTMLElement>("#np-wave").style.setProperty("--p", "0");
  paintWave($<HTMLElement>("#np-wave"), track.id);
  void loadLyrics(track.id);
  if (npViewOpen && !reducedMotion()) {
    for (const selector of ["#np-view-cover", "#np-view-backdrop", "#np-view-title", "#np-view-artist", "#np-lyrics"]) {
      $<HTMLElement>(selector).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: "ease-out" });
    }
  }
}

function openNowPlaying(opener?: HTMLElement) {
  const track = player.current;
  if (!track || npViewOpen || compact) return;
  if (lyricsOpen) {
    $<HTMLElement>("#lyrics-panel").classList.add("hidden");
    lyricsOpen = false;
    renderToggleStates();
  }
  npOpener = opener ?? document.activeElement as HTMLElement;
  npViewOpen = true;
  document.body.classList.add("np-open");
  $<HTMLElement>("#np-view").classList.remove("hidden");
  $<HTMLElement>(".shell").inert = true;
  $<HTMLElement>(".player").inert = true;
  updateNowPlayingTrack();
  const volume = $<HTMLInputElement>("#np-volume");
  volume.value = String(player.vol);
  volume.style.setProperty("--fill", `${Math.round(player.vol * 100)}%`);
  renderProgress();
  lastLyricIndex = -1;
  updateLyricsHighlight(true);
  npTabbed = false;
  const view = $<HTMLElement>("#np-view");
  npAnim?.cancel();
  if (!reducedMotion()) {
    npAnim = view.animate(
      [{ opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }],
      { duration: 300, easing: "ease-out" },
    );
  }
  view.focus();
}

function closeNowPlaying() {
  if (!npViewOpen) return;
  npViewOpen = false;
  npTabbed = false;
  document.body.classList.remove("np-open");
  const view = $<HTMLElement>("#np-view");
  for (const animation of view.getAnimations()) animation.cancel();
  const finish = () => {
    view.classList.add("hidden");
    npAnim = null;
  };
  npAnim?.cancel();
  if (reducedMotion()) {
    finish();
  } else {
    npAnim = view.animate(
      [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(16px)" }],
      { duration: 300, easing: "ease-in" },
    );
    npAnim.onfinish = finish;
  }
  $<HTMLElement>(".shell").inert = false;
  $<HTMLElement>(".player").inert = false;
  npOpener?.focus();
  npOpener = null;
}

function trapNpFocus(event: KeyboardEvent) {
  if (!$<HTMLElement>("#context-menu").hidden) return;
  const view = $<HTMLElement>("#np-view");
  const focusable = [...view.querySelectorAll<HTMLElement>("button, input, [tabindex]:not([tabindex='-1'])")]
    .filter((element) => !element.hasAttribute("disabled"));
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!focusable.includes(document.activeElement as HTMLElement)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return;
  }
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

let alternativePrompt: { original: Track; alternatives: StreamAlternative[] } | null = null;

function renderAlternativePrompt() {
  const list = $<HTMLDivElement>("#replacement-list");
  if (!alternativePrompt) {
    list.innerHTML = "";
    return;
  }
  list.innerHTML = alternativePrompt.alternatives.map((alternative, index) => {
    const track = alternative.track;
    return `<button class="replacement-option" data-replacement="${index}">
      <img ${coverAttrs(track, 56)} alt="" />
      <span class="replacement-option__body">
        <strong class="replacement-option__title">${escapeHtml(track.title)}</strong>
        <span class="replacement-option__artist">${escapeHtml(track.artist)}</span>
        <span class="replacement-option__album">${escapeHtml(track.album || "Sin álbum")}</span>
      </span>
      <span class="replacement-option__duration">${escapeHtml(track.duration)}</span>
    </button>`;
  }).join("");
  list.querySelectorAll<HTMLButtonElement>("[data-replacement]").forEach((button) => {
    button.onclick = () => {
      const choice = alternativePrompt?.alternatives[Number(button.dataset.replacement)];
      const original = alternativePrompt?.original;
      if (!choice || !original) return;
      closeTopModal();
      alternativePrompt = null;
      player.useAlternative(original, choice);
      showToast("Versión disponible seleccionada", "success");
      void player.playAt(player.currentIndex, true);
    };
  });
}

const modalStack: { modal: HTMLElement; opener: HTMLElement }[] = [];

function modalFocusable(modal: HTMLElement): HTMLElement[] {
  return [...modal.querySelectorAll<HTMLElement>("button, input, select, [tabindex]:not([tabindex='-1'])")]
    .filter((element) => !element.hasAttribute("disabled"));
}

function openModal(selector: string, opener: HTMLElement) {
  const modal = $<HTMLElement>(selector);
  if (modalStack.some((entry) => entry.modal === modal)) return;
  if (modalStack.length === 0) {
    $<HTMLElement>(".shell").inert = true;
    $<HTMLElement>(".player").inert = true;
  }
  modalStack.push({ modal, opener });
  modal.classList.remove("hidden");
  modalFocusable(modal)[0]?.focus();
}

function closeTopModal() {
  const entry = modalStack.pop();
  if (!entry) return;
  entry.modal.classList.add("hidden");
  if (entry.modal.id === "cookies-modal") void api.closeLogin();
  if (modalStack.length) {
    entry.opener.focus();
  } else {
    $<HTMLElement>(".shell").inert = false;
    $<HTMLElement>(".player").inert = false;
    entry.opener.focus();
  }
}

function trapModalFocus(event: KeyboardEvent) {
  const modal = modalStack[modalStack.length - 1]?.modal;
  if (!modal) return;
  const focusable = modalFocusable(modal);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!focusable.includes(document.activeElement as HTMLElement)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function lyricsHtml(): string {
  if (lyricsError) {
    return `<p class="lyrics-empty">No se pudo cargar la letra. <button class="lyrics-retry" data-lyrics-retry aria-label="Reintentar carga de letra">Reintentar</button></p>`;
  }
  if (!lyricLines.length) return `<p class="lyrics-empty">No hay letra disponible para esta canción.</p>`;
  const note = lyricsSynced ? "" : `<p class="lyrics-note">Letra sin sincronización</p>`;
  return note + lyricLines.map((line, i) => `<p class="lyric-line" data-i="${i}">${escapeHtml(line.text) || "&nbsp;"}</p>`).join("");
}

function npLyricsFades(): string {
  return "";
}

function npLyricsMessage(): string {
  const message = lyricsError
    ? `<p class="lyrics-empty">No se pudo cargar la letra. <button class="lyrics-retry" data-lyrics-retry aria-label="Reintentar carga de letra">Reintentar</button></p>`
    : lyricsLoading
      ? skeletonHtml("rows", 4)
      : `<p class="lyrics-empty">No hay letra disponible para esta canción.</p>`;
  return `<div class="np-lyrics-message">${message}</div>${npLyricsFades()}`;
}

function cacheLyricOffsets() {
  const track = document.querySelector<HTMLElement>("#np-lyrics-track");
  if (!track) {
    lyricOffsets = [];
    return;
  }
  lyricOffsets = [...track.querySelectorAll<HTMLElement>(".lyric-line")].map((line) => ({
    top: line.offsetTop,
    height: line.offsetHeight,
  }));
}

function lyricAutoY(index: number): number {
  const viewport = $<HTMLElement>("#np-lyrics");
  const line = lyricOffsets[index];
  if (!line) return 0;
  const first = lyricOffsets[0];
  const last = lyricOffsets[lyricOffsets.length - 1];
  const center = viewport.clientHeight / 2;
  const min = center - (last.top + last.height / 2);
  const max = center - (first.top + first.height / 2);
  return Math.max(min, Math.min(max, center - (line.top + line.height / 2)));
}

function applyLyricTransform(smooth = true) {
  const track = document.querySelector<HTMLElement>("#np-lyrics-track");
  if (!track || lastLyricIndex < 0) return;
  track.classList.toggle("is-manual", !smooth);
  const min = lyricAutoY(lyricOffsets.length - 1);
  const max = lyricAutoY(0);
  currentLyricY = Math.max(min, Math.min(max, lyricAutoY(lastLyricIndex) + manualOffset));
  track.style.transform = `translateY(${currentLyricY}px)`;
}

function updateLyricDistances(active: number) {
  const lines = [...document.querySelectorAll<HTMLElement>("#np-lyrics-track .lyric-line")];
  if (!lines.length) return;
  for (const line of document.querySelectorAll<HTMLElement>("#np-lyrics-track .lyric-line[data-dist]")) {
    line.removeAttribute("data-dist");
  }
  const from = Math.max(0, active - 3);
  const to = Math.min(lines.length - 1, active + 3);
  for (let i = from; i <= to; i += 1) lines[i].dataset.dist = String(Math.abs(i - active));
  lyricRange = [from, to];
}

function updateLyricButton(active: number) {
  const button = $<HTMLButtonElement>("#np-lyrics-now");
  if (!button) return;
  button.hidden = performance.now() >= manualUntil || Math.abs(currentLyricY - lyricAutoY(active)) <= 24;
}

function renderNpLyrics() {
  const body = document.querySelector<HTMLElement>("#np-lyrics");
  if (!body) return;
  $<HTMLElement>(".np-view__layout").classList.toggle("np-view__layout--solo", !lyricsLoading && !lyricLines.length);
  body.classList.toggle("is-plain", !lyricsSynced && lyricLines.length > 0);
  window.clearTimeout(manualTimer);
  manualOffset = 0;
  manualUntil = 0;
  lyricRange = [-1, -1];
  lastLyricIndex = -1;
  if (!lyricLines.length || lyricsError || lyricsLoading) {
    body.innerHTML = npLyricsMessage();
    return;
  }
  const note = lyricsSynced ? "" : `<p class="lyrics-note np-lyrics-note">Letra sin sincronización</p>`;
  const lines = lyricLines
    .map((line, i) => `<p class="lyric-line" data-i="${i}">${escapeHtml(line.text) || "&nbsp;"}</p>`)
    .join("");
  body.innerHTML = `${note}<div class="np-lyrics-track" id="np-lyrics-track">${lines}</div>${npLyricsFades()}<button class="np-lyrics-now" id="np-lyrics-now" hidden>Línea actual</button>`;
  cacheLyricOffsets();
  if (npViewOpen) updateLyricsHighlight(true);
}

function renderPanelLyrics() {
  $<HTMLElement>("#lyrics-body").innerHTML = lyricsHtml();
}

async function loadLyrics(trackId: string, force = false) {
  if (!force && trackId === lastLyricId) return;
  const cached = !force ? lyricsCache.get(trackId) : undefined;
  if (cached) {
    lyricLines = cached.lines;
    lyricsSynced = cached.synced;
    lyricsError = false;
    lyricsLoading = false;
    lastLyricId = trackId;
    if (lastRenderedLyricTrack === trackId) return;
  } else {
    if (trackId === lastLyricId && !force) return;
    lastLyricId = trackId;
    lyricLines = [];
    lyricsSynced = false;
    lyricsError = false;
    lyricsLoading = true;
    lastLyricIndex = -1;
    renderPanelLyrics();
    renderNpLyrics();
    try {
      const result = await api.lyrics(trackId);
      if (player.current?.id !== trackId) {
        lyricsLoading = false;
        return;
      }
      lyricLines = result.lines ?? [];
      lyricsSynced = Boolean(result.synced);
      lyricsCache.set(trackId, { lines: lyricLines, synced: lyricsSynced });
    } catch {
      lyricLines = [];
      lyricsError = true;
    }
    lyricsLoading = false;
  }
  lastLyricIndex = -1;
  lastRenderedLyricTrack = trackId;
  renderPanelLyrics();
  renderNpLyrics();
}

function updateLyricsHighlight(force = false) {
  if (!lyricLines.length || (!lyricsOpen && !npViewOpen)) return;
  let active = -1;
  if (lyricsSynced) {
    const now = player.audio.currentTime + 0.2;
    active = 0;
    for (let i = 0; i < lyricLines.length; i += 1) {
      if (now >= lyricLines[i].time) active = i;
      else break;
    }
  }
  if (lyricsOpen && active !== lastLyricIndex) {
    const panel = $<HTMLElement>("#lyrics-body");
    panel.querySelectorAll<HTMLElement>(".lyric-line").forEach((el) => {
      el.classList.toggle("active", Number(el.dataset.i) === active);
    });
    panel.querySelector<HTMLElement>(".lyric-line.active")?.scrollIntoView({ block: "center", behavior: "auto" });
  }
  if (!npViewOpen || document.body.classList.contains("app-hidden")) {
    lastLyricIndex = active;
    return;
  }
  if (!force && active === lastLyricIndex) return;
  lastLyricIndex = active;
  if (active < 0) {
    for (const line of document.querySelectorAll<HTMLElement>("#np-lyrics-track .lyric-line[data-dist]")) {
      line.removeAttribute("data-dist");
    }
    lyricRange = [-1, -1];
    return;
  }
  updateLyricDistances(active);
  // La línea activa pasa a peso 700 y puede volver a ajustarse: medimos de nuevo
  // antes de centrar, si no el bloque salta arriba/abajo al cambiar de línea.
  cacheLyricOffsets();
  applyLyricTransform(true);
  updateLyricButton(active);
}

function openCookies() {
  debug("modal:cookies:open", { connected: Boolean(player.cookiePath) });
  $<HTMLInputElement>("#cookies-path").value = player.cookiePath ?? "";
  openModal("#cookies-modal", $<HTMLElement>("#cookies-btn"));
}

function closeCookies() {
  closeTopModal();
}

async function importCookies() {
  const path = $<HTMLInputElement>("#cookies-path").value.trim() || null;
  try {
    await api.setCookies(path);
    const saved = await api.getState();
    if (path && saved.cookiesPath !== path) {
      showToast("La ruta no existe o no es válida", "error");
      return;
    }
    player.setCookiesPath(path);
    $<HTMLElement>("#account-label").textContent = path ? "Cuenta conectada" : "Sin iniciar sesión";
    closeCookies();
    showToast(path ? "Cuenta conectada" : "Cuenta desconectada", "success");
    if (view === "library") await loadLibrary(true);
    renderContent();
  } catch (err) {
    showError(String(err));
  }
}

function openContextMenu(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  const menu = $<HTMLElement>("#context-menu");
  const target = event.target as HTMLElement;
  const card = target.closest<HTMLElement>("[data-track]");
  const queueRow = target.closest<HTMLElement>("[data-q]");
  const trackRow = target.closest<HTMLElement>(".track-row[data-index]");
  const artistCard = target.closest<HTMLElement>("[data-artist]");
  const inPlayer = Boolean(target.closest(".player"));

  let track: Track | null = null;
  let list: Track[] = [];
  let index = 0;
  if (card) {
    const [key, raw] = (card.dataset.track ?? "").split(":");
    list = listFromKey(key);
    index = Number(raw);
    track = list[index] ?? null;
  } else if (queueRow) {
    list = player.tracks;
    index = Number(queueRow.dataset.q);
    track = list[index] ?? null;
  } else if (trackRow) {
    list = listFromKey(trackRow.closest<HTMLElement>("[data-list]")?.dataset.list);
    index = Number(trackRow.dataset.index);
    track = list[index] ?? null;
  } else if (inPlayer) {
    track = player.current;
    list = player.tracks;
    index = player.currentIndex;
  } else if (artistCard) {
    list = topArtists()[Number(artistCard.dataset.artist)]?.[1] ?? [];
    track = list[0] ?? null;
  }

  const items: { label: string; action: () => void }[] = [];
  if (track) {
    const current = track;
    items.push({ label: "Reproducir", action: () => {
      if (queueRow || inPlayer) void player.playAt(index);
      else playIndependent(current);
    } });
    items.push({ label: "Añadir a la cola", action: () => { player.addToQueue(current); renderQueue(); } });
    items.push({ label: "Reproducir a continuación", action: () => { player.playNext(current); renderQueue(); } });
    for (const artist of trackArtists(current)) {
      items.push({ label: `Ir a ${artist.name}`, action: () => { if (npViewOpen) closeNowPlaying(); openArtistEntry(artist); } });
    }
    items.push({ label: "Ir al álbum", action: () => { if (npViewOpen) closeNowPlaying(); openAlbumByTrack(current); } });
    items.push({
      label: likedIds.has(current.id) ? "Quitar de Me gusta" : "Me gusta",
      action: () => void rateCurrent(likedIds.has(current.id) ? "remove" : "like"),
    });
  }
  if (inPlayer) {
    items.push({ label: "Mostrar letra", action: () => $<HTMLButtonElement>("#btn-lyrics").click() });
    items.push({ label: "Mostrar cola", action: () => $<HTMLButtonElement>("#btn-queue").click() });
  }
  if (!items.length) return;

  menu.innerHTML = items
    .map((item, i) => `<button class="context-menu__item" data-mi="${i}" role="menuitem">${escapeHtml(item.label)}</button>`)
    .join("");
  menu.hidden = false;
  menu.style.left = `${Math.min(event.clientX, window.innerWidth - 215)}px`;
  menu.style.top = `${Math.min(event.clientY, window.innerHeight - items.length * 38 - 24)}px`;
  menu.querySelectorAll<HTMLButtonElement>("[data-mi]").forEach((button) => {
    button.onclick = () => {
      items[Number(button.dataset.mi)].action();
      menu.hidden = true;
    };
  });
}

function bindEvents() {
  searchInput.addEventListener("input", () => {
    window.clearTimeout(suggestTimer);
    suggestTimer = window.setTimeout(renderSuggestions, 180);
  });
  searchInput.addEventListener("focus", () => {
    if (!searchInput.value.trim()) renderSuggestions();
  });
  searchInput.addEventListener("keydown", (event) => {
    const box = $<HTMLElement>("#search-suggestions");
    const buttons = [...box.querySelectorAll<HTMLButtonElement>(".search-suggestion")];
    if (event.key === "Escape") {
      hideSuggestions();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (box.hidden || !buttons.length) return;
      event.preventDefault();
      suggestIndex = event.key === "ArrowDown"
        ? (suggestIndex + 1) % buttons.length
        : (suggestIndex - 1 + buttons.length) % buttons.length;
      buttons.forEach((button, i) => button.classList.toggle("is-active", i === suggestIndex));
      return;
    }
    if (event.key === "Enter") {
      if (!box.hidden && suggestIndex >= 0 && buttons[suggestIndex]) {
        buttons[suggestIndex].click();
        return;
      }
      hideSuggestions();
      void doSearch();
    }
  });
  document.querySelector<HTMLElement>(".now-playing")?.addEventListener("click", (event) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    openNowPlaying(event.currentTarget as HTMLElement);
  });
  $<HTMLButtonElement>("#np-open").onclick = () => openNowPlaying($<HTMLButtonElement>("#np-open"));
  $<HTMLButtonElement>("#np-title").onclick = () => {
    const track = player.current;
    if (track) openAlbumByTrack(track);
  };
  $<HTMLButtonElement>("#np-artist").onclick = (event) => {
    const track = player.current;
    if (track) openArtistPicker(track, event.currentTarget as HTMLElement);
  };
  $<HTMLButtonElement>("#np-back").onclick = closeNowPlaying;
  $<HTMLButtonElement>("#np-view-artist").onclick = (event) => {
    const track = player.current;
    if (track) openArtistPicker(track, event.currentTarget as HTMLElement);
  };
  $<HTMLElement>("#np-view").addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const abJump = target.closest<HTMLElement>("[data-ab-jump]")?.dataset.abJump;
    if (abJump === "a" || abJump === "b") {
      jumpAb(abJump);
      return;
    }
    const action = target.closest<HTMLElement>("[data-np-action]")?.dataset.npAction;
    if (action) {
      if (action === "queue") {
        closeNowPlaying();
        $<HTMLButtonElement>("#btn-queue").click();
      } else {
        const source = action === "play" ? "#btn-play" : action === "prev" ? "#btn-prev" : action === "next" ? "#btn-next" : action === "shuffle" ? "#btn-shuffle" : action === "repeat" ? "#btn-repeat" : "#btn-like";
        $<HTMLButtonElement>(source).click();
      }
      return;
    }
    if (target.closest("[data-lyrics-retry]") && player.current) void loadLyrics(player.current.id, true);
  });
  $<HTMLInputElement>("#np-volume").oninput = (event) => {
    const input = event.currentTarget as HTMLInputElement;
    player.setVolume(Number(input.value));
    input.style.setProperty("--fill", `${Math.round(player.vol * 100)}%`);
  };
  const npWave = $<HTMLElement>("#np-wave");
  const npTip = $<HTMLElement>("#np-wave-tip");
  const seekFromEvent = (event: MouseEvent) => {
    const rect = npWave.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  };
  const showTip = (event: MouseEvent) => {
    npTip.textContent = formatTime(seekFromEvent(event) * (player.audio.duration || 0));
    npTip.style.left = `${seekFromEvent(event) * 100}%`;
    npTip.hidden = false;
  };
  npWave.addEventListener("pointerdown", (event) => {
    if (!Number.isFinite(player.audio.duration) || player.audio.duration <= 0) return;
    npDragging = true;
    npWave.setPointerCapture(event.pointerId);
    npWave.classList.add("is-dragging");
    player.seek(seekFromEvent(event));
    lastDragSeek = performance.now();
    showTip(event);
  });
  npWave.addEventListener("pointermove", (event) => {
    if (npDragging && performance.now() - lastDragSeek >= 100) {
      lastDragSeek = performance.now();
      player.seek(seekFromEvent(event));
    }
    showTip(event);
  });
  const endDrag = (event: PointerEvent) => {
    if (!npDragging) return;
    if (Number.isFinite(player.audio.duration) && player.audio.duration > 0) player.seek(seekFromEvent(event));
    npDragging = false;
    npWave.classList.remove("is-dragging");
    npTip.hidden = true;
    if (npWave.hasPointerCapture(event.pointerId)) npWave.releasePointerCapture(event.pointerId);
  };
  npWave.addEventListener("pointerup", endDrag);
  npWave.addEventListener("pointercancel", endDrag);
  npWave.addEventListener("pointerleave", () => {
    if (!npDragging) npTip.hidden = true;
  });
  const npSeek = $<HTMLInputElement>("#np-seek");
  npSeek.oninput = () => {
    const duration = player.audio.duration;
    if (Number.isFinite(duration) && duration > 0) player.seek(Number(npSeek.value) / 1000);
  };
  npSeek.onkeydown = (event) => {
    const duration = player.audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      player.seek(Math.max(0, (player.audio.currentTime - 5) / duration));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      player.seek(Math.min(1, (player.audio.currentTime + 5) / duration));
    } else if (event.key === "Home") {
      event.preventDefault();
      player.seek(0);
    } else if (event.key === "End") {
      event.preventDefault();
      player.seek(1);
    }
  };
  const npLyrics = $<HTMLElement>("#np-lyrics");
  npLyrics.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("#np-lyrics-now")) {
      window.clearTimeout(manualTimer);
      manualOffset = 0;
      manualUntil = 0;
      applyLyricTransform(true);
      $<HTMLButtonElement>("#np-lyrics-now").hidden = true;
      return;
    }
    const line = target.closest<HTMLElement>(".lyric-line");
    if (!line || !lyricsSynced) return;
    const time = lyricLines[Number(line.dataset.i)]?.time;
    const duration = player.audio.duration;
    if (time == null || time < 0 || !Number.isFinite(duration) || duration <= 0) return;
    player.seek(time / duration);
  });
  npLyrics.addEventListener("wheel", (event) => {
    if (!npViewOpen || !lyricsSynced || !lyricLines.length || lastLyricIndex < 0) return;
    event.preventDefault();
    manualOffset -= event.deltaY;
    manualUntil = performance.now() + 4000;
    window.clearTimeout(manualTimer);
    manualTimer = window.setTimeout(() => {
      manualOffset = 0;
      manualUntil = 0;
      applyLyricTransform(true);
      const button = document.querySelector<HTMLButtonElement>("#np-lyrics-now");
      if (button) button.hidden = true;
    }, 4000);
    applyLyricTransform(false);
    updateLyricButton(lastLyricIndex);
  }, { passive: false });

  document.querySelectorAll<HTMLButtonElement>(".nav__item").forEach((button) => {
    button.onclick = async () => {
      const nextView = button.dataset.view as View;
      if (nextView === view) return;
      view = nextView;
      updateNav();
      if (view === "home") {
        if (!homeLoaded) showSkeleton("hero", 4);
        await loadHome();
      } else if (view === "library") {
        if (!libraryLoaded) showSkeleton("grid", 6);
        await loadLibrary();
      }
      renderContent();
    };
  });

  // Los botones dentro de secciones (Inicio) ya tienen su propio handler;
  // este global es solo para los resultados de búsqueda.
  content.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-list]")) return;
    const button = target.closest<HTMLButtonElement>("[data-play]");
    if (!button) return;
    const index = Number(button.dataset.play);
    debug("play:radio", { list: "results", index, id: results[index]?.id ?? null });
    playIndependent(results[index]);
  });

  content.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-list]")) return;
    const row = target.closest<HTMLElement>(".track-row");
    if (event.button === 0 && row && !(target as HTMLElement).closest("button")) {
      playIndependent(results[Number(row.dataset.index)]);
    }
  });

  $<HTMLButtonElement>("#btn-play").onclick = () => {
    debug("control:toggle", { playing: player.isPlaying, id: player.current?.id ?? null });
    player.toggle();
  };
  $<HTMLButtonElement>("#btn-next").onclick = () => {
    debug("control:next");
    player.next();
  };
  $<HTMLButtonElement>("#btn-prev").onclick = () => {
    debug("control:prev");
    player.prev();
  };
  $<HTMLButtonElement>("#btn-shuffle").onclick = () => player.toggleShuffle();
  $<HTMLButtonElement>("#btn-dj-start").onclick = () => void startDjSession();
  $<HTMLButtonElement>("#btn-mix").onclick = () => player.cycleCrossfade();
  $<HTMLButtonElement>("#btn-repeat").onclick = () => player.cycleRepeat();
  $<HTMLButtonElement>("#btn-retry").onclick = () => {
    debug("control:retry", { id: player.current?.id ?? null });
    player.retry();
  };
  $<HTMLButtonElement>("#btn-like").onclick = () => {
    const id = player.current?.id;
    if (!id) return;
    void rateCurrent(likedIds.has(id) ? "remove" : "like");
  };
  $<HTMLButtonElement>("#btn-dislike").onclick = () => {
    const id = player.current?.id;
    if (!id) return;
    void rateCurrent(dislikedIds.has(id) ? "remove" : "dislike");
  };

  const sleepChoices = [0, 15, 30, 60];
  let sleepIndex = 0;
  $<HTMLButtonElement>("#btn-sleep").onclick = () => {
    sleepIndex = (sleepIndex + 1) % sleepChoices.length;
    player.setSleepTimer(sleepChoices[sleepIndex]);
    renderToggleStates();
    showToast(sleepChoices[sleepIndex] ? `Pausa en ${sleepChoices[sleepIndex]} min` : "Temporizador desactivado");
  };

  $<HTMLButtonElement>("#btn-mini").onclick = async () => {
    if (npViewOpen) closeNowPlaying();
    compact = !compact;
    const win = getCurrentWindow();
    await win.setSize(compact ? new LogicalSize(360, 150) : new PhysicalSize(1180, 760));
    document.querySelector(".app")?.classList.toggle("compact", compact);
    if (compact) {
      miniPinned = true;
      await win.setAlwaysOnTop(true);
      renderToggleStates();
    } else if (miniPinned) {
      miniPinned = false;
      await win.setAlwaysOnTop(false);
      renderToggleStates();
    }
  };

  $<HTMLButtonElement>("#shortcuts-btn").onclick = () => {
    debug("modal:shortcuts:open");
    openModal("#shortcuts-modal", $<HTMLButtonElement>("#shortcuts-btn"));
  };
  $<HTMLButtonElement>("#shortcuts-close").onclick = () => {
    debug("modal:shortcuts:close");
    closeTopModal();
  };
  $<HTMLButtonElement>("#btn-queue").onclick = () => {
    queuePanel.classList.toggle("hidden");
    if (!queuePanel.classList.contains("hidden")) {
      $<HTMLElement>("#lyrics-panel").classList.add("hidden");
      lyricsOpen = false;
    }
    renderToggleStates();
  };
  $<HTMLButtonElement>("#queue-close").onclick = () => {
    queuePanel.classList.add("hidden");
    renderToggleStates();
  };
  $<HTMLButtonElement>("#btn-lyrics").onclick = () => {
    const panel = $<HTMLElement>("#lyrics-panel");
    lyricsOpen = panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !lyricsOpen);
    queuePanel.classList.add("hidden");
    if (lyricsOpen && player.current) void loadLyrics(player.current.id);
    renderToggleStates();
  };
  $<HTMLButtonElement>("#lyrics-close").onclick = () => {
    $<HTMLElement>("#lyrics-panel").classList.add("hidden");
    lyricsOpen = false;
    renderToggleStates();
  };
  $<HTMLButtonElement>("#queue-clear").onclick = () => {
    player.clearUpcoming();
    renderQueue();
  };
  $<HTMLButtonElement>("#btn-pin").onclick = async () => {
    pinned = !pinned;
    await getCurrentWindow().setAlwaysOnTop(pinned);
    renderToggleStates();
  };
  const seekInput = $<HTMLInputElement>("#seek");
  seekInput.onpointerdown = () => { seeking = true; };
  seekInput.onpointerup = () => { seeking = false; };
  seekInput.oninput = (event) => {
    const ratio = Number((event.target as HTMLInputElement).value) / 1000;
    if (ratio < lastSeekRatio - 0.005) $<HTMLElement>(".player").style.setProperty("--p", "0");
    lastSeekRatio = ratio;
    player.seek(ratio);
  };
  const seekPreview = $<HTMLElement>("#seek-preview");
  seekInput.onmousemove = (event) => {
    const bounds = seekInput.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    seekPreview.textContent = formatTime(ratio * (player.audio.duration || 0));
    seekPreview.style.left = `${event.clientX - bounds.left}px`;
    seekPreview.hidden = false;
  };
  seekInput.onmouseleave = () => { seekPreview.hidden = true; };
  seekInput.removeAttribute("title");
  $<HTMLInputElement>("#volume").oninput = (event) =>
    player.setVolume(Number((event.target as HTMLInputElement).value));

  $<HTMLButtonElement>("#cookies-btn").onclick = openCookies;
  $<HTMLButtonElement>("#btn-login").onclick = () => void openLoginWindow();
  $<HTMLButtonElement>("#btn-login-done").onclick = () => void completeLogin();
  $<HTMLButtonElement>("#cookies-close").onclick = closeCookies;
  $<HTMLButtonElement>("#cookies-save").onclick = () => void importCookies();
  $<HTMLButtonElement>("#privacy-btn").onclick = openPrivacy;
  $<HTMLButtonElement>("#privacy-close").onclick = closeTopModal;
  $<HTMLButtonElement>("#privacy-history").onclick = () => void clearLocalHistory();
  $<HTMLButtonElement>("#privacy-cookies").onclick = () => void clearAccountCookies();
  $<HTMLButtonElement>("#privacy-cache").onclick = clearLocalCaches;
  $<HTMLButtonElement>("#diagnostics-export").onclick = () => void exportDiagnostics();
  $<HTMLButtonElement>("#playlist-editor-close").onclick = closePlaylistEditor;
  $<HTMLButtonElement>("#playlist-editor-cancel").onclick = closePlaylistEditor;
  $<HTMLFormElement>("#playlist-editor-form").onsubmit = (event) => {
    event.preventDefault();
    void savePlaylistEditor();
  };
  $<HTMLButtonElement>("#playlist-picker-close").onclick = closePlaylistPicker;
  $<HTMLButtonElement>("#playlist-picker-create").onclick = () => {
    const track = pendingPlaylistTrack;
    const opener = playlistPickerOpener;
    closePlaylistPicker();
    pendingPlaylistTrack = track;
    openPlaylistEditor("create", null, opener ?? undefined);
  };
  $<HTMLButtonElement>("#eq-toggle").onclick = () => void player.setEqEnabled(!player.eqIsEnabled).then(renderEq);
  $<HTMLSelectElement>("#eq-preset").onchange = (event) => {
    const values = EQ_PRESETS[(event.target as HTMLSelectElement).value];
    if (!values) return;
    eqDraft = [...values];
    updateEqControls();
    if (player.eqIsEnabled) void applyEqDraft();
  };
  $<HTMLButtonElement>("#eq-reset").onclick = () => {
    eqDraft = [...EQ_PRESETS.flat];
    updateEqControls();
    if (player.eqIsEnabled) void applyEqDraft();
  };
  $<HTMLSelectElement>("#output-device").onchange = () => void applySelectedOutput();
  $<HTMLButtonElement>("#output-authorize").onclick = () => void authorizeOutputDevice();
  $<HTMLButtonElement>("#cookies-clear").onclick = () => {
    if (!window.confirm("¿Borrar las cookies guardadas y desconectar la cuenta? El historial y las playlists locales se conservarán.")) return;
    const button = $<HTMLButtonElement>("#cookies-clear");
    button.disabled = true;
    void api.clearCookies().then(() => {
      $<HTMLInputElement>("#cookies-path").value = "";
      player.setCookiesPath(null);
      $<HTMLElement>("#account-label").textContent = "Sin iniciar sesión";
      liked = [];
      playlists = [];
      likedIds.clear();
      dislikedIds.clear();
      closeCookies();
      renderContent();
      showToast("Cookies borradas y cuenta desconectada", "success");
    }).catch((error) => {
      showToast("No se pudieron borrar las cookies. Inténtalo de nuevo.", "error");
      debug("privacy:cookies-error", { error: String(error) });
    }).finally(() => { button.disabled = false; });
  };

  const win = getCurrentWindow();
  $<HTMLButtonElement>("#win-min").onclick = () => void win.minimize();
  $<HTMLButtonElement>("#win-max").onclick = () => void win.toggleMaximize();
  $<HTMLButtonElement>("#win-close").onclick = () => void win.close();

  document.addEventListener("keydown", (event) => {
    const cookiesModal = $<HTMLElement>("#cookies-modal");
    const shortcutsModal = $<HTMLElement>("#shortcuts-modal");
    const statsModal = $<HTMLElement>("#stats-modal");
    const cookiesOpen = !cookiesModal.classList.contains("hidden");
    const shortcutsOpen = !shortcutsModal.classList.contains("hidden");
    const statsOpen = !statsModal.classList.contains("hidden");
    const contextMenu = $<HTMLElement>("#context-menu");
    const targetEl = event.target as HTMLElement;
    const typing = targetEl.tagName === "INPUT" || targetEl.tagName === "TEXTAREA" || targetEl.isContentEditable;
    const searchShortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k";
    if (!modalStack.length && !npViewOpen && (searchShortcut || (event.key === "/" && !typing))) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    const abKey = event.key.toLowerCase();
    if (!modalStack.length && !typing && player.current && !event.ctrlKey && !event.metaKey && !event.altKey && (abKey === "a" || abKey === "b")) {
      event.preventDefault();
      if (event.shiftKey) jumpAb(abKey);
      else setAbPoint(abKey);
      return;
    }
    if (modalStack.length && event.key === "Escape") {
      const closingReplacement = modalStack[modalStack.length - 1]?.modal.id === "replacement-modal";
      closeTopModal();
      if (closingReplacement) alternativePrompt = null;
      return;
    }
    if (modalStack.length && event.key === "Tab") {
      trapModalFocus(event);
      return;
    }
    if (event.key === "Escape" && npViewOpen) {
      closeNowPlaying();
      return;
    }
    if (event.key === "Tab" && npViewOpen) {
      npTabbed = true;
      trapNpFocus(event);
      return;
    }
    if (npViewOpen) {
      const target = event.target as HTMLElement;
      const tag = target.tagName;
      const isRange = tag === "INPUT" && (target as HTMLInputElement).type === "range";
      if ((tag === "INPUT" && !isRange) || tag === "TEXTAREA") return;
      if (event.code === "Space" || event.key === "Enter") {
        const onButton = Boolean(target.closest("button"));
        if (!onButton && event.code === "Space") {
          event.preventDefault();
          player.toggle();
        } else if (onButton && !npTabbed) {
          event.preventDefault();
          if (event.code === "Space") player.toggle();
        }
        return;
      }
      return;
    }
    if (event.key === "Escape" && !contextMenu.hidden) {
      closeArtistPicker();
      return;
    }
    const tag = (event.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || cookiesOpen || shortcutsOpen || statsOpen) return;
    if (event.code === "Space") {
      event.preventDefault();
      player.toggle();
    } else if (event.code === "ArrowLeft") {
      player.audio.currentTime = Math.max(0, player.audio.currentTime - 5);
    } else if (event.code === "ArrowRight") {
      player.audio.currentTime += 5;
    }
  });

  void listen<string>("media-control", (event) => {
    if (event.payload === "playpause") player.handleMediaCommand("playpause", "global");
    else if (event.payload === "next") player.handleMediaCommand("nexttrack", "global");
    else if (event.payload === "prev") player.handleMediaCommand("previoustrack", "global");
  });
}

async function start() {
  showSkeleton("hero");
  setupMediaSession();
  await player.init();
  void api.updateYtdlp().then((result) => debug("ytdlp:update", result)).catch((error) => debug("ytdlp:error", { error: String(error) }));
  void appDataDir().then((dir) => {
    const input = $<HTMLInputElement>("#backup-path");
    const separator = dir.endsWith("\\") || dir.endsWith("/") ? "" : "\\";
    input.value = `${dir}${separator}yt-music-backup.json`;
    $<HTMLInputElement>("#diagnostics-path").value = `${dir}${separator}sonqo-diagnostics.txt`;
  }).catch(() => undefined);
  const rateSelect = $<HTMLSelectElement>("#playback-rate");
  rateSelect.value = String(player.playbackRateValue);
  rateSelect.onchange = () => {
    player.setRate(Number(rateSelect.value));
    debug("playback:rate", { rate: player.playbackRateValue });
  };
  const normalizationSelect = $<HTMLSelectElement>("#normalization-mode");
  normalizationSelect.value = String(player.normalizationTarget ?? 0);
  normalizationSelect.onchange = () => {
    const value = Number(normalizationSelect.value);
    player.setNormalization(value === 0 ? null : value);
    debug("playback:normalization", { target: player.normalizationTarget });
  };
  $<HTMLButtonElement>("#ab-set-a").onclick = () => setAbPoint("a");
  $<HTMLButtonElement>("#ab-set-b").onclick = () => setAbPoint("b");
  $<HTMLButtonElement>("#ab-jump-a").onclick = () => jumpAb("a");
  $<HTMLButtonElement>("#ab-jump-b").onclick = () => jumpAb("b");
  $<HTMLButtonElement>("#ab-swap").onclick = swapAb;
  $<HTMLButtonElement>("#ab-clear").onclick = clearAb;
  renderAbStatus();
  $<HTMLButtonElement>("#btn-dj").onclick = () => {
    eqDraft = player.eqValues;
    renderDj();
    renderDjSession();
    openModal("#dj-modal", $<HTMLButtonElement>("#btn-dj"));
  };
  $<HTMLButtonElement>("#dj-close").onclick = closeTopModal;
  $<HTMLButtonElement>("#dj-loop-in-set").onclick = () => setLoopPoint("in");
  $<HTMLButtonElement>("#dj-loop-out-set").onclick = () => setLoopPoint("out");
  $<HTMLButtonElement>("#dj-loop-toggle").onclick = toggleLoop;
  $<HTMLButtonElement>("#dj-loop-clear").onclick = clearLoop;
  for (let i = 0; i < 4; i += 1) {
    $<HTMLButtonElement>(`#dj-cue-${i}`).onclick = (event) => useCue(i, event.altKey);
  }
  $<HTMLSelectElement>("#dj-rate").onchange = (event) => {
    player.setRate(Number((event.target as HTMLSelectElement).value));
    $<HTMLSelectElement>("#playback-rate").value = String(player.playbackRateValue);
    renderDj();
  };
  $<HTMLSelectElement>("#dj-crossfade").onchange = (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === "auto") player.setAutoCrossfade();
    else player.setCrossfade(Number(value));
    renderDj();
  };
  $<HTMLButtonElement>("#btn-stats").onclick = () => {
    renderStats();
    openModal("#stats-modal", $<HTMLElement>("#btn-stats"));
  };
  $<HTMLButtonElement>("#stats-close").onclick = closeTopModal;
  $<HTMLButtonElement>("#btn-export").onclick = () => void exportBackup();
  $<HTMLButtonElement>("#btn-import").onclick = () => void importBackup();
  $<HTMLButtonElement>("#volume").value = String(player.vol);
  $<HTMLElement>("#account-label").textContent = player.cookiePath
    ? "Cuenta conectada"
    : "Sin iniciar sesión";
  player.onRecovery = (detail) => debug("stream:recover", detail);
  player.onAlternativeSearch = (track) => showToast(`Buscando otra versión de ${track.title}…`);
  player.onAlternatives = (detail) => {
    if (npViewOpen) closeNowPlaying();
    alternativePrompt = detail;
    renderAlternativePrompt();
    openModal("#replacement-modal", $<HTMLButtonElement>("#btn-play"));
  };
  player.onAlternativeEvent = (detail) => debug("stream:alternative", detail);
  player.onEqFallback = (message) => showToast(message, "error");
  player.onOutputDeviceError = (message) => showToast(message, "error");
  (navigator.mediaDevices as Partial<MediaDevices> | undefined)?.addEventListener?.("devicechange", () => void refreshOutputDevices());
  void refreshOutputDevices();
  $<HTMLButtonElement>("#replacement-close").onclick = () => {
    closeTopModal();
    alternativePrompt = null;
    showToast("No se cambió la versión", "info");
  };
  player.onChange(renderPlayer);
  player.onTrackChange((track) => {
    closeArtistPicker();
    debug("audio:track-change", { id: track.id });
    player.addPlay(track);
    applyGlobalAccent(track);
    renderAbStatus();
    void ensureSuggestions(track);
  });
  for (const name of ["play", "pause", "ended", "error"] as const) {
    player.audio.addEventListener(name, () =>
      debug(`audio:${name}`, {
        id: player.current?.id ?? null,
        error: player.audio.error?.message ?? null,
        code: player.audio.error?.code ?? null,
      }),
    );
  }
  window.addEventListener("error", (event) =>
    debug("window:error", { message: event.message, source: event.filename, line: event.lineno }),
  );
  window.addEventListener("unhandledrejection", (event) =>
    debug("window:unhandledrejection", { reason: String(event.reason) }),
  );
  bindEvents();
  document.addEventListener("contextmenu", openContextMenu, true);
  document.addEventListener("pointerdown", (event) => {
    const menu = $<HTMLElement>("#context-menu");
    if (!menu.hidden && !menu.contains(event.target as Node)) closeArtistPicker();
    if (!(event.target as HTMLElement).closest(".search-wrap")) hideSuggestions();
  }, true);
  document.addEventListener("click", (event) => {
    if (event.button !== 0) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  window.addEventListener("cover-ready", scheduleCoverRefresh);
  if ("ResizeObserver" in window) {
    const observedSizes = new WeakMap<Element, string>();
    const observer = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const size = `${entry.contentRect.width}x${entry.contentRect.height}`;
        if (observedSizes.get(entry.target) === size) continue;
        observedSizes.set(entry.target, size);
        changed = true;
      }
      if (!changed) return;
      window.clearTimeout(waveResizeTimer);
      waveResizeTimer = window.setTimeout(() => {
        if (npViewOpen && player.current) paintWave($<HTMLElement>("#np-wave"), player.current.id);
        if (npViewOpen && lyricsSynced && lyricLines.length) {
          cacheLyricOffsets();
          applyLyricTransform(true);
        }
      }, 120);
    });
    observer.observe($<HTMLElement>("#np-wave"));
    observer.observe($<HTMLElement>("#np-lyrics"));
  }
  const syncHidden = async () => {
    const minimized = await getCurrentWindow().isMinimized();
    document.body.classList.toggle("app-hidden", minimized || document.hidden);
  };
  document.addEventListener("visibilitychange", () => void syncHidden());
  void getCurrentWindow().onFocusChanged(() => void syncHidden());
  void getCurrentWindow().onResized(() => void syncHidden());
  document.addEventListener("pointerdown", (event) => {
    lastPointer = { x: event.clientX, y: event.clientY, at: Date.now() };
  }, true);
  const onCoverSettled = (event: Event) => {
    const image = event.target as HTMLImageElement;
    if (!(image instanceof HTMLImageElement) || !image.classList.contains("cover")) return;
    image.classList.remove("cover-loading");
    if (event.type === "error") image.parentElement?.classList.add("cover--fallback");
    else image.parentElement?.classList.remove("cover--fallback");
  };
  document.addEventListener("load", onCoverSettled, true);
  document.addEventListener("error", onCoverSettled, true);
  if (player.cookiePath) {
    await Promise.all([loadHome(), loadLibrary()]);
  }
  renderContent();
  renderPlayer();
  refreshLikeBadges();
  applyGlobalAccent(player.current ?? undefined);
}

async function waitForTauri() {
  const internals = () => (window as Window & { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__;
  while (!internals()?.invoke) await new Promise((resolve) => window.setTimeout(resolve, 25));
}

void (async () => {
  await waitForTauri();
  await start();
})();
