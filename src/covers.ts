import type { Track } from "./types";

const IMAGE_CACHE_LIMIT = 80;
const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const imageCache = new Map<string, HTMLImageElement>();
let cacheGeneration = 0;
const FALLBACK_COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#17171f"/><path d="M25 45V23l20-4v22M25 27l20-4" fill="none" stroke="#f26b5e" stroke-width="4" stroke-linecap="round"/><ellipse cx="20" cy="46" rx="6" ry="4.5" fill="#f26b5e"/><ellipse cx="40" cy="42" rx="6" ry="4.5" fill="#f26b5e"/></svg>',
)}`;

function rememberLimited<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > IMAGE_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function candidates(url: string, pixels: number): string[] {
  const normalized = url.startsWith("//") ? `https:${url}` : url;
  if (!normalized) return [];
  if (normalized.includes("googleusercontent.com") || normalized.includes("ggpht.com")) {
    const base = normalized.replace(/=(?:w|h|s)\d+[^/]*$/, "");
    return [
      `${base}=w${pixels}-h${pixels}-l90-rj`,
      `${base}=w${pixels}-h${pixels}`,
      `${base}=w512-h512-l90-rj`,
      normalized,
    ];
  }
  const id = normalized.match(/\/vi\/([^/]+)\//)?.[1];
  if (!id) return [normalized];
  return [
    `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${id}/sddefault.jpg`,
    `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  ];
}

export function getArtworkCandidates(url: string, size: number): string[] {
  const pixels = Math.min(640, Math.max(64, Math.round(size * (window.devicePixelRatio || 1))));
  return candidates(url, pixels);
}

export function getArtworkUrl(url: string, size: number): string {
  return getArtworkCandidates(url, size)[0] ?? "";
}

function isLetterboxed(url: string): boolean {
  return url.includes("sddefault") || url.includes("hqdefault");
}

const LOAD_CONCURRENCY = 4;
const loadQueue: Array<() => void> = [];
const inflightImages = new Map<string, Promise<HTMLImageElement | null>>();
let activeLoads = 0;

function drainLoadQueue(): void {
  while (activeLoads < LOAD_CONCURRENCY && loadQueue.length) {
    activeLoads += 1;
    loadQueue.shift()?.();
  }
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(url);
  if (cached?.complete && cached.naturalWidth > 0) {
    rememberLimited(imageCache, url, cached);
    return Promise.resolve(cached);
  }
  const running = inflightImages.get(url);
  if (running) return running;
  const generation = cacheGeneration;
  const task: Promise<HTMLImageElement | null> = new Promise((resolve) => {
    loadQueue.push(() => {
      const image = new Image();
      let settled = false;
      const finish = (result: HTMLImageElement | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        image.onload = null;
        image.onerror = null;
        if (inflightImages.get(url) === task) inflightImages.delete(url);
        activeLoads -= 1;
        drainLoadQueue();
        resolve(result);
      };
      const timer = window.setTimeout(() => finish(null), 6000);
      if (generation !== cacheGeneration) {
        finish(null);
        return;
      }
      image.crossOrigin = "anonymous";
      image.referrerPolicy = "no-referrer";
      image.onload = () => {
        if (generation === cacheGeneration) rememberLimited(imageCache, url, image);
        finish(image);
      };
      image.onerror = () => finish(null);
      image.src = url;
    });
    drainLoadQueue();
  });
  inflightImages.set(url, task);
  return task;
}

function probe(urls: string[]): Promise<string> {
  return new Promise((resolve) => {
    let index = 0;
    const next = () => {
      if (index >= urls.length) {
        resolve("");
        return;
      }
      void loadImage(urls[index]).then((image) => {
        if (!image || (image.naturalWidth === 120 && image.naturalHeight === 90)) {
          index += 1;
          next();
        } else {
          resolve(urls[index]);
        }
      });
    };
    next();
  });
}

/** Única fuente de URLs de portada. Devuelve la mejor ya conocida y prueba el resto en segundo plano. */
export function getCoverUrl(track: Track, size: number): string {
  const pixels = Math.round(size * (window.devicePixelRatio || 1));
  const key = `${track.id}:${pixels}`;
  const known = cache.get(key);
  if (known) {
    rememberLimited(cache, key, known);
    return known;
  }
  const urls = candidates(track.thumbnail, pixels);
  if (!urls.length) return FALLBACK_COVER;
  if (!pending.has(key) && pending.size < IMAGE_CACHE_LIMIT) {
    const generation = cacheGeneration;
    const task = probe(urls).then((url) => {
      if (generation === cacheGeneration) {
        rememberLimited(cache, key, url || FALLBACK_COVER);
        window.dispatchEvent(new CustomEvent("cover-ready"));
      }
      return url || FALLBACK_COVER;
    }).finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
    pending.set(key, task);
  }
  return urls[0] ?? FALLBACK_COVER;
}

