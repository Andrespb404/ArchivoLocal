import assert from "node:assert/strict";
import { test } from "node:test";
import { toolFor } from "../src/scripts/handoff.js";

const file = (name, type = "") => ({ name, type });

test("cada archivo abre su herramienta, aunque el sistema no diga el tipo", () => {
  assert.equal(toolFor([file("cancion.FLAC")]), "audio");
  assert.equal(toolFor([file("nota.ogg", "video/ogg")]), "audio");
  assert.equal(toolFor([file("clip.mkv")]), "video");
  assert.equal(toolFor([file("sin-extension", "video/mp4")]), "video");
  assert.equal(toolFor([file("foto.jpeg")]), "image");
  assert.equal(toolFor([file("captura", "image/webp")]), "image");
  assert.equal(toolFor([file("IMG_1201.HEIC")]), "image");
  assert.equal(toolFor([file("doc", "application/pdf")]), "pdf");
  assert.equal(toolFor([file("carta.docx")]), undefined);
  assert.equal(toolFor([]), undefined);
});

test("con varios tipos elige la herramienta que abre más", () => {
  assert.equal(toolFor([file("clip.mp4"), file("cancion.mp3")]), "audio");
  assert.equal(toolFor([file("carta.docx"), file("a.pdf")]), "pdf");
  assert.equal(toolFor([file("foto.jpg"), file("a.pdf")]), "pdf");
  assert.equal(toolFor([file("a.pdf"), file("foto.jpg")]), "pdf");
});
