import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { zlibSync } from "fflate";
import { PDFDocument, PDFName, PDFRawStream, PDFString, PDFStream, StandardFonts, concatTransformationMatrix, degrees, pushGraphicsState } from "@cantoo/pdf-lib";
import { OPS, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { addTextLayer, canRecompress, compressPdf, describeImage, imagesToPdf, mergePdfs, numberPages, numberPlacement, organizePdf, pagesFromImages, protectPdf, splitPdf, stampPdf, targetSize, unlockPdf } from "../src/scripts/pdf-edit.js";
import { BASELINE, fitsStandardFont, inkBox } from "../src/scripts/marks.js";
import { t } from "../src/scripts/messages.js";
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
  assert.deepEqual(numberPlacement(box, 270, "top-right", 20, 10), { x: 50 + 570, y: 100 + 40, rotate: 270 });
});

test("el texto leído en un escaneo queda sobre su palabra, sin verse, con cualquier giro", async () => {
  // Una palabra arriba a la izquierda y otra abajo a la derecha, medidas en la página ya derecha.
  const lines = [[{ text: "Señora", x: 0.1, y: 0.1, width: 0.2, height: 0.02 }], [{ text: "ﬁrma✓", x: 0.6, y: 0.8, width: 0.3, height: 0.02 }]];
  for (const [viewer, scan] of [[0, 0], [90, 0], [180, 0], [270, 0], [0, 90], [90, 90], [180, 270]]) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 700]);
    page.setCropBox(20, 30, 300, 600);
    page.setRotation(degrees(viewer));
    page.pushOperators(concatTransformationMatrix(0.5, 0, 0, 0.5, 9, 9), pushGraphicsState()); // Sin cerrar, como lo dejan algunos escáneres.
    const { name, blob } = await addTextLayer(new File([await doc.save()], "hoja.pdf"), { pages: [{ page: 1, turn: scan, lines }] });
    assert.equal(name, "hoja-ocr.pdf");
    const shown = await (await getDocument({ data: new Uint8Array(await blob.arrayBuffer()), verbosity: 0 }).promise).getPage(1);
    const upright = shown.getViewport({ scale: 1, rotation: (viewer + scan) % 360 });
    const items = (await shown.getTextContent()).items.filter(({ str }) => str.trim());
    assert.deepEqual(items.map(({ str }) => str.trim()), ["Señora", "firma"]);
    for (const [index, { transform, width }] of items.entries()) {
      const [x, y] = upright.convertToViewportPoint(transform[4], transform[5]);
      const [{ x: left, y: top, width: wide, height }] = lines[index];
      assert.ok(Math.abs(x / upright.width - left) < 0.001 && Math.abs(y / upright.height - top - height) < 0.001, `${viewer}+${scan}`);
      assert.ok(Math.abs(width / upright.width - wide) < 0.01, `ancho ${viewer}+${scan}`);
    }
    const { fnArray, argsArray } = await shown.getOperatorList();
    assert.deepEqual(argsArray[fnArray.indexOf(OPS.setTextRenderingMode)], [3]);
  }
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

test("desbloquear reconoce el cifrado escrito dentro del tráiler", async () => {
  const doc = await PDFDocument.load(await (await lockedPdf()).arrayBuffer());
  doc.encrypt({ userPassword: "a", ownerPassword: "a" });
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString("latin1");
  const [link, id] = text.match(/\/Encrypt (\d+) 0 R/);
  const [, dict] = text.match(new RegExp(`\\n${id} 0 obj\\s([\\s\\S]*?)\\sendobj`));
  // Como lo guarda MuPDF: sin objeto aparte. Los espacios mantienen cada objeto en su sitio.
  const moved = text.replace(dict, "null".padEnd(dict.length)).replace(link, () => `/Encrypt ${dict}`);
  const inline = new File([Buffer.from(moved, "latin1")], "mupdf.pdf");
  const open = await unlockPdf(inline, { password: "a" });
  assert.equal(open.note, undefined);
  assert.equal(await textOf(open.blob), "Hola");
});

test("un PDF/A-1b, que no admite el guardado compacto, se puede editar", async () => {
  const doc = await PDFDocument.load(await (await samplePdf(2)).arrayBuffer());
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>1</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description></rdf:RDF></x:xmpmeta>';
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(xmp, { Type: "Metadata", Subtype: "XML" })));
  const file = new File([await doc.save({ useObjectStreams: false })], "archivo.pdf");
  await assert.rejects(PDFDocument.load(await file.arrayBuffer()).then((same) => same.save({ useObjectStreams: true })), /PDF\/A-1/);
  for (const edit of [numberPages(file, {}), compressPdf(file, {}), organizePdf(file, { pages: [{ page: 1, rotate: 90 }, { page: 2, rotate: 0 }] })]) await edit;
});