export function isCoverLetterboxed(url: string): boolean {
  return isLetterboxed(url);
}

export interface CoverPalette {
  c1: string;
  c2: string;
  c3: string;
  accent: string;
  bright: string;
  text: string;
  mono: boolean;
}

const paletteCache = new Map<string, CoverPalette>();
const palettePending = new Map<string, Promise<CoverPalette>>();
// Coral original (#ff5a5a y su bright #ff9696) en OKLCH:
// el aspecto por defecto no cambia respecto a la etapa anterior.
const FALLBACK: CoverPalette = {
  c1: "oklch(0.688 0.201 24)",
  c2: "oklch(0.688 0.201 24)",
  c3: "oklch(0.688 0.201 24)",
  accent: "oklch(0.688 0.201 24)",
  bright: "oklch(0.783 0.127 20)",
  text: "#ffffff",
  mono: false,
};

function oklch(l: number, c: number, h: number): string {
  const clampedL = Math.min(0.68, Math.max(0.5, l));
  const clampedC = Math.max(0.12, c);
  const hue = ((h % 360) + 360) % 360;
  return `oklch(${clampedL.toFixed(3)} ${clampedC.toFixed(3)} ${hue.toFixed(0)})`;
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/** Paleta perceptual de una portada, reutilizando la imagen ya cargada. */
export function getPalette(url: string): Promise<CoverPalette> {
  const cached = paletteCache.get(url);
  if (cached) {
    rememberLimited(paletteCache, url, cached);
    return Promise.resolve(cached);
  }
  const running = palettePending.get(url);
  if (running) return running;
  const generation = cacheGeneration;
  const task: Promise<CoverPalette> = loadImage(url).then(async (image) => {
    if (!image) return FALLBACK;
    try {
      const { getColor, getSwatches } = await import("colorthief");
      const swatches = await getSwatches(image, { colorCount: 6, colorSpace: "oklch" });
      const roles = ["Vibrant", "LightVibrant", "DarkVibrant", "Muted", "LightMuted", "DarkMuted"] as const;
      const primary = swatches.Vibrant?.color ?? (await getColor(image));
      if (!primary) return FALLBACK;
      const raw = primary.oklch();
      const mono = raw.c < 0.02;
      const baseHue = mono ? 25 : raw.h;
      const p = { ...raw, h: baseHue };
      const candidatesRoles = roles
        .map((role) => swatches[role]?.color)
        .filter((color): color is NonNullable<typeof color> => Boolean(color));
      const distinct = candidatesRoles
        .map((color) => ({ color, o: color.oklch() }))
        .sort((a, b) => hueDistance(b.o.h, p.h) - hueDistance(a.o.h, p.h));
      const second = distinct[0]?.color ?? primary;
      const third = distinct[1]?.color ?? second;
      const s = second.oklch();
      const t = third.oklch();
      const hue2 = hueDistance(s.h, p.h) < 20 ? p.h + 30 : s.h;
      const hue3 = hueDistance(t.h, p.h) < 20 ? p.h - 30 : t.h;
      const palette: CoverPalette = {
        c1: oklch(p.l, p.c, p.h),
        c2: oklch(s.l, s.c, hue2),
        c3: oklch(t.l, t.c, hue3),
        accent: oklch(p.l, p.c, p.h),
        bright: oklch(Math.min(0.86, p.l + 0.16), Math.max(0.08, p.c * 0.6), p.h),
        text: Math.min(0.68, Math.max(0.5, p.l)) >= 0.59 ? "#08080c" : "#ffffff",
        mono,
      };
      if (generation === cacheGeneration) rememberLimited(paletteCache, url, palette);
      return palette;
    } catch {
      return FALLBACK;
    }
  }).finally(() => {
    if (palettePending.get(url) === task) palettePending.delete(url);
  });
  palettePending.set(url, task);
  return task;
}

export function clearCoverCaches(): void {
  cacheGeneration += 1;
  cache.clear();
  pending.clear();
  inflightImages.clear();
  palettePending.clear();
  imageCache.clear();
  paletteCache.clear();
}

export function getCoverCacheStats(): { images: number; urls: number; palettes: number; pending: number } {
  return {
    images: imageCache.size,
    urls: cache.size,
    palettes: paletteCache.size,
    pending: pending.size,
  };
}
