import assert from "node:assert/strict";
import { test } from "node:test";
import { MB, exceeds, fitVideo, tighten } from "../src/scripts/fit.js";
import { doesTask, staysSame, usedFeatures } from "../src/scripts/task.js";

const video = { max: 18, seconds: 120, width: 1920, height: 1080, fps: 30, source: 12_000_000, sound: 128_000, sounds: [128_000, 96_000] };

test("el video cabe en el tamaño pedido y baja la resolución solo si hace falta", () => {
  const sides = [30, 100, 300, 600].map((seconds) => {
    const plan = fitVideo({ ...video, seconds });
    assert.ok(plan.bytes <= 18 * MB, `${seconds} s: ${plan.bytes}`);
    assert.ok(Number.isInteger(plan.bitrate) && plan.bitrate > 0);
    return plan.side;
  });
  assert.deepEqual(sides, [1080, 720, 360, 240]);
  assert.equal(fitVideo({ ...video, seconds: 30, limit: 480 }).side, 480);
  assert.equal(fitVideo({ ...video, seconds: 30, width: 1080, height: 1920 }).side, 1080); // Vertical
  // Nunca gasta más de lo que ya traía el original.
  assert.equal(fitVideo({ ...video, seconds: 60, max: 500, source: 3_000_000.5 }).bitrate, 3_000_000);
});

test("una grabación de pantalla, que ya usa pocos bits, conserva su resolución", () => {
  assert.equal(fitVideo({ ...video, seconds: 600, max: 18, source: 400_000, sound: 0 }).side, 720);
  assert.equal(fitVideo({ ...video, seconds: 600, max: 40, source: 400_000, sound: 0 }).side, 1080);
  // Un trozo quieto recibe más bits de los que traía, si caben: con tan pocos se vería mal.
  assert.ok(fitVideo({ ...video, seconds: 10, source: 5_000, sound: 0 }).bitrate > 2_000_000);
});

test("el sonido no se queda con el espacio de la imagen", () => {
  assert.equal(fitVideo({ ...video, seconds: 60 }).resound, 0); // Se copia
  assert.equal(fitVideo({ ...video, seconds: 60, copiesSound: false }).resound, 128_000);
  assert.equal(fitVideo({ ...video, seconds: 300, sound: 320_000 }).resound, 96_000);
  assert.equal(fitVideo({ ...video, sound: 0 }).audio, 0);
  // Recodificar uno que ya es liviano solo lo haría pesar más.
  const talk = fitVideo({ ...video, seconds: 690, width: 1280, height: 720, source: 900_000, sound: 64_000 });
  assert.deepEqual([talk.side, talk.audio, talk.resound], [240, 64_000, 0]);
  // Uno que solo se puede copiar no se recodifica, aunque pase de su parte.
  assert.equal(fitVideo({ ...video, sound: 640_000.4, sounds: [] }).resound, 0);
  assert.ok(fitVideo({ ...video, seconds: 7200, sound: 192_000, sounds: [] }).longest > 100);
});

test("si no cabe, dice cuántos segundos sí", () => {
  const { side, longest } = fitVideo({ ...video, seconds: 7200 });
  assert.equal(side, undefined);
  assert.ok(fitVideo({ ...video, seconds: longest }).side);
  assert.ok(longest > 300 && longest < 1200, String(longest));
  // También a 240 fps, donde el sonido copiado no deja lugar a la imagen.
  const slow = { ...video, max: 5, width: 640, height: 360, fps: 240 };
  assert.ok(fitVideo({ ...slow, seconds: fitVideo({ ...slow, seconds: 600 }).longest }).side);
});

test("cada nuevo intento baja la tasa lo que se pasó el anterior, y el segundo también la resolución", () => {
  const plan = { bitrate: 1_000_000, audio: 0, side: 720 };
  const next = tighten(plan, { max: 10, seconds: 80, bytes: 12 * MB });
  assert.ok(next.bitrate < 850_000 && next.bitrate > 700_000, String(next.bitrate));
  assert.deepEqual([next.side, next.retries], [720, 1]);
  assert.deepEqual(tighten(next, { max: 10, seconds: 80, bytes: 10.1 * MB }).side, 480);
  assert.equal(tighten({ ...next, side: 240 }, { max: 10, seconds: 80, bytes: 11 * MB }).side, 240);
  assert.equal(tighten(plan, { max: 10, seconds: 80, bytes: 10 * MB }).bitrate, 950_000);
  assert.equal(tighten({ bitrate: 1000, audio: 5_000_000, side: 240 }, { max: 1, seconds: 80, bytes: 60 * MB }).bitrate, 1);
});

test("el tamaño máximo cuenta como comprimir solo si el archivo lo supera", () => {
  const item = (size) => ({ file: { name: "a.mp4", size: size * MB }, meta: { width: 1280, height: 720 } });
  const settings = { container: "mp4", quality: "same", height: 0, rotate: 0, max: 18 };
  assert.equal(exceeds({ size: 18 * MB }, 18), false);
  assert.equal(exceeds({ size: 500 * MB }, 0), false);
  assert.equal(doesTask("compress", [item(40)], settings), true);
  assert.equal(doesTask("compress", [item(18.5)], settings, () => 18 * MB), true); // Baja poco, pero ya entra
  assert.equal(doesTask("compress", [item(10)], settings), false);
  assert.equal(staysSame(item(10), settings), true);
  assert.equal(staysSame(item(40), settings), false);
  assert.deepEqual(usedFeatures([item(40)], settings), ["size"]);
});
