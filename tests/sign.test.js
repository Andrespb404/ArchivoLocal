import assert from "node:assert/strict";
import { test } from "node:test";
import encodeQR from "qr";
import decodeQR from "qr/decode.js";
import { POST } from "../api/sign.js";
import { createLink, readHash, seal, toHash, unseal } from "../src/scripts/sign-link.js";
import { ui } from "../src/i18n/ui.js";

process.env.KV_REST_API_URL = "https://redis.test";

/** Un Redis de mentira, con lo que usa api/sign.js: SET con XX, EX y GET. */
const saved = new Map();
let now = 0;
globalThis.fetch = async (url, { body }) => {
  const [name, key, value, ...options] = JSON.parse(body);
  assert.equal(name, "SET");
  const old = saved.get(key)?.until > now ? saved.get(key).value : null;
  if (options.includes("XX") && old === null) return Response.json({ result: null });
  saved.set(key, { value, until: now + options[options.indexOf("EX") + 1] });
  return Response.json({ result: options.includes("GET") ? old : "OK" });
};
const post = (body, origin = "https://sitio.test") =>
  POST(new Request("https://sitio.test/api/sign", { method: "POST", headers: { host: "sitio.test", origin }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const ask = async (id) => (await (await post({ id })).json()).data;

const drawing = { width: 1372, height: 823, line: 9.6, strokes: [[10, 20, 30, 40], [5, 5]] };

test("la firma pasa del teléfono a la computadora una sola vez", async () => {
  const { id, key } = readHash(toHash(createLink()));
  assert.equal(await ask(id), null);
  assert.equal((await post({ id, data: await seal(drawing, key) })).status, 204);
  assert.deepEqual(await unseal(await ask(id), key), drawing);
  assert.equal(await ask(id), null);
  assert.ok([...saved.values()].every(({ value }) => value === ""), "no debe quedar guardada");
});

test("si la computadora dejó de esperar, el teléfono lo sabe", async () => {
  const { id } = createLink();
  assert.equal((await post({ id, data: "abc" })).status, 410);
  await ask(id);
  now += 16;
  assert.equal((await post({ id, data: "abc" })).status, 410);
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
