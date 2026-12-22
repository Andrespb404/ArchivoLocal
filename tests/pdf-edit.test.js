import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFName, PDFString, PDFStream, degrees } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { canRecompress, describeImage, imagesToPdf, mergePdfs, numberPages, numberPlacement, organizePdf, protectPdf, splitPdf, targetSize, unlockPdf } from "../src/scripts/pdf-edit.js";
import { pageOrder } from "../src/scripts/ranges.js";

/** PDF de prueba: cada página tiene un ancho distinto (100, 200, 300…) para reconocerla después. */
async function samplePdf(pages) {
  const doc = await PDFDocument.create();
  for (let index = 1; index <= pages; index++) doc.addPage([index * 100, 500]);
  return new File([await doc.save()], "muestra.pdf", { type: "application/pdf" });
}

test("el orden de páginas acepta rangos, repetidos y vacío", () => {
  assert.deepEqual(pageOrder("3, 1-2", 3), [3, 1, 2]);
  assert.deepEqual(pageOrder("", 3), [1, 2, 3]);
  assert.deepEqual(pageOrder("2, 2", 3), [2, 2]);
  assert.equal(pageOrder("4", 3), null);
});

test("organizar reordena, quita y gira cada página por separado", async () => {
  const result = await organizePdf(await samplePdf(4), { pages: [{ page: 3, rotate: 90 }, { page: 1, rotate: 0 }, { page: 3, rotate: 180 }] });
  assert.equal(result.name, "muestra-organizado.pdf");
  const doc = await PDFDocument.load(await result.blob.arrayBuffer());
  assert.deepEqual(doc.getPages().map((page) => page.getWidth()), [300, 100, 300]);
  assert.deepEqual(doc.getPages().map((page) => page.getRotation().angle), [90, 0, 180]);
});

test("organizar rechaza páginas que no existen, giros raros y listas vacías", async () => {
  const pdf = await samplePdf(2);
  await assert.rejects(organizePdf(pdf, { pages: [{ page: 5, rotate: 0 }] }), /2 páginas/);
  await assert.rejects(organizePdf(pdf, { pages: [{ page: 1, rotate: 45 }] }), /2 páginas/);
  await assert.rejects(organizePdf(pdf, { pages: [] }), /2 páginas/);
});

test("el número de página queda derecho y dentro de la parte visible", () => {
  const box = { x: 50, y: 100, width: 600, height: 800 };
  // Sin girar: abajo al centro, a 2 × tamaño del borde de la CropBox.
  assert.deepEqual(numberPlacement(box, 0, "bottom-center", 20, 10), { x: 50 + 290, y: 100 + 20, rotate: 0 });
  // Girada 90°: se ve apaisada (800 × 600). Abajo a la derecha de lo que se ve es arriba a la derecha de la página.
  assert.deepEqual(numberPlacement(box, 90, "bottom-right", 20, 10), { x: 50 + 580, y: 100 + 760, rotate: 90 });
  assert.deepEqual(numberPlacement(box, 180, "bottom-center", 20, 10), { x: 50 + 310, y: 100 + 780, rotate: 180 });
  assert.deepEqual(numberPlacement(box, -90, "top-right", 20, 10), { x: 50 + 570, y: 100 + 40, rotate: 270 });
});

test("numerar agrega un número por página y conserva el formulario", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([600, 800]);
  doc.addPage([600, 800]).setRotation(degrees(90));
  doc.getForm().createTextField("nombre").addToPage(doc.getPage(0), { x: 10, y: 10 });
  const result = await numberPages(new File([await doc.save()], "doc.pdf"), { position: "bottom-right", start: 5 });
  assert.equal(result.name, "doc-numerado.pdf");
  const pdf = await getDocument({ data: new Uint8Array(await result.blob.arrayBuffer()), verbosity: 0 }).promise;
  const texts = [];
  for (let number = 1; number <= pdf.numPages; number++) texts.push((await (await pdf.getPage(number)).getTextContent()).items.map((item) => item.str).join(""));
  assert.deepEqual(texts, ["5", "6"]);
  assert.equal((await PDFDocument.load(await result.blob.arrayBuffer())).getForm().getFields().length, 1);
});

/** PDF con texto y un campo de formulario, cifrado con las opciones dadas. */
async function lockedPdf(options) {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]).drawText("Hola", { x: 20, y: 150 });
  doc.getForm().createTextField("nombre").addToPage(doc.getPage(0), { x: 10, y: 10 });
  if (options) doc.encrypt(options);
  return new File([await doc.save()], "secreto.pdf", { type: "application/pdf" });
}

async function textOf(blob, password) {
  const pdf = await getDocument({ data: new Uint8Array(await blob.arrayBuffer()), password, verbosity: 0 }).promise;
  return (await (await pdf.getPage(1)).getTextContent()).items.map((item) => item.str).join("");
}