test("comprimir no toca la transparencia de otra imagen", async (context) => {
  const doc = await PDFDocument.create();
  const jpeg = (ColorSpace, extra) => doc.context.register(PDFRawStream.of(doc.context.obj({ Type: "XObject", Subtype: "Image", Width: 800, Height: 600, BitsPerComponent: 8, Filter: "DCTDecode", ColorSpace, ...extra }), new Uint8Array(20000)));
  const mask = jpeg("DeviceGray");
  const photo = jpeg("DeviceRGB", { SMask: mask });
  const page = doc.addPage();
  page.node.newXObject("Foto", photo);
  globalThis.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
  globalThis.OffscreenCanvas = class {
    getContext = () => ({ drawImage() {} });
    convertToBlob = async () => new Blob([new Uint8Array(100)]);
  };
  context.after(() => {
    delete globalThis.createImageBitmap;
    delete globalThis.OffscreenCanvas;
  });
  const { blob } = await compressPdf(new File([await doc.save()], "foto.pdf"), {});
  const { context: saved } = await PDFDocument.load(await blob.arrayBuffer());
  assert.equal(saved.lookup(photo).contents.length, 100);
  assert.equal(saved.lookup(mask).contents.length, 20000);
  assert.equal(saved.lookup(mask).dict.get(PDFName.of("ColorSpace")), PDFName.of("DeviceGray"));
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

test("comprimir abre los escaneos sin pérdida y deja como están los que ganan poco", async (context) => {
  const doc = await PDFDocument.create();
  const raw = (length) => Uint8Array.from({ length }, (_, index) => (index * 2654435761) >>> 24);
  const flate = (pixels, ColorSpace, extra) => doc.context.register(PDFRawStream.of(doc.context.obj({ Type: "XObject", Subtype: "Image", Width: 100, Height: 80, BitsPerComponent: 8, Filter: "FlateDecode", ColorSpace, ...extra }), zlibSync(pixels)));
  const color = raw(100 * 80 * 3);
  const images = {
    color: flate(color, "DeviceRGB"),
    gris: flate(raw(100 * 80), "DeviceGray"),
    incompleta: flate(raw(100), "DeviceGray"),
    predictor: flate(color, "DeviceRGB", { DecodeParms: { Predictor: 15, Colors: 3, Columns: 100 } }),
    dibujo: flate(new Uint8Array(100 * 80 * 3), "DeviceRGB"),
    transparente: flate(color, "DeviceRGB", { SMask: flate(raw(100), "DeviceGray") }),
    perfil: flate(color, [PDFName.of("ICCBased"), doc.context.register(doc.context.stream(raw(100), { N: 3 }))]),
  };
  const page = doc.addPage();
  for (const [name, ref] of Object.entries(images)) page.node.newXObject(name, ref);
  const seen = [];
  globalThis.ImageData = class {
    constructor(data, width, height) {
      Object.assign(this, { data, width, height });
    }
  };
  globalThis.createImageBitmap = async (source) => (seen.push(source), { width: 100, height: 80, close() {} });
  globalThis.OffscreenCanvas = class {
    getContext = () => ({ drawImage() {} });
    convertToBlob = async () => new Blob([new Uint8Array(300)]);
  };
  context.after(() => {
    for (const name of ["ImageData", "createImageBitmap", "OffscreenCanvas"]) delete globalThis[name];
  });
  const { blob } = await compressPdf(new File([await doc.save()], "escaneo.pdf"), {});
  const { context: saved } = await PDFDocument.load(await blob.arrayBuffer());
  const filters = Object.fromEntries(Object.entries(images).map(([name, ref]) => [name, String(saved.lookup(ref).dict.get(PDFName.of("Filter")))]));
  assert.deepEqual(filters, { color: "/DCTDecode", gris: "/DCTDecode", incompleta: "/FlateDecode", predictor: "/FlateDecode", dibujo: "/FlateDecode", transparente: "/FlateDecode", perfil: "/DCTDecode" });
  const colorSpace = (name) => String(saved.lookup(images[name]).dict.get(PDFName.of("ColorSpace")));
  assert.match(colorSpace("perfil"), /ICCBased/, "sin su perfil, los colores se verían apagados");
  assert.equal(colorSpace("gris"), "/DeviceRGB", "el lienzo guarda en RGB");
  assert.deepEqual([...seen[0].data.slice(0, 8)], [color[0], color[1], color[2], 255, color[3], color[4], color[5], 255]);
  assert.deepEqual([(await compressPdf(new File([blob], "otra-vez.pdf"), {})).note, (await compressPdf(await samplePdf(2), {})).note], [t.pdfImagesKept, t.pdfAlreadyOptimized]);
  const [gray] = raw(1);
  assert.deepEqual([...seen[1].data.slice(0, 4)], [gray, gray, gray, 255]);
});

test("solo se recomprimen imágenes de 8 bits en RGB o gris, sin máscaras ni Decode", async () => {
  const { context } = await PDFDocument.create();
  const image = (entries) => context.stream(new Uint8Array(4), { Type: "XObject", Subtype: "Image", Width: 800, Height: 600, BitsPerComponent: 8, ...entries }).dict;

  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceRGB" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceGray" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: ["DCTDecode"], ColorSpace: "DeviceRGB" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: "DCTDecode", ColorSpace: "DeviceCMYK" }))), false);
  assert.equal(canRecompress(describeImage(image({ Filter: "FlateDecode", ColorSpace: "DeviceRGB" }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: "FlateDecode", ColorSpace: "DeviceRGB", DecodeParms: { Predictor: 1 } }))), true);
  assert.equal(canRecompress(describeImage(image({ Filter: "FlateDecode", ColorSpace: "DeviceRGB", DecodeParms: { Predictor: 15 } }))), false);
  assert.equal(canRecompress(describeImage(image({ Filter: ["FlateDecode"], ColorSpace: "DeviceRGB", DecodeParms: [{ Predictor: 2 }] }))), false);
  assert.equal(canRecompress(describeImage(image({ Filter: "FlateDecode", ColorSpace: "DeviceRGB", Width: 9000, Height: 9000 }))), false);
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

