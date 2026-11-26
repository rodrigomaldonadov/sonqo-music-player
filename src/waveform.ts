/**
 * Firma visual determinista por canción, NO la onda real del audio.
 * El audio viene de googlevideo sin CORS, así que nunca se analiza:
 * FNV-1a del id + mulberry32 + value noise 1D de 3 octavas + envolvente.
 * La misma firma de 256 amplitudes se remuestrea a cualquier número de
 * barras, por lo que la silueta es idéntica a distintos anchos.
 */

const SIGNATURES = new Map<string, Float32Array>();
const LENGTH = 256;

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function lattice(index: number, seed: number): number {
  let hash = (seed ^ Math.imul(index | 0, 0x9e3779b1)) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  return (hash >>> 0) / 4294967295;
}

function valueNoise(x: number, seed: number): number {
  const whole = Math.floor(x);
  const fraction = x - whole;
  const smooth = fraction * fraction * (3 - 2 * fraction);
  return lattice(whole, seed) * (1 - smooth) + lattice(whole + 1, seed) * smooth;
}

/** Los 256 valores quedan en caché: se calculan una sola vez por canción. */
export function waveformFor(id: string): Float32Array {
  const cached = SIGNATURES.get(id);
  if (cached) return cached;
  const seed = fnv1a(id);
  const random = mulberry32(seed);
  const phase = random() * 1000;
  const values = new Float32Array(LENGTH);
  for (let i = 0; i < LENGTH; i += 1) {
    const x = i / LENGTH;
    let noise = 0;
    let amplitude = 1;
    let frequency = 3;
    let total = 0;
    for (let octave = 0; octave < 3; octave += 1) {
      noise += valueNoise(x * frequency + phase, seed + octave * 1013) * amplitude;
      total += amplitude;
      amplitude *= 0.5;
      frequency *= 2.07;
    }
    const edge = Math.min(1, x / 0.06, (1 - x) / 0.06);
    const envelope = (0.35 + 0.65 * edge) * (0.62 + 0.38 * Math.sin(x * Math.PI * 2.2 + phase * 0.01));
    values[i] = Math.min(1, Math.max(0.06, (0.16 + (noise / total) * 0.84) * envelope));
  }
  SIGNATURES.set(id, values);
  return values;
}

/** Remuestreo por bloques: la silueta no cambia al cambiar el ancho. */
function resample(signature: Float32Array, count: number): Float32Array {
  const output = new Float32Array(count);
  for (let bar = 0; bar < count; bar += 1) {
    const from = (bar * LENGTH) / count;
    const to = ((bar + 1) * LENGTH) / count;
    const first = Math.floor(from);
    const last = Math.ceil(to);
    let sum = 0;
    for (let index = first; index < last; index += 1) {
      sum += signature[Math.min(index, LENGTH - 1)];
    }
    output[bar] = sum / Math.max(1, last - first);
  }
  return output;
}

/**
 * Dibuja la silueta una vez por canción (o al redimensionar) y devuelve una
 * URL de máscara para las dos capas con clip-path por --p.
 */
export function drawWave(
  canvas: HTMLCanvasElement,
  id: string,
  width: number,
  height: number,
  dpr = 1,
  maxBars = 120,
): string | null {
  const pixelWidth = Math.max(1, Math.round(width * dpr));
  const pixelHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.clearRect(0, 0, pixelWidth, pixelHeight);
  const bars = Math.max(16, Math.min(maxBars, Math.round(width / 5.2)));
  const values = resample(waveformFor(id), bars);
  const step = pixelWidth / bars;
  const gap = Math.max(dpr, step * 0.34);
  const barWidth = Math.max(1, Math.round(step - gap));
  context.fillStyle = "#ffffff";
  for (let bar = 0; bar < bars; bar += 1) {
    const barHeight = Math.max(2 * dpr, values[bar] * pixelHeight);
    context.fillRect(
      Math.round(bar * step),
      Math.round((pixelHeight - barHeight) / 2),
      barWidth,
      Math.round(barHeight),
    );
  }
  return canvas.toDataURL();
}