test("proteger pide la contraseña y desbloquear la quita sin perder nada", async () => {
  const locked = await protectPdf(await lockedPdf(), { password: "clave 1" });
  assert.equal(locked.name, "secreto-protegido.pdf");
  await assert.rejects(textOf(locked.blob), { name: "PasswordException" });
  assert.equal(await textOf(locked.blob, "clave 1"), "Hola");

  await assert.rejects(unlockPdf(locked.blob, { password: "otra" }), /no es correcta/);
  await assert.rejects(unlockPdf(locked.blob, { password: "" }), /pide contraseña/);
  const open = await unlockPdf(Object.assign(locked.blob, { name: "secreto.pdf" }), { password: "clave 1" });
  assert.equal(open.name, "secreto-desbloqueado.pdf");
  assert.equal(await textOf(open.blob), "Hola");
  const reopened = await PDFDocument.load(await open.blob.arrayBuffer());
  assert.equal(reopened.getForm().getFields().length, 1);
});

test("desbloquear quita restricciones y acepta otros cifrados", async () => {
  for (const options of [
    { userPassword: "", ownerPassword: "dueño", permissions: { printing: false, copying: false } },
    { userPassword: "abc", ownerPassword: "abc", algorithm: "AES-128" },
    { userPassword: "abc", ownerPassword: "abc", algorithm: "RC4-128", allowWeakCryptography: true },
  ]) {
    const open = await unlockPdf(await lockedPdf(options), { password: options.userPassword });
    assert.equal(open.note, undefined, options.algorithm);
    assert.equal(await textOf(open.blob), "Hola", options.algorithm);
    await PDFDocument.load(await open.blob.arrayBuffer());
  }
});

test("desbloquear un PDF sin contraseña lo entrega sin cambios", async () => {
  const plain = await lockedPdf();
  const result = await unlockPdf(plain, { password: "" });
  assert.match(result.note, /No tenía contraseña/);
  assert.equal(result.blob.size, plain.size);
});

test("proteger exige contraseña y avisa si el PDF ya tiene una", async () => {
  await assert.rejects(protectPdf(await lockedPdf(), { password: "" }), /Escribe una contraseña/);
  await assert.rejects(protectPdf(await lockedPdf({ userPassword: "a", ownerPassword: "a" }), { password: "b" }), /Desbloquear/);
});

test("solo se recomprimen JPEG de 8 bits en RGB o gris, sin máscaras ni Decode", async () => {
  const { context } = await PDFDocument.create();
  const image = (entries) => context.stream(new Uint8Array(4), { Type: "XObject", Subtype: "Image", Width: 800, Height: 600, BitsPerComponent: 8, ...entries }).dict;

  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceRGB" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceGray" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: ["DCTDecode"], ColorSpace: "DeviceRGB" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceCMYK" }))), false);
  assert.equal(canRecompress(describeImage(image({ Filter: "FlateDecode", ColorSpace: "DeviceRGB" }))), false);
  assert.equal(canRecompress(describeImage(image({ Filter: ["FlateDecode", "DCTDecode"], ColorSpace: "DeviceRGB" }))), false);
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceRGB", Decode: [1, 0, 1, 0, 1, 0] }))), false);

  const icc = context.register(context.stream(new Uint8Array(4), { N: 3 }));
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: [PDFName.of("ICCBased"), icc] }))), true);
  const cmykIcc = context.register(context.stream(new Uint8Array(4), { N: 4 }));
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: [PDFName.of("ICCBased"), cmykIcc] }))), false);

  const mask = context.register(context.stream(new Uint8Array(4), { ImageMask: true }));
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceRGB", Mask: mask }))), false);

  assert.equal(describeImage(context.obj({ Type: "XObject", Subtype: "Form" })), null);
});

test("reduce el lado mayor sin agrandar nunca", () => {
  assert.deepEqual(targetSize(3200, 2400, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(targetSize(1000, 3000, 1500), { width: 500, height: 1500 });
  assert.deepEqual(targetSize(800, 600, 1600), { width: 800, height: 600 });
});

/** Dos páginas unidas por todo lo que podría arrastrar la segunda: enlace, formulario, firma, imágenes compartidas y etiquetas. */
async function linkedPdf() {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const [first, second] = [doc.addPage([100, 500]), doc.addPage([200, 500])];
  const image = (text) => context.register(context.stream(text, { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8 }));
  const shared = context.nextRef();
  const frame = context.register(context.stream("/Uno Do", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], Resources: shared })); // Así dibuja LibreOffice.
  context.assign(shared, context.obj({ XObject: { Marco: frame, Uno: image("imagen-uno"), Dos: image("SECRETO-imagen") } }));
  const root = context.nextRef();
  const field = (page, value) => context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", V: PDFString.of(value), Parent: root, P: page.ref, Rect: [0, 0, 9, 9] }));
  const fields = [field(first, "campo-uno"), field(second, "SECRETO-campo")];
  context.assign(root, context.obj({ T: PDFString.of("formulario"), Kids: fields }));
  const tag = context.register(context.obj({ Type: "StructElem", S: "P", ActualText: PDFString.of("SECRETO-etiqueta") }));
  doc.catalog.set(PDFName.of("Outlines"), context.obj({ Title: PDFString.of("SECRETO-marcador") }));
  const signature = context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [0, 0, 9, 9], V: { Type: "Sig", Reference: [{ Data: context.trailerInfo.Root }] } }));
  const link = context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 9, 9], A: { S: "GoTo", D: [second.ref, "Fit"], SD: [tag, "Fit"] } });
  [first, second].forEach((page, index) => {
    page.node.set(PDFName.of("Resources"), shared);
    page.node.set(PDFName.of("Contents"), context.register(context.stream(index ? "/Dos Do % SECRETO-texto" : "/Marco Do % texto-uno")));
    page.node.set(PDFName.of("Annots"), context.obj(index ? [fields[1]] : [fields[0], signature, context.register(link)]));
  });
  return new File([await doc.save()], "enlazado.pdf", { type: "application/pdf" });
}