// JPG de 40 × 20 sin datos: pdf-lib solo lee su tamaño.
const JPG = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 40, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9])]);

test("al censurar, el PDF nuevo solo tiene una imagen por página, en orden y con su tamaño", async () => {
  const { blob, name } = await pagesFromImages("extracto.pdf", [{ jpg: JPG, width: 100, height: 500 }, { jpg: JPG, width: 300, height: 200 }]);
  assert.equal(name, `extracto-${t.redactedSuffix}.pdf`);
  const doc = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
  assert.deepEqual(doc.getPages().map((page) => page.getSize()), [{ width: 100, height: 500 }, { width: 300, height: 200 }]);
  assert.equal(doc.getTitle(), undefined);
  for (const { node } of doc.getPages()) {
    assert.equal(node.Annots()?.size() ?? 0, 0);
    assert.equal(node.Resources().get(PDFName.of("Font"))?.keys().length ?? 0, 0);
    assert.equal(node.Resources().get(PDFName.of("XObject")).keys().length, 1);
  }
});

/** Un PDF de `total` páginas que comparten la misma lista de recursos. `contents` es lo que dibuja cada una. */
async function sharedPdf(contents, fill) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const add = (object) => context.register(context.obj(object));
  const stream = (text, dict) => context.register(context.stream(text, dict));
  const drawing = (text, dict) => stream(text, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], ...dict });
  const shared = context.nextRef();
  const pages = contents.map(() => doc.addPage([100, 500]));
  pages.forEach(({ node }, index) => {
    node.set(PDFName.of("Resources"), shared);
    node.set(PDFName.of("Contents"), stream(contents[index]));
  });
  context.assign(shared, context.obj(fill({ doc, add, stream, drawing, shared, pages })));
  return new File([await doc.save()], "x.pdf");
}
const note = (text) => PDFString.of(text);

test("de una lista compartida solo queda lo que usa cada página, dibujo o fuente", async () => {
  const pdf = await sharedPdf(["/Hoja Do /P1 gs /S1 sh /C1 cs /Span /M1 BDC EMC /A\u00f1o Do", "/Dos Do /P2 gs /S2 sh /C2 cs /Span /M2 BDC EMC"], ({ add, drawing, shared }) => ({
    XObject: { Hoja: drawing("/Uno Do", { Resources: shared }), Uno: drawing("uso-dibujo"), Dos: drawing("SECRETO-dibujo"), "A\u00f1o": drawing("uso-raro"), "Otro#": drawing("SECRETO-raro") },
    ExtGState: { P1: add({ uso: note("uso-estado") }), P2: add({ uso: note("SECRETO-estado") }) },
    Shading: { S1: add({ uso: note("uso-degradado") }), S2: add({ uso: note("SECRETO-degradado") }) },
    ColorSpace: { C1: ["Separation", "uso-color", "DeviceGray", null], C2: ["Separation", "SECRETO-color", "DeviceGray", null] },
    Properties: { M1: add({ ActualText: note("uso-marca") }), M2: add({ ActualText: note("SECRETO-marca") }) },
    Font: { F2: add({ Type: "Font", Subtype: "Type1", BaseFont: "SECRETO-fuente" }) },
  }));
  const [first, second] = await splitPdf(pdf, [[1], [2]]);
  const content = await everythingIn(first.blob);
  assert.doesNotMatch(content, /SECRETO/);
  for (const kept of ["dibujo", "raro", "estado", "degradado", "color", "marca"]) assert.ok(content.includes(`uso-${kept}`), kept);
  // Cada parte sale del mismo original: recortar la primera no le quita nada a la segunda.
  const rest = await everythingIn(second.blob);
  for (const kept of ["dibujo", "estado", "degradado", "color", "marca"]) assert.ok(rest.includes(`SECRETO-${kept}`), kept);
  assert.doesNotMatch(rest, /uso-|SECRETO-(raro|fuente)/);
});

