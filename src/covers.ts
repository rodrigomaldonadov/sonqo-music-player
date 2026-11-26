import { getColor, getSwatches } from "colorthief";
import type { Track } from "./types";

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const imageCache = new Map<string, HTMLImageElement>();

function candidates(url: string, pixels: number): string[] {
  if (url.includes("googleusercontent.com")) {
    return [url.replace(/=[^=]*$/, `=w${pixels}-h${pixels}`)];
  }
  const id = url.match(/\/vi\/([^/]+)\//)?.[1];
  if (!id) return [url];
  return [
    `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    `https://i.ytimg.com/vi/${id}/sddefault.jpg`,
    `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  ];
}

function isLetterboxed(url: string): boolean {
  return url.includes("sddefault") || url.includes("hqdefault");
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(url);
  if (cached?.complete && cached.naturalWidth > 0) return Promise.resolve(cached);
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      imageCache.set(url, image);
      resolve(image);
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

function probe(urls: string[]): Promise<string> {
  return new Promise((resolve) => {
    let index = 0;
    const next = () => {
      if (index >= urls.length) {
        resolve(urls[0]);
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
  if (known) return known;
  const urls = candidates(track.thumbnail, pixels);
  if (!pending.has(key)) {
    pending.set(
      key,
      probe(urls).then((url) => {
        cache.set(key, url);
        pending.delete(key);
        window.dispatchEvent(new CustomEvent("cover-ready"));
        return url;
      }),
    );
  }
  return urls[0];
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
  if (cached) return Promise.resolve(cached);
  return loadImage(url).then(async (image) => {
    if (!image) return FALLBACK;
    try {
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
      paletteCache.set(url, palette);
      return palette;
    } catch {
      return FALLBACK;
    }
  });
}
