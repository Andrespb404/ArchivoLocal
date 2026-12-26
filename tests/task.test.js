import assert from "node:assert/strict";
import { test } from "node:test";
import { conversions } from "../src/data/conversions.js";
import { messagesFor, t } from "../src/scripts/messages.js";
import { actionLabel, staysSame } from "../src/scripts/task.js";

const video = { container: "mp4", quality: "same", height: 0, rotate: 0, mute: false };
const audio = { speed: 1, semitones: 0 };
const file = (extra) => ({ meta: { width: 1760, height: 990 }, trim: null, ...extra });

test("el botón nombra la tarea de la página solo si los ajustes la hacen", () => {
  const label = (task, settings, items = [file()]) => actionLabel(task, "video", items, { ...video, ...settings }, "MP4");
  assert.equal(label("compress", { quality: "medium" }), "Comprimir video");
  assert.equal(label("compress", { height: 720 }), "Comprimir video");
  assert.equal(label("compress", { height: 1080 }), "Convertir a MP4"); // Nunca agranda: se copiaría
  const vertical = [file({ meta: { width: 1080, height: 1920 } })];
  assert.equal(label("compress", { height: 1080 }, vertical), "Convertir a MP4"); // Ya es 1080p, aunque mida 1920 de alto
  assert.equal(label("compress", { height: 720 }, vertical), "Comprimir video");
  assert.equal(label("compress", {}), "Convertir a MP4");
  const measured = (bytes) => actionLabel("compress", "video", [file({ file: { size: 1000 } })], { ...video, quality: "low" }, "MP4", () => bytes);
  assert.equal(measured(600), "Comprimir video");
  assert.equal(measured(990), "Convertir a MP4"); // Ya estaba liviano
  assert.equal(measured(undefined), "Comprimir video"); // Aún sin medir
  assert.equal(label("mute", { mute: true }), "Quitar el sonido");
  assert.equal(label("mute", {}), "Convertir a MP4");
  assert.equal(label("rotate", { rotate: 90 }), "Girar video");
  assert.equal(label("rotate", {}), "Convertir a MP4");
  assert.equal(label(undefined, { quality: "low" }), "Convertir a MP4");
  const cut = file({ trim: { start: 1, end: 2 } });
  assert.equal(label("trim", {}), "Convertir a MP4");
  assert.equal(label("trim", {}, [cut]), "Recortar video");
  assert.equal(label("trim", {}, [cut, cut]), "Recortar 2 archivos");
  assert.equal(label("trim", {}, [cut, file()]), "Convertir 2 archivos a MP4"); // Uno saldría entero
});

test("cambiar tono y velocidad dice cuál de los dos cambia", () => {
  const label = (settings) => actionLabel("pitch", "audio", [file()], { ...audio, ...settings }, "MP3");
  assert.equal(label({}), "Convertir a MP3");
  assert.equal(label({ speed: 1.25 }), "Cambiar velocidad");
  assert.equal(label({ semitones: -2 }), "Cambiar tono");
  assert.equal(label({ speed: 0.8, semitones: 1 }), "Cambiar tono y velocidad");
});

test("cada tarea de las páginas tiene sus textos en los dos idiomas", () => {
  for (const lang of ["es", "en"]) {
    const m = messagesFor(lang);
    for (const { id, tool, task } of conversions) {
      if (!task || task === "bpm") continue; // El panel de BPM muestra la medida
      if (tool === "pdf") assert.ok(m.pdfActions[task] && m.pdfDrop[task], id);
      else if (tool === "image") assert.ok(m.imageAction[task], id);
      else assert.ok(m.taskLead[task] && m.taskIdle[task], id);
    }
  }
  assert.ok(t.taskAction);
});

test("avisa cuando el video saldría igual", () => {
  const item = { file: { name: "Viaje.MP4" }, meta: { width: 1280, height: 720 } };
  assert.equal(staysSame(item, video), true);
  assert.equal(staysSame(item, { ...video, height: 1080 }), true);
  for (const change of [{ container: "webm" }, { quality: "high" }, { height: 480 }, { rotate: 90 }, { mute: true }, { normalize: true }, { fadeIn: 1 }, { soundtrack: {} }]) assert.equal(staysSame(item, { ...video, ...change }), false);
  assert.equal(staysSame({ ...item, trim: { start: 1, end: 2 } }, video), false);
  assert.equal(staysSame({ ...item, file: { name: "a.mov" } }, video), false);
});