test("no se pierde lo que una página usa sin nombrarlo", async () => {
  const type3 = (stream) => ({ Type: "Font", Subtype: "Type3", CharProcs: { a: stream("/EnLetra Do") } });
  const pdf = await sharedPdf(["/Sin Do /Foto Do BT /T3 9 Tf (a) Tj ET", "/Sobra Do"], ({ add, stream, drawing, pages }) => {
    pages[0].node.set(PDFName.of("Annots"), add([add({ Type: "Annot", Subtype: "Stamp", Rect: [0, 0, 9, 9], AP: { N: drawing("/EnNota Do") } })]));
    return {
      // Un dibujo, una letra o una nota sin recursos propios usan los de la página.
      XObject: { Sin: drawing("/Hondo Do"), Hondo: drawing("uso-hondo"), EnLetra: drawing("uso-letra"), EnNota: drawing("uso-nota"), Sobra: drawing("sobra"), Foto: stream("0", { Type: "XObject", Subtype: "Image", ColorSpace: "Tinta" }) },
      ColorSpace: { DefaultRGB: ["Separation", "uso-defecto", "DeviceGray", null], Tinta: ["Separation", "uso-tinta", "DeviceGray", null] },
      Font: { T3: add(type3(stream)) },
    };
  });
  const [{ blob }] = await splitPdf(pdf, [[1]]);
  const content = await everythingIn(blob);
  for (const kept of ["hondo", "letra", "nota", "defecto", "tinta"]) assert.ok(content.includes(`uso-${kept}`), kept);
  assert.doesNotMatch(content, /sobra/);
});

test("un nombre con É o Ñ sin codificar conserva su recurso", async () => {
  // Bytes 80 a 9F: "Ñ" en UTF-8 es C3 91.
  const pdf = await sharedPdf(["/DISE\u00c3\u0091O Do", ""], ({ drawing }) => ({ XObject: { "DISE\u00c3\u0091O": drawing("uso-logo"), Dos: drawing("SECRETO") } }));
  const [{ blob }] = await splitPdf(pdf, [[1]]);
  const content = await everythingIn(blob);
  assert.match(content, /uso-logo/);
  assert.doesNotMatch(content, /SECRETO/);
});

test("unos recursos mal escritos no impiden dividir", async () => {
  const pdf = await sharedPdf(["0 0 9 9 re f %uso-primera", "/Dos Do"], ({ doc, drawing, pages: [first] }) => {
    first.node.set(PDFName.of("Resources"), doc.context.obj([]));
    return { XObject: { Dos: drawing("uso-segunda") } };
  });
  const parts = await splitPdf(pdf, [[1], [2]]);
  assert.match(await everythingIn(parts[0].blob), /uso-primera/);
  assert.match(await everythingIn(parts[1].blob), /uso-segunda/);
});

