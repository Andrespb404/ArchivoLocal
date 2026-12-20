import assert from "node:assert/strict";
import { test } from "node:test";
import { addPeaks, rulerStep, shapePeaks, delayPeaks } from "../src/scripts/timeline.js";

test("la regla separa las marcas según el ancho", () => {
  assert.equal(rulerStep(60, 640), 10);
  assert.equal(rulerStep(4, 640), 0.5);
  assert.equal(rulerStep(3600, 300), 900);
  assert.equal(rulerStep(100000, 300), 100000); // Más largo que la escala: solo la marca inicial
});

test("la forma de onda guarda el máximo de cada tramo e ignora lo que cae fuera", () => {
  const peaks = new Float32Array(4);
  addPeaks(peaks, Float32Array.of(0.25, -0.5), 0, 1, 8);
  addPeaks(peaks, Float32Array.of(0.125, 0.75, 1, 1), 6, 1, 8);
  addPeaks(peaks, Float32Array.of(1), -1, 1, 8);
  assert.deepEqual([...peaks], [0.5, 0, 0, 0.75]);
});

test("normalizar y los fundidos cambian la onda solo dentro del recorte", () => {
  const peaks = Float32Array.of(0.5, 0.25, 0.125, 0.25, 1);
  const base = { duration: 5, trim: { start: 1, end: 4 } };
  assert.deepEqual([...shapePeaks(peaks, base)], [...peaks]);
  assert.deepEqual([...shapePeaks(peaks, { ...base, normalize: true })], [0.5, 1, 0.5, 1, 1]);
  const faded = shapePeaks(peaks, { ...base, fadeIn: 1 });
  assert.ok(faded[1] < peaks[1]);
  assert.equal(faded[0], peaks[0]);
  assert.deepEqual([...shapePeaks(new Float32Array(2), { duration: 2, normalize: true })], [0, 0]);
});

test("la onda del audio nuevo empieza con el recorte", () => {
  assert.deepEqual([...delayPeaks(Float32Array.of(1, 2, 3, 4), 0.5)], [0, 0, 1, 2]);
});
