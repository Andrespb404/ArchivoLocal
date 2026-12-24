import assert from "node:assert/strict";
import { test } from "node:test";
import { GET, POST } from "../api/count.js";
import { createItem, runQueue, STATUS } from "../src/scripts/queue.js";

process.env.KV_REST_API_URL = "https://redis.test";

const commands = [];
const answer = (result) => {
  commands.length = 0;
  globalThis.fetch = async (url, { body }) => (commands.push(JSON.parse(body)), Response.json({ result }));
};
const get = (query = "") => GET(new Request(`https://sitio.test/api/count${query}`));
const post = (body, origin = "https://sitio.test") =>
  POST(new Request("https://sitio.test/api/count", { method: "POST", headers: { host: "sitio.test", origin }, body: typeof body === "string" ? body : JSON.stringify(body) }));

test("suma solo peticiones válidas del propio sitio, con tope", async () => {
  answer(1);
  assert.equal((await post({ tool: "pdf", count: 3 })).status, 204);
  assert.equal((await post({ tool: "audio", count: 5000 })).status, 204);
  assert.deepEqual(commands, [["HINCRBY", "conversions:development", "pdf", 3], ["HINCRBY", "conversions:development", "audio", 100]]);
  answer(1);
  assert.equal((await post({ tool: "pdf", count: 1 }, "https://otro.test")).status, 403);
  assert.equal((await post({ tool: "pdf", count: 1 }, "null")).status, 403);
  for (const body of ["no es JSON", "null", { tool: "otra", count: 1 }, { tool: "pdf", count: -1 }, { tool: "pdf", count: 1.5 }, { tool: "pdf", count: "1" }]) assert.equal((await post(body)).status, 400);
  assert.equal(commands.length, 0);
});

test("el total solo se muestra desde 1.000", async () => {
  answer(["600", "399"]);
  assert.deepEqual(await (await get()).json(), { total: null });
  answer(["600", "400"]);
  assert.deepEqual(await (await get()).json(), { total: 1000 });
  answer([]);
  assert.equal((await get("?x=1")).status, 400);
  assert.equal(commands.length, 0);
});

test("si la base de datos falla, responde 503", async () => {
  globalThis.fetch = async () => new Response(null, { status: 500 });
  console.error = () => {};
  assert.equal((await get()).status, 503);
  assert.equal((await post({ tool: "pdf", count: 1 })).status, 503);
});

test("la cola devuelve cuántos terminaron bien", async () => {
  const items = [1, 2, 3].map((id) => Object.assign(createItem(id, { name: "a" }), { status: STATUS.PENDING }));
  assert.equal(await runQueue(items, async ({ id }) => { if (id === 2) throw new Error("x"); return {}; }), 2);
});