test("una página con un dibujo muy denso no agota la memoria", () => {
  const code = `
    import { PDFDocument, PDFName } from "@cantoo/pdf-lib";
    import { splitPdf } from "./src/scripts/pdf-edit.js";
    const doc = await PDFDocument.create();
    const [page] = [doc.addPage(), doc.addPage()];
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(new Uint8Array(12e6).fill(32))));
    await splitPdf(new File([await doc.save()], "plano.pdf"), [[1]]);`;
  const { status, stderr } = spawnSync(process.execPath, ["--max-old-space-size=128", "--input-type=module", "-e", code], { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  assert.equal(status, 0, stderr);
});

test("un dibujo al que le faltan recursos los toma de la página", async () => {
  const pdf = await sharedPdf(["/Marco Do", "/Dos Do /Repetido Do"], ({ drawing }) => {
    const own = { XObject: { Repetido: drawing("uso-propio") } };
    return {
      XObject: {
        Marco: drawing("/Hondo Do /Repetido Do", { Resources: { ProcSet: ["PDF"], ...own } }),
        Hondo: drawing("/Fondo Do", { Resources: {} }),
        Fondo: drawing("uso-fondo"),
        Repetido: drawing("SECRETO-mismo-nombre"),
        Dos: drawing("SECRETO-dibujo"),
      },
    };
  });
  const [{ blob }] = await splitPdf(pdf, [[1]]);
  const content = await everythingIn(blob);
  for (const kept of ["fondo", "propio"]) assert.ok(content.includes(`uso-${kept}`), kept);
  assert.doesNotMatch(content, /SECRETO/); // Lo que ya tiene en su lista no lo pide a la página.
});

test("la lista compartida no viaja con un icono, un aviso ni un contenido que la lleve", async () => {
  const pdf = await sharedPdf(["/Uno Do", "/Dos Do"], ({ doc, add, stream, drawing, shared, pages: [first] }) => {
    const icon = () => drawing("/Uno Do", { Resources: shared });
    const popup = add({ Type: "Annot", Subtype: "Popup", Rect: [0, 0, 9, 9], AP: { N: icon() } });
    const button = add({ Type: "Annot", Subtype: "Widget", Rect: [0, 0, 9, 9], MK: { I: icon(), RI: icon(), IX: icon() } });
    const comment = add({ Type: "Annot", Subtype: "Text", Rect: [0, 0, 9, 9], Popup: popup, RO: icon(), AP: { N: stream("/Uno Do", { Resources: shared }) } });
    first.node.set(PDFName.of("Annots"), doc.context.obj([button, comment]));
    first.node.set(PDFName.of("Contents"), doc.context.obj([stream("/Uno Do", { Resources: shared })]));
    return { XObject: { Uno: drawing("uso-uno"), Dos: drawing("SECRETO") } };
  });
  const [{ blob }] = await splitPdf(pdf, [[1]]);
  const content = await everythingIn(blob);
  assert.match(content, /uso-uno/);
  assert.doesNotMatch(content, /SECRETO/);
});

test("un catálogo que quedó de un PDF unido no arrastra sus marcadores", async () => {
  const pdf = await sharedPdf(["", ""], ({ doc, add, pages: [first] }) => {
    const catalog = add({ Type: "Catalog", Outlines: { First: { Title: note("SECRETO") } } });
    const sign = add({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [0, 0, 9, 9], V: { Type: "Sig", Name: note("uso-firma"), Reference: [{ Data: catalog }] } });
    first.node.set(PDFName.of("Annots"), doc.context.obj([sign]));
    return {};
  });
  const doc = await PDFDocument.load(await pdf.arrayBuffer());
  const [{ blob }] = await splitPdf(new File([await doc.save()], "x.pdf"), [[1]]);
  const content = await everythingIn(blob);
  assert.match(content, /uso-firma/);
  assert.doesNotMatch(content, /SECRETO/);
});

test("un contenido cortado se lee hasta donde alcance, y uno ilegible conserva sus recursos", async (context) => {
  const warn = context.mock.method(console, "warn", () => {});
  const build = async (change) => {
    const pdf = await sharedPdf(["", "/Dos Do"], ({ drawing }) => ({ XObject: { Uno: drawing("uso-uno"), Dos: drawing("SECRETO") } }));
    const doc = await PDFDocument.load(await pdf.arrayBuffer());
    const text = zlibSync(new TextEncoder().encode(`/Uno Do ${Array.from({ length: 300 }, (_, index) => `${index * 7919} 0 m `).join("")}`));
    doc.getPage(0).node.set(PDFName.of("Contents"), doc.context.register(change(doc.context, text)));
    const [{ blob }] = await splitPdf(new File([await doc.save()], "x.pdf"), [[1]]);
    return everythingIn(blob);
  };
  const cut = await build((pdfContext, text) => PDFRawStream.of(pdfContext.obj({ Filter: "FlateDecode" }), text.slice(0, -40)));
  const listed = await build((pdfContext, text) => PDFRawStream.of(pdfContext.obj({ Filter: ["FlateDecode"] }), text.slice(0, -40)));
  const plain = await build((pdfContext, text) => PDFRawStream.of(pdfContext.obj({ Filter: "FlateDecode", DecodeParms: { Predictor: 1 } }), text)); // 1: sin predictor.
  for (const content of [cut, listed, plain]) {
    assert.match(content, /uso-uno/);
    assert.doesNotMatch(content, /SECRETO/);
  }
  assert.equal(warn.mock.callCount(), 0);
  const unreadable = await build((pdfContext, text) => PDFRawStream.of(pdfContext.obj({ Filter: "FlateDecode", DecodeParms: { Predictor: 12 } }), text));
  assert.match(unreadable, /uso-uno/);
  assert.equal(warn.mock.callCount(), 1);
});

test("los campos, notas y enlaces de una página no traen los de las que se quitaron", async () => {
  const pdf = await sharedPdf(["", ""], ({ doc, add, drawing, pages: [first, second] }) => {
    const set = (page, key, value) => page.node.set(PDFName.of(key), doc.context.obj(value));
    const group = doc.context.nextRef();
    const option = (page, state) => add({ Type: "Annot", Subtype: "Widget", Parent: group, P: page.ref, Rect: [0, 0, 9, 9], AS: "Off", AP: { N: { [state]: drawing(state), Off: drawing("no") } } });
    const options = [option(first, "uso-opcion"), option(second, "SECRETO-opcion")];
    doc.context.assign(group, doc.context.obj({ FT: "Btn", Ff: 49152, T: note("uso-grupo"), V: "SECRETO-valor", Opt: [note("SECRETO-lista")], Kids: options }));
    const comment = add({ Type: "Annot", Subtype: "Text", Contents: note("SECRETO-nota"), Rect: [0, 0, 9, 9] });
    const tag = add({ Type: "StructElem", ActualText: note("SECRETO-etiqueta") });
    const article = add({ Type: "Thread", I: { Title: note("SECRETO-articulo") } });
    const bead = add({ Type: "Bead", T: article });
    const link = (action) => add({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 9, 9], ...action });
    const web = link({ A: { S: "URI", URI: note("https://uso-web.test") } });
    const reply = add({ Type: "Annot", Subtype: "Text", Contents: note("uso-respuesta"), IRT: comment, Rect: [0, 0, 9, 9] });
    set(first, "Annots", [options[0], reply, web, link({ Dest: [tag, "Fit"] }), link({ A: { S: "Hide", T: comment } }), link({ A: { S: "Thread", D: article, B: bead } }), link({ A: { S: "GoTo", D: [first.ref, "Fit"] } })]);
    set(second, "Annots", [options[1], comment]);
    set(first, "B", [bead]);
    set(first, "PieceInfo", { Otro: note("SECRETO-programa") });
    return {};
  });
  const [{ blob }] = await splitPdf(pdf, [[1]]);
  const content = await everythingIn(blob);
  assert.doesNotMatch(content, /SECRETO/);
  // Sin el nombre del grupo, algunos visores no dibujan el botón.
  for (const kept of ["opcion", "grupo", "respuesta", "web"]) assert.ok(content.includes(`uso-${kept}`), kept);
  const links = (await PDFDocument.load(await blob.arrayBuffer())).getPage(0).node.Annots();
  assert.equal(links.size(), 7);
  assert.ok(links.lookup(6).lookup(PDFName.of("A")).has(PDFName.of("D"))); // El destino que sí es una página se queda.
});

test("un campo repartido entre páginas conserva lo que se ve en la que queda", async () => {
  const pdf = await sharedPdf(["", ""], ({ doc, add, pages }) => {
    const names = [[], []];
    const field = (values, widgets) => {
      const group = doc.context.nextRef();
      const top = add({ T: note("persona") });
      const kids = widgets.map((extra, index) => add({ Type: "Annot", Subtype: "Widget", Parent: group, P: pages[index].ref, Rect: [0, 0, 9, 9], ...extra }));
      kids.forEach((kid, index) => names[index].push(kid));
      doc.context.assign(group, doc.context.obj({ Parent: top, Kids: kids, ...values }));
    };
    field({ FT: "Tx", T: note("nombre"), V: note("Ana"), MaxLen: 8, Ff: 1 << 24 }, [{}, {}]);
    field({ FT: "Ch", T: note("pais"), V: note("co"), Opt: [[note("co"), note("Colombia")]], Ff: 1 << 17 }, [{}, {}]);
    const states = (state) => ({ AP: { N: { [state]: add({}), Off: add({}) } } });
    field({ FT: "Btn", T: note("pago"), V: "uso", Ff: 1 << 15 }, [{ AS: "uso", ...states("uso") }, { AS: "Off", ...states("otra") }]);
    field({ FT: "Btn", T: note("plan"), V: "SECRETO", Ff: 1 << 15 }, [{ AS: "Off", ...states("propia") }, { AS: "SECRETO", ...states("SECRETO") }]);
    const radio = { FT: "Btn", Ff: 1 << 15 };
    field({ ...radio, V: "uso" }, [states("uso"), {}]); // Sin AS, Firefox marca la que diga el grupo.
    field({ ...radio, V: note("uso") }, [{ AS: "uso", ...states("uso") }, {}]);
    field({ ...radio, DV: "uso" }, [states("uso"), {}]);
    field({ FT: "Tx", DV: note("Ana") }, [{}, {}]);
    field({ FT: "Tx", V: note("Ana"), DV: note("SECRETO") }, [{}, {}]); // Con un valor escrito, el de fábrica no se ve.
    field({ FT: "Sig", V: { Type: "Sig", Name: note("SECRETO") } }, [{}, {}]);
    // Aquí no se ve; el valor solo se lee en la página que se quita.
    for (const unseen of [{ F: 2 }, { F: 32 }, { Rect: [5, 5, 5, 5] }]) field({ FT: "Tx", V: note("SECRETO") }, [unseen, {}]);
    pages.forEach(({ node }, index) => node.set(PDFName.of("Annots"), doc.context.obj(names[index])));
    return {};
  });
  // Dos veces la misma página: la segunda parte sale de un original ya recortado.
  for (const { blob } of await splitPdf(pdf, [[1], [1]])) {
    assert.doesNotMatch(await everythingIn(blob), /SECRETO/);
    const task = getDocument({ data: new Uint8Array(await blob.arrayBuffer()), verbosity: 0 });
    const fields = await (await (await task.promise).getPage(1)).getAnnotations(); // Lo que Firefox usa para dibujarlos.
    await task.destroy();
    assert.deepEqual(fields.slice(0, 4).map(({ fieldName }) => fieldName), ["persona.nombre", "persona.pais", "persona.pago", "persona.plan"]);
    const [text, list, on, off] = fields;
    assert.deepEqual([text.fieldValue, text.maxLen, text.comb], ["Ana", 8, true]);
    assert.deepEqual([list.fieldValue, list.options.map(({ displayValue }) => displayValue)], [["co"], ["Colombia"]]);
    assert.equal(on.fieldValue, on.buttonValue);
    assert.notEqual(off.fieldValue, off.buttonValue);
    for (const radio of fields.slice(4, 7)) assert.deepEqual([radio.buttonValue, radio.fieldValue], ["uso", "uso"]);
    for (const text of fields.slice(7, 9)) assert.equal(text.fieldValue, "Ana");
    const signature = (await PDFDocument.load(await blob.arrayBuffer())).getPage(0).node.Annots().lookup(9);
    assert.equal(String(signature.lookup(PDFName.of("Parent")).lookup(PDFName.of("V")).get(PDFName.of("Type"))), "/Sig"); // Sin valor, algunos visores no la dibujan.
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

test("cada imagen ocupa la hoja elegida o una de su mismo tamaño", async () => {
  const pageOf = async (...settings) => {
    const { width, height } = (await PDFDocument.load(await (await imagesToPdf([new File([PNG], "a.png", { type: "image/png" })], ...settings)).arrayBuffer())).getPage(0).getSize();
    return [width, height];
  };
  assert.deepEqual(await pageOf(), [841.89, 595.28]); // Es más ancha que alta.
  assert.deepEqual(await pageOf({ size: "letter" }), [792, 612]);
  assert.deepEqual(await pageOf({ size: "image" }), [2, 1]);
});

// PNG de 2 × 1.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEEGAABJwL+sPoLOwAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0)).buffer;
const times = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];

/** Dónde ve pdf.js el texto y la imagen: en fracciones de la página, desde arriba a la izquierda. */
async function seenMarks(blob) {
  const pdf = await getDocument({ data: new Uint8Array(await blob.arrayBuffer()), verbosity: 0 }).promise;
  const page = await pdf.getPage(1);
  const { transform, width, height } = page.getViewport({ scale: 1 });
  const share = ([x, y]) => [x / width, y / height];
  const { items } = await page.getTextContent();
  const [a, b, , , e, f] = times(transform, items[0].transform);
  const { fnArray, argsArray } = await page.getOperatorList();
  let matrix = transform;
  const stack = [];
  let image;
  fnArray.forEach((fn, index) => {
    if (fn === OPS.save) stack.push(matrix);
    if (fn === OPS.restore) matrix = stack.pop();
    if (fn === OPS.transform) matrix = times(matrix, argsArray[index]);
    if (fn === OPS.paintImageXObject) image = matrix;
  });
  const corner = (x, y) => share([image[0] * x + image[2] * y + image[4], image[1] * x + image[3] * y + image[5]]);
  return { text: items[0].str, start: share([e, f]), upright: a > 0 && Math.abs(b) < 1e-6, size: a / Math.min(width, height), topLeft: corner(0, 1), bottomRight: corner(1, 0), width, height };
}

test("firmas y textos quedan donde se ven, aunque la página esté girada o recortada", async () => {
  const near = (actual, expected, label) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-3, `${label}: ${actual} en vez de ${expected}`));
  const crops = { sin: null, dentro: [50, 100, 400, 500], "más grande que la página": [-40, -30, 900, 900] };
  for (const turn of [0, 90, 180, 270, -90]) {
    for (const [name, crop] of Object.entries(crops)) {
      const doc = await PDFDocument.create();
      const page = doc.addPage([600, 800]);
      page.setRotation(degrees(turn));
      if (crop) page.setCropBox(...crop);
      const marks = [
        { page: 1, kind: "sign", png: PNG, x: 0.3, y: 0.6, width: 0.2 },
        { page: 1, kind: "text", text: "Año €", x: 0.1, y: 0.2, size: 0.03, color: "blue" },
      ];
      const result = await stampPdf(new File([await doc.save()], "carta.pdf"), { marks });
      const seen = await seenMarks(result.blob);
      const label = `giro ${turn}, recorte ${name}`;
      assert.equal(result.name, "carta-firmado.pdf");
      assert.equal(seen.text, "Año €");
      assert.ok(seen.upright, label);
      near([seen.size], [0.03], label);
      near(seen.start, [0.1, 0.2 + (0.03 * BASELINE * Math.min(seen.width, seen.height)) / seen.height], label);
      near(seen.topLeft, [0.3, 0.6], label);
      near(seen.bottomRight, [0.5, 0.6 + (0.1 * seen.width) / seen.height], label);
    }
  }
});

test("cada letra que se da por buena existe en la fuente del PDF", async () => {
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  let accepted = 0;
  for (let code = 0x20; code <= 0xffff; code++) {
    const char = String.fromCharCode(code);
    if (!fitsStandardFont(char)) continue;
    accepted++;
    assert.doesNotThrow(() => font.encodeText(char), `U+${code.toString(16)}`);
  }
  assert.ok(accepted > 200);
  assert.ok(fitsStandardFont("María Ñúñez, 20 €"));
  assert.ok(!fitsStandardFont("Привет") && !fitsStandardFont("a\nb") && !fitsStandardFont("🙂"));
});

test("firmar avisa si el PDF ya tenía una firma digital", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]);
  const marks = [{ page: 1, kind: "text", text: "Hola", x: 0, y: 0, size: 0.05, color: "black" }];
  const plain = await stampPdf(new File([await doc.save()], "a.pdf"), { marks });
  assert.equal(plain.note, undefined);
  assert.equal(plain.name, "a-con-texto.pdf");
  doc.context.register(doc.context.obj({ FT: "Sig", V: doc.context.register(doc.context.obj({ Type: "Sig" })) }));
  assert.equal((await stampPdf(new File([await doc.save()], "a.pdf"), { marks })).note, t.signatureLost);
});