/** Todo lo guardado en el archivo, se vea o no. */
async function everythingIn(blob) {
  const doc = await PDFDocument.load(await blob.arrayBuffer());
  return doc.context.enumerateIndirectObjects().map(([, object]) => (object instanceof PDFStream ? `${object.dict} ${object.getContentsString()}` : String(object))).join("\n");
}

test("una página quitada no queda escondida en el archivo", async () => {
  const pdf = await linkedPdf();
  const organized = await organizePdf(pdf, { pages: [{ page: 1, rotate: 0 }] });
  const [one, two, both] = await splitPdf(pdf, [[1], [2], [1, 2]]);
  for (const { blob } of [organized, one]) {
    const content = await everythingIn(blob);
    assert.doesNotMatch(content, /SECRETO/);
    for (const expected of ["imagen-uno", "texto-uno", "campo-uno", "/Link"]) assert.ok(content.includes(expected), expected);
  }
  // El original se repone entre un archivo y otro.
  const second = await everythingIn(two.blob);
  assert.doesNotMatch(second, /-uno/);
  for (const content of [second, await everythingIn(both.blob)]) {
    for (const expected of ["SECRETO-imagen", "SECRETO-texto", "SECRETO-campo"]) assert.ok(content.includes(expected), expected);
  }
});

test("si un dibujo usa las imágenes de la página, se conservan todas", async () => {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const page = doc.addPage([100, 500]);
  doc.addPage([200, 500]);
  const inner = context.register(context.stream("interior", { Type: "XObject", Subtype: "Image", Width: 1, Height: 1 }));
  const form = context.register(context.stream("/Dentro Do", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] }));
  page.node.set(PDFName.of("Resources"), context.obj({ XObject: { Marco: form, Dentro: inner } }));
  page.node.set(PDFName.of("Contents"), context.register(context.stream("/Marco Do")));
  const [{ blob }] = await splitPdf(new File([await doc.save()], "dibujo.pdf"), [[1]]);
  assert.match(await everythingIn(blob), /interior/);
});

test("girar sin cambiar el orden conserva los campos del formulario", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([600, 800]);
  doc.addPage([600, 800]);
  doc.getForm().createTextField("nombre").addToPage(doc.getPage(0), { x: 10, y: 10 });
  const file = new File([await doc.save()], "doc.pdf");
  const { blob } = await organizePdf(file, { pages: [{ page: 1, rotate: 0 }, { page: 2, rotate: 90 }] });
  const turned = await PDFDocument.load(await blob.arrayBuffer());
  assert.deepEqual(turned.getPages().map((page) => page.getRotation().angle), [0, 90]);
  assert.equal(turned.getForm().getFields().length, 1);
});

test("unir e imágenes a PDF respetan el orden y avisan cuando ya solo falta guardar", async () => {
  const seen = [];
  const merged = await mergePdfs([await samplePdf(2), await samplePdf(1)], { onItem: (index) => seen.push(index) });
  const widths = (await PDFDocument.load(await merged.arrayBuffer())).getPages().map((page) => page.getWidth());
  assert.deepEqual(widths, [100, 200, 100]);
  assert.deepEqual(seen, [0, 1, 2]);
});

test("una foto de celular guardada de lado sale en una página vertical", async () => {
  // JPG de 40 × 20 con la etiqueta EXIF Orientation = 6: se ve de 20 × 40. pdf-lib solo lee su tamaño.
  const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const frame = [0xff, 0xc0, 0, 17, 8, 0, 20, 0, 40, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0];
  const photo = new File([Uint8Array.from([0xff, 0xd8, ...exif, ...frame, 0xff, 0xd9])], "foto.jpg", { type: "image/jpeg" });
  const doc = await PDFDocument.load(await (await imagesToPdf([photo])).arrayBuffer());
  const { width, height } = doc.getPage(0).getSize();
  assert.ok(height > width, `${width} × ${height}`);
});
