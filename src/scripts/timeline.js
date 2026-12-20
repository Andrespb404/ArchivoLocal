// Línea de tiempo de los editores de audio y video: regla, fotogramas y forma de onda, en un solo lienzo.
import { fadeGain, formatDuration } from "./audio.js";
import { formatTime } from "./trim.js";

/** Tramos en los que se resume la forma de onda: más que barras caben en la pantalla más ancha. */
export const PEAKS = 400;
const RULER_HEIGHT = 22; // Igual que --ruler en Player.astro
const FILM_HEIGHT = 56;
const TRACK_GAP = 4;
const BAR_STEP = 4;
const BAR_WIDTH = 2;
const MARK_MIN_WIDTH = 64;
const MARK_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];

/** Segundos entre marcas de la regla, para que los textos no se encimen. */
export const rulerStep = (duration, width) => MARK_STEPS.find((step) => (step / duration) * width >= MARK_MIN_WIDTH) ?? duration;

/** Suma a `peaks` un trozo de audio que empieza en `start` segundos. Lo que cae fuera de la duración se ignora. */
export function addPeaks(peaks, data, start, sampleRate, duration) {
  const first = start * sampleRate;
  const scale = peaks.length / (duration * sampleRate);
  for (let i = 0; i < data.length; i++) {
    const index = Math.floor((first + i) * scale);
    const value = Math.abs(data[i]);
    if (value > peaks[index]) peaks[index] = value;
  }
}

/** La onda tal como quedará al convertir: volumen normalizado y fundidos, solo dentro del recorte. */
export function shapePeaks(peaks, { duration, trim, normalize, fadeIn = 0, fadeOut = 0 }) {
  const { start, end } = trim ?? { start: 0, end: duration };
  const inside = (index) => {
    const time = ((index + 0.5) / peaks.length) * duration;
    return time >= start && time <= end;
  };
  const peak = Math.max(...peaks.filter((_, index) => inside(index)));
  const gain = normalize && peak > 0 && peak < 1 ? 1 / peak : 1;
  return peaks.map((value, index) => {
    if (!inside(index)) return value;
    const time = ((index + 0.5) / peaks.length) * duration - start;
    return value * gain * fadeGain(time, end - start, fadeIn, fadeOut);
  });
}

/** La onda del audio nuevo, que empieza donde empieza el recorte del video. */
export const delayPeaks = (peaks, share) => {
  const offset = Math.round(share * peaks.length);
  return peaks.map((_, index) => peaks[index - offset] ?? 0);
};

function drawRuler(ctx, width, duration) {
  const step = rulerStep(duration, width);
  ctx.font = `500 11px ${getComputedStyle(ctx.canvas).fontFamily}`;
  ctx.textBaseline = "top";
  for (let time = 0; time < duration; time += step) {
    const x = (time / duration) * width;
    ctx.fillRect(Math.round(x), RULER_HEIGHT - 6, 1, 4);
    const label = step < 1 ? formatTime(time) : formatDuration(time);
    if (x + 8 + ctx.measureText(label).width < width) ctx.fillText(label, x + 8, 3);
  }
}

/** Repite el fotograma más cercano a cada posición, así la tira se ve llena a cualquier ancho. */
function drawFrames(ctx, width, top, frames, aspect) {
  const tile = FILM_HEIGHT * aspect;
  for (let x = 0; x < width; x += tile) {
    const center = Math.min(x + tile / 2, width - 1) / width;
    const frame = frames[Math.floor(center * frames.length)];
    if (frame) ctx.drawImage(frame, x, top, tile, FILM_HEIGHT);
  }
}

function drawWave(ctx, width, top, height, peaks) {
  const bars = Math.floor(width / BAR_STEP);
  for (let bar = 0; bar < bars; bar++) {
    const from = Math.floor((bar / bars) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((bar + 1) / bars) * peaks.length));
    const size = Math.max(2, Math.min(1, Math.max(...peaks.subarray(from, to))) * height);
    ctx.fillRect(bar * BAR_STEP + 1, top + (height - size) / 2, BAR_WIDTH, size);
  }
}

/** `frames` y `peaks` pueden estar incompletos: se dibuja lo que haya llegado. */
export function drawTimeline(canvas, { duration, frames, aspect, peaks, muted }) {
  const { clientWidth: width, clientHeight: height } = canvas;
  if (!width || !duration) return;
  canvas.width = Math.round(width * devicePixelRatio);
  canvas.height = Math.round(height * devicePixelRatio);
  const ctx = canvas.getContext("2d");
  ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.fillStyle = getComputedStyle(canvas).color;
  drawRuler(ctx, width, duration);
  let top = RULER_HEIGHT;
  if (frames) {
    drawFrames(ctx, width, top, frames, aspect);
    top += FILM_HEIGHT + TRACK_GAP;
  }
  if (!peaks || top >= height) return;
  if (muted) ctx.globalAlpha = 0.3;
  drawWave(ctx, width, top, height - top, peaks);
}