test("de lo dibujado se toma solo la parte con tinta", () => {
  const pixels = new Uint8ClampedArray(5 * 4 * 4);
  pixels[(1 * 5 + 2) * 4 + 3] = 255;
  pixels[(2 * 5 + 3) * 4 + 3] = 10;
  assert.deepEqual(inkBox(pixels, 5, 4), { x: 2, y: 1, width: 2, height: 2 });
  assert.equal(inkBox(new Uint8ClampedArray(16), 2, 2), null);
});

test("un campo que queda debajo de una firma pasa a la página; los demás se pueden seguir llenando", async () => {
  for (const turn of [0, 90, 180, 270]) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 600]);
    page.setRotation(degrees(turn));
    const form = doc.getForm();
    const name = form.createTextField("datos.nombre");
    name.addToPage(page, { x: 0, y: 0, width: 400, height: 300 });
    name.setText("Ana");
    const check = form.createCheckBox("acepto");
    check.addToPage(page, { x: 0, y: 300, width: 400, height: 100 });
    check.check();
    form.createTextField("datos.libre").addToPage(page, { x: 0, y: 500, width: 400, height: 100 });
    // En el centro de la hoja, con cualquier giro: toca el nombre y la casilla, y no el campo libre.
    const marks = [{ page: 1, kind: "sign", png: PNG, x: 0.45, y: 0.48, width: 0.1 }];
    const { blob } = await stampPdf(new File([await doc.save()], "a.pdf"), { marks });
    const saved = await PDFDocument.load(await blob.arrayBuffer());
    assert.deepEqual(saved.getForm().getFields().map((field) => field.getName()), ["datos.libre"], `giro ${turn}`);
    assert.equal(saved.getPage(0).node.Annots().size(), 1);
    const pdf = await getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    const { fnArray, argsArray } = await (await pdf.getPage(1)).getOperatorList();
    const value = fnArray.findIndex((fn, index) => fn === OPS.showText && argsArray[index][0].map((glyph) => glyph.unicode ?? "").join("") === "Ana");
    assert.ok(value >= 0, "lo que decía el campo se sigue viendo");
    assert.ok(fnArray.indexOf(OPS.paintImageXObject) > value, "la firma queda encima");
  }
});

test("solo la foto de una firma se multiplica con la página", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const file = new File([await doc.save()], "a.pdf");
  const mark = { page: 1, kind: "sign", png: PNG, x: 0.3, y: 0.6, width: 0.2 };
  const blends = async (extra) => {
    const { blob } = await stampPdf(file, { marks: [{ ...mark, ...extra }] });
    const { context } = await PDFDocument.load(await blob.arrayBuffer());
    return context.enumerateIndirectObjects().some(([, object]) => String(object).includes("/BM /Multiply"));
  };
  assert.deepEqual([await blends({ photo: true }), await blends({ photo: false })], [true, false]);
});
