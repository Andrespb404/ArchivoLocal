import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "../api/count.js";
import { summarize } from "../scripts/uso.mjs";
import { stepsKey } from "../src/data/steps.js";
import { countError, countStep } from "../src/scripts/counter.js";
import { messageKey, t } from "../src/scripts/messages.js";
import { usedFeatures } from "../src/scripts/task.js";

process.env.KV_REST_API_URL = "https://redis.test";
const post = (body) => POST(new Request("https://sitio.test/api/count", { method: "POST", headers: { host: "sitio.test", origin: "https://sitio.test" }, body: JSON.stringify(body) }));

test("solo acepta páginas, pasos y detalles conocidos, aparte del total público", async () => {
  const commands = [];
  globalThis.fetch = async (url, { body }) => (commands.push(JSON.parse(body)), Response.json({ result: 1 }));
  const good = [{ page: "/", step: "add" }, { page: "/en/mp3-to-wav.html", step: "use", detail: "trim" }, { page: "/pdf.html", step: "fail", detail: "pdfDamaged" }, { page: "/pdf.html", step: "fail", detail: "other" }];
  for (const body of good) assert.equal((await post(body)).status, 204);
  const key = stepsKey("development", new Date());
  assert.deepEqual(commands, ["/ add", "/en/mp3-to-wav.html use trim", "/pdf.html fail pdfDamaged", "/pdf.html fail other"].map((field) => ["HINCRBY", key, field, 1]));
  commands.length = 0;
  const bad = [{ page: "/no-existe.html", step: "add" }, { step: "add" }, { page: "/", step: "otro" }, { page: "/", step: "toString" }, { page: "/", step: null }, { page: "/", step: "add", detail: "x" }, { page: "/", step: "use" }, { page: "/", step: "fail", detail: "secreto.pdf" }];
  for (const body of bad) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal(commands.length, 0);
});

test("el día cambia a medianoche del Pacífico", () => {
  assert.equal(stepsKey("production", new Date("2026-12-22T07:59:00Z")), "steps:production:2026-12-21");
  assert.equal(stepsKey("production", new Date("2026-12-22T08:01:00Z")), "steps:production:2026-12-22");
});

test("cada paso se envía una vez, y de un error solo su nombre", () => {
  const sent = [];
  globalThis.fetch = async (url, { body }) => (sent.push(JSON.parse(body)), new Response());
  globalThis.location = { pathname: "/pdf.html" };
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  navigator.onLine = false;
  countStep("add");
  assert.equal(sent.length, 0);
  navigator.onLine = true;
  countStep("add");
  countStep("add");
  countError("fail", t.pdfDamaged);
  countError("fail", "No se pudo leer secreto.pdf");
  assert.deepEqual(sent, [{ page: "/pdf.html", step: "add" }, { page: "/pdf.html", step: "fail", detail: "pdfDamaged" }, { page: "/pdf.html", step: "fail", detail: "other" }]);
  assert.equal(messageKey(undefined), "other");
});

test("solo cuenta las funciones que cambian el resultado", () => {
  const plain = { join: false, speed: 1, semitones: 0, normalize: false, fadeIn: 0, fadeOut: 0 };
  assert.deepEqual(usedFeatures([{}], plain), []);
  assert.deepEqual(usedFeatures([{}, { trim: {} }], { ...plain, speed: 1.5, fadeOut: 2 }), ["trim", "speed", "fade"]);
  assert.deepEqual(usedFeatures([{}], { normalize: true, fadeIn: 1, fadeOut: 0, mute: true, rotate: 90, soundtrack: null }), ["mute", "rotate"]);
});

test("el resumen suma los días y deja la portada fuera del total", () => {
  const { table, details } = summarize([{ "/ add": "5", "/pdf.html add": "4", "/pdf.html download": "1", "/pdf.html use merge": "2" }, { "/pdf.html add": "6", "/audio.html use merge": "1" }]);
  assert.equal(table["TOTAL (sin portada)"]["Agregó archivo"], 10);
  assert.equal(table["/pdf.html"]["Descargó de cada 100"], 10);
  assert.deepEqual(details, { use: { merge: 3 } });
});
