import assert from "node:assert/strict";
import { test } from "node:test";
import { fitSize, imageAction, isDisplayP3, isResized, outputKind, readImage } from "../src/scripts/image.js";

const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === "string" ? [...Buffer.from(part, "latin1")] : part)));
const chunk = (name, size = 0) => [0, 0, 0, size, ...Buffer.from(name), ...new Array(size + 4).fill(0)];
const png = (...names) => bytes([0x89], "PNG\r\n\x1a\n", ...names.map((name) => chunk(name, name === "IHDR" ? 13 : 8)));
const webp = (first, flags = 0) => bytes("RIFF", [0, 0, 0, 0], "WEBP", first, [10, 0, 0, 0, flags, 0, 0, 0]);
const box = (brands) => bytes([0, 0, 0, 8 + brands.length], "ftyp", brands, "meta");

test("reconoce cada imagen por su contenido y si es animada", () => {
  assert.deepEqual(readImage(bytes([0xff, 0xd8, 0xff, 0xe0])), { kind: "jpg", animated: false });
  assert.deepEqual(readImage(png("IHDR", "IDAT")), { kind: "png", animated: false });
  assert.deepEqual(readImage(png("IHDR", "acTL", "IDAT")), { kind: "png", animated: true });
  assert.deepEqual(readImage(png("IHDR").subarray(0, 20)), { kind: "png", animated: false }); // Cortado
  assert.deepEqual(readImage(webp("VP8 ", 2)), { kind: "webp", animated: false }); // Sin VP8X, ese byte es otra cosa
  assert.deepEqual(readImage(webp("VP8X", 0x10)), { kind: "webp", animated: false }); // Solo transparencia
  assert.deepEqual(readImage(webp("VP8X", 0x12)), { kind: "webp", animated: true });
  assert.deepEqual(readImage(box("avif\0\0\0\0avifmif1miaf")), { kind: "avif", animated: false });
  assert.deepEqual(readImage(box("mif1\0\0\0\0mif1avifmiaf")), { kind: "avif", animated: false });
  assert.deepEqual(readImage(box("avis\0\0\0\0avismsf1")), { kind: "avif", animated: true });
  assert.deepEqual(readImage(box("heic\0\0\0\0mif1heic")), { kind: "heic", animated: false });
  assert.deepEqual(readImage(box("mif1\0\0\0\0mif1miafMiHBheic")), { kind: "heic", animated: false });
  assert.deepEqual(readImage(box("hevc\0\0\0\0msf1hevcheic")), { kind: "heic", animated: true }); // Ráfaga
  assert.equal(readImage(box("isom\0\0\0\0mp42")).kind, null); // Un MP4
  assert.equal(readImage(bytes("GIF89a")).kind, null);
  assert.equal(readImage(new Uint8Array(0)).kind, null);
});

test("reconoce los colores Display P3 de una foto HEIC, por nombre o por número", () => {
  const name = Buffer.from("Display P3", "utf16le").swap16().toString("latin1");
  assert.equal(isDisplayP3(bytes("colrprof", [0, 0, 2, 36], "appl", name)), true);
  assert.equal(isDisplayP3(bytes("colrnclx", [0, 12, 0, 13, 0, 6, 128])), true);
  assert.equal(isDisplayP3(bytes("colrnclx", [0, 1, 0, 13, 0, 6, 128])), false);
  assert.equal(isDisplayP3(bytes("colrprof", [0, 0, 2, 36], "sRGB IEC61966-2.1")), false);
});

test("el formato automático conserva JPG, abre HEIC en JPG y pasa lo demás a WEBP, si el navegador sabe crearlo", () => {
  const outputs = (format, canWebp, height = 100) => ["jpg", "png", "webp", "avif", "heic"].map((kind) => outputKind({ kind, width: 100, height }, { format, width: 0, height: 0 }, canWebp));
  assert.deepEqual(outputs("auto"), ["jpg", "webp", "webp", "webp", "jpg"]);
  assert.deepEqual(outputs("auto", false), ["jpg", "png", "jpg", "jpg", "jpg"]);
  assert.deepEqual(outputs("auto", true, 17000), ["jpg", "png", "jpg", "jpg", "jpg"]); // WEBP no llega a esa medida
  assert.deepEqual(outputs("same"), ["jpg", "png", "webp", "webp", "jpg"]);
  assert.deepEqual(outputs("png"), ["png", "png", "png", "png", "png"]);
  assert.equal(outputKind({ kind: "png", width: 100, height: 17000 }, { format: "auto", width: 0, height: 1000 }), "webp");
});

test("cabe en las medidas pedidas sin deformarse ni agrandarse", () => {
  const photo = { width: 4000, height: 3000 };
  assert.deepEqual(fitSize(photo, { width: 0, height: 0 }), photo);
  assert.deepEqual(fitSize(photo, { width: 800, height: 0 }), { width: 800, height: 600 });
  assert.deepEqual(fitSize(photo, { width: 0, height: 300 }), { width: 400, height: 300 });
  assert.deepEqual(fitSize(photo, { width: 800, height: 300 }), { width: 400, height: 300 });
  assert.deepEqual(fitSize(photo, { width: 9000, height: 0 }), photo);
  assert.deepEqual(fitSize({ width: 5000, height: 1 }, { width: 10, height: 0 }), { width: 10, height: 1 });
  assert.equal(isResized(photo, { width: 9000, height: 0 }), false);
  assert.equal(isResized(photo, { width: 800, height: 0 }), true);
});

test("el botón dice lo que se hará", () => {
  const jpg = { kind: "jpg", width: 4000, height: 3000 };
  const png = { ...jpg, kind: "png" };
  const heic = { ...jpg, kind: "heic" };
  const label = (metas, settings, task) => imageAction(task, metas, { format: "auto", width: 0, height: 0, ...settings }, true);
  assert.equal(label([jpg], {}), "Comprimir imagen");
  assert.equal(label([jpg], { width: 800 }), "Cambiar tamaño");
  assert.equal(label([jpg], { format: "same", width: 9000 }, "resize"), "Comprimir imagen"); // No se agranda
  assert.equal(label([png], { format: "same" }, "resize"), "Cambiar tamaño"); // Al pulsarlo pide la medida
  assert.equal(label([jpg], { format: "png" }, "resize"), "Convertir a PNG");
  assert.equal(label([png], {}), "Comprimir imagen"); // Auto busca que pese menos, sea cual sea el formato
  assert.equal(label([png], { width: 800 }), "Cambiar tamaño");
  assert.equal(label([png], { format: "webp" }), "Convertir a WEBP");
  assert.equal(label([png], { width: 800 }, "compress"), "Comprimir imagen");
  assert.equal(label([png], { width: 800 }, "resize"), "Cambiar tamaño");
  assert.equal(label([jpg], { format: "png" }, "compress"), "Convertir a PNG"); // PNG no comprime una foto
  assert.equal(label([png], { format: "png" }), "Convertir a PNG");
  assert.equal(label([jpg, png], { format: "webp" }), "Convertir 2 archivos a WEBP");
  assert.equal(label([jpg, png], {}), "Comprimir 2 imágenes");
  assert.equal(label([heic], {}), "Convertir a JPG");
  assert.equal(label([heic], { width: 800 }), "Cambiar tamaño");
  assert.equal(label([heic, jpg], {}), "Comprimir 2 imágenes");
  assert.equal(label([heic], {}, "compress"), "Comprimir imagen");
});
