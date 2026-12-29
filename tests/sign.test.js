import assert from "node:assert/strict";
import { test } from "node:test";
import encodeQR from "qr";
import decodeQR from "qr/decode.js";
import { POST } from "../api/sign.js";
import { createLink, readHash, seal, toHash, unseal } from "../src/scripts/sign-link.js";
import { createPad } from "../src/scripts/sign-pad.js";
import { ui } from "../src/i18n/ui.js";

process.env.KV_REST_API_URL = "https://redis.test";

/** Un Redis de mentira, con lo que usa api/sign.js: SET con XX o NX, GETEX y GETDEL. */
const saved = new Map();
let now = 0;
globalThis.fetch = async (url, { body }) => {
  const [name, key, ...options] = JSON.parse(body);
  const old = saved.get(key)?.until > now ? saved.get(key).value : null;
  const until = now + options.at(-1);
  if (name === "GETDEL") saved.delete(key);
  else if (name === "GETEX") old !== null && saved.set(key, { value: old, until });
  else {
    assert.deepEqual([name, options.at(-2)], ["SET", "EX"]);
    if (options[1] === (old === null ? "XX" : "NX")) return Response.json({ result: null });
    saved.set(key, { value: options[0], until });
    return Response.json({ result: "OK" });
  }
  return Response.json({ result: old });
};
const post = (body, origin = "https://sitio.test") =>
  POST(new Request("https://sitio.test/api/sign", { method: "POST", headers: { host: "sitio.test", origin }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const ask = async (id, done) => (await (await post({ id, done })).json()).data;

const drawing = { width: 1372, height: 823, line: 9.6, strokes: [[10, 20, 30, 40], [5, 5]] };

test("la firma pasa del teléfono a la computadora y se borra cuando ella deja de esperar", async () => {
  const { id, key } = readHash(toHash(createLink()));
  assert.equal(await ask(id), null);
  assert.equal((await post({ id, data: await seal(drawing, key) })).status, 204);
  const data = await ask(id);
  assert.deepEqual(await unseal(data, key), drawing);
  assert.equal(await ask(id), data, "si la respuesta se perdió, la siguiente la trae");
  assert.equal(await ask(id, true), data);
  assert.equal(saved.size, 0, "no debe quedar guardada");
  assert.equal(await ask(id, true), null);
});

test("si la computadora dejó de esperar, el teléfono lo sabe", async () => {
  const { id } = createLink();
  assert.equal((await post({ id, data: "abc" })).status, 410);
  await ask(id);
  now += 16;
  assert.equal((await post({ id, data: "abc" })).status, 410);
  await ask(id);
  await ask(id, true);
  assert.equal((await post({ id, data: "abc" })).status, 410);
});

test("una firma que nadie recoge se borra al minuto", async () => {
  const { id } = createLink();
  await ask(id);
  assert.equal((await post({ id, data: "abc" })).status, 204);
  now += 61;
  assert.equal(await ask(id), null);
});

test("solo acepta peticiones válidas del propio sitio", async () => {
  const { id } = createLink();
  await ask(id);
  assert.equal((await post({ id, data: "abc" }, "https://otro.test")).status, 403);
  assert.equal((await post({ id, data: "a".repeat(200_001) })).status, 413);
  for (const body of ["no es JSON", "null", {}, { id: "corto" }, { id: [id] }, { id: `${id}x` }, { id, data: "" }, { id, data: 5 }, { id, data: "a b" }]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await ask(id), null);
});

test("si la base de datos falla, responde 503", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 500 });
  console.error = () => {};
  assert.equal((await post({ id: createLink().id })).status, 503);
  globalThis.fetch = real;
});

test("con otra clave o un cambio en el camino, la firma no se abre", async () => {
  const { key } = createLink();
  const data = await seal(drawing, key);
  await assert.rejects(unseal(data, createLink().key));
  await assert.rejects(unseal((data[0] === "A" ? "B" : "A") + data.slice(1), key));
});

test("cada dedo dibuja su propio trazo", () => {
  const on = {};
  const ink = { beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} };
  const canvas = { clientWidth: 100, clientHeight: 100, getContext: () => ink, setPointerCapture() {}, addEventListener: (type, run) => (on[type] = run) };
  const { drawing, clear } = createPad(canvas, () => {});
  const at = (type, pointerId, offsetX, offsetY) => on[type]({ button: 0, pointerId, offsetX, offsetY });
  at("pointerdown", 1, 0, 0);
  at("pointerdown", 2, 50, 50);
  at("pointermove", 1, 1, 0);
  at("pointermove", 2, 50, 51);
  at("lostpointercapture", 1);
  at("pointermove", 1, 9, 9);
  assert.deepEqual(drawing().strokes, [[0, 0, 4, 0], [200, 200, 200, 204]]);
  clear();
  at("pointermove", 2, 60, 60);
  assert.deepEqual(drawing().strokes, []);
});

test("el enlace solo vale si viene completo", () => {
  const hash = toHash(createLink());
  assert.ok(readHash(hash));
  for (const wrong of ["", "#", hash.slice(0, -1), `${hash}a`, hash.replace("#", "#!")]) assert.equal(readHash(wrong), null, wrong);
});

test("un lector abre el código QR con el enlace exacto", () => {
  for (const lang of ["es", "en"]) {
    const url = `https://archivolocal.com${ui[lang].pdfOptions.phonePath}${toHash(createLink())}`;
    const rows = encodeQR(url, "raw", { ecc: "medium", border: 4 });
    const [scale, size] = [5, rows.length * 5];
    const data = new Uint8Array(size * size * 4).fill(255);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (rows[Math.floor(y / scale)][Math.floor(x / scale)]) data.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
    assert.equal(decodeQR({ width: size, height: size, data }), url);
  }
});
