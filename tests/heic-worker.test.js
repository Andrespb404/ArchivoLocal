import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { components } from "../src/data/licenses.js";

const worker = vm.createContext({ self: {} });
vm.runInContext(readFileSync("src/scripts/heic-worker.js", "utf8"), worker); // Es un worker clásico: no se puede importar

const box = (type, size, length = size) => {
  const bytes = Buffer.alloc(length);
  bytes.writeUInt32BE(size);
  bytes.write(type, 4, "latin1");
  return bytes;
};
const isCut = (...boxes) => worker.isCut(Uint8Array.from(Buffer.concat(boxes)).buffer);

test("detecta una foto HEIC a medio descargar", () => {
  assert.equal(isCut(box("ftyp", 24), box("meta", 100), box("mdat", 500)), false);
  assert.equal(isCut(box("ftyp", 24), box("meta", 100), box("mdat", 500, 499)), true);
  assert.equal(isCut(box("ftyp", 24), box("mdat", 0, 300)), false); // 0: hasta el final del archivo
  assert.equal(isCut(box("ftyp", 24), box("mdat", 500), Buffer.from("SEFT datos de otro fabricante")), false);
  const long = box("mdat", 1, 300); // 1: el tamaño va aparte, en 64 bits
  long.writeBigUInt64BE(300n, 8);
  assert.equal(isCut(box("ftyp", 24), long), false);
  long.writeBigUInt64BE(301n, 8);
  assert.equal(isCut(box("ftyp", 24), long), true);
  assert.equal(isCut(box("ftyp", 24), box("free", 1, 300)), false); // Tamaño 0 en 64 bits: no debe quedarse dando vueltas
});

test("pasa los colores Display P3 a sRGB", () => {
  const data = Uint8ClampedArray.of(255, 255, 255, 255, 128, 128, 128, 90, 135, 174, 203, 255, 3, 38, 190, 255);
  worker.p3ToSrgb(data);
  const expected = [255, 255, 255, 255, 128, 128, 128, 90, 124, 175, 206, 255, 0, 39, 198, 255];
  data.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= 1, `${i}: ${value} en vez de ${expected[i]}`));
});

test("la página de licencias enlaza el código de las versiones que se publican", () => {
  const require = createRequire(import.meta.url);
  const lib = require("libheif-js/libheif-wasm/libheif.js")({ wasmBinary: readFileSync("node_modules/libheif-js/libheif-wasm/libheif.wasm") });
  const at = lib._de265_get_version();
  const versions = { libheif: lib.heif_get_version(), libde265: String.fromCharCode(...lib.HEAPU8.subarray(at, lib.HEAPU8.indexOf(0, at))) };
  for (const [name, version] of Object.entries(versions)) {
    const { links } = components.find((component) => component.name.startsWith(name));
    assert.ok(links.every((link) => link.endsWith(`/v${version}`)), `${name} ${version}`);
  }
});
