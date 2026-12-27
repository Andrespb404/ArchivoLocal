import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFBool, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { drawFields } from "../src/scripts/pdf-edit.js";
import { t } from "../src/scripts/messages.js";

const NEED_APPEARANCES = PDFName.of("NeedAppearances");
const DEFAULT_LOOK = PDFName.of("DA");
const asFile = (bytes) => new File([bytes], "ficha.pdf", { type: "application/pdf" });
const open = (bytes) => getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;

/** Formulario con dos campos de texto y una lista. `prepare` lo cambia antes de guardarlo. */
async function sampleForm(prepare = () => {}, restrictions = null) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const form = doc.getForm();
  form.createTextField("nombre").addToPage(page, { x: 20, y: 300, width: 200, height: 20 });
  form.createTextField("ciudad").addToPage(page, { x: 20, y: 250, width: 200, height: 20 });
  const country = form.createDropdown("pais");
  country.setOptions(["Colombia", "México"]);
  country.addToPage(page, { x: 20, y: 200, width: 200, height: 20 });
  for (const field of form.getFields()) field.acroField.dict.set(DEFAULT_LOOK, PDFString.of("0 g /Helvetica 0 Tf"));
  prepare(doc, form);
  const bytes = await doc.save({ updateFieldAppearances: false });
  if (!restrictions) return bytes;
  const locked = await PDFDocument.load(bytes);
  locked.encrypt(restrictions);
  return locked.save({ updateFieldAppearances: false });
}

/** Escribe como la página (pdf.js) y devuelve los bytes que él guarda. */
async function typeIn(bytes, values) {
  const pdf = await open(bytes);
  const fields = await pdf.getFieldObjects();
  for (const [name, value] of Object.entries(values)) for (const { id } of fields.get(name)) pdf.annotationStorage.setValue(id, { value });
  return pdf.saveDocument();
}

const fieldOf = (doc, name) => doc.getForm().getField(name).acroField;
const drawingOf = (doc, name) => fieldOf(doc, name).getWidgets()[0].getAppearances()?.normal;
const fontsOf = (drawing) => drawing.dict.lookup(PDFName.of("Resources"), PDFDict).lookupMaybe(PDFName.of("Font"), PDFDict);

test("lo que pdf.js ya dibujó se entrega tal cual, y se puede volver a leer", async () => {
  const original = asFile(await sampleForm());
  const typed = asFile(await typeIn(await original.arrayBuffer(), { nombre: "Peña Ángel", pais: "México" }));
  const result = await drawFields(typed, original);
  assert.equal(result.name, "ficha-rellenado.pdf");
  assert.equal(result.note, undefined);
  assert.equal(result.blob, typed);
  const saved = await PDFDocument.load(await result.blob.arrayBuffer());
  assert.equal(saved.getForm().getTextField("nombre").getText(), "Peña Ángel");
  assert.deepEqual(saved.getForm().getDropdown("pais").getSelected(), ["México"]);
});

test("un PDF que deja el dibujo a cada lector queda dibujado, también en los campos que ya venían escritos", async () => {
  const original = asFile(
    await sampleForm((doc, form) => {
      doc.catalog.getAcroForm().dict.set(NEED_APPEARANCES, PDFBool.True);
      form.getField("ciudad").acroField.dict.set(PDFName.of("V"), PDFString.of("Cali"));
    }),
  );
  const typed = asFile(await typeIn(await original.arrayBuffer(), { nombre: "Ana" }));
  const { blob } = await drawFields(typed, original);
  const doc = await PDFDocument.load(await blob.arrayBuffer());
  assert.equal(doc.catalog.getAcroForm().dict.has(NEED_APPEARANCES), false);
  for (const name of ["nombre", "ciudad"]) assert.ok(fontsOf(drawingOf(doc, name)).keys().length, name);
  // La letra y el tamaño automático del campo se quedan como estaban, para quien lo siga editando.
  assert.equal(fieldOf(doc, "nombre").dict.lookup(DEFAULT_LOOK).decodeText(), "0 g /Helvetica 0 Tf");
});

test("si el PDF no trae la fuente de un campo, se dibuja con una que sí tiene la ñ", async () => {
  const original = asFile(await sampleForm((doc) => doc.catalog.getAcroForm().dict.delete(PDFName.of("DR"))));
  // Sin la fuente en el formulario ni en el dibujo anterior del campo, pdf.js la nombra pero no la incluye.
  const bare = await PDFDocument.load(await original.arrayBuffer());
  for (const { ref } of bare.getForm().getFields()) {
    const dict = bare.context.lookup(ref, PDFDict);
    for (const kid of dict.lookup(PDFName.of("Kids"))?.asArray() ?? []) (kid instanceof PDFRef ? bare.context.lookup(kid, PDFDict) : kid).delete(PDFName.of("AP"));
    dict.delete(PDFName.of("AP"));
  }
  const file = asFile(await bare.save({ updateFieldAppearances: false }));
  const typed = asFile(await typeIn(await file.arrayBuffer(), { nombre: "Ñandú" }));
  const { blob, note } = await drawFields(typed, file);
  assert.equal(note, undefined);
  const drawing = drawingOf(await PDFDocument.load(await blob.arrayBuffer()), "nombre");
  assert.ok(fontsOf(drawing)?.keys().length);
});

test("un PDF con restricciones se entrega con ellas y, si falta el dibujo, con un aviso", async () => {
  const restricted = (prepare) => sampleForm(prepare, { ownerPassword: "clave", userPassword: "", permissions: { fillingForms: true } });
  const plain = asFile(await restricted());
  const typed = asFile(await typeIn(await plain.arrayBuffer(), { nombre: "Ana" }));
  assert.equal((await drawFields(typed, plain)).note, undefined);

  const reader = asFile(await restricted((doc) => doc.catalog.getAcroForm().dict.set(NEED_APPEARANCES, PDFBool.True)));
  const undrawn = asFile(await typeIn(await reader.arrayBuffer(), { nombre: "Ana" }));
  const result = await drawFields(undrawn, reader);
  assert.equal(result.note, t.fieldsUndrawn);
  assert.equal(result.blob, undrawn);
  assert.notEqual(await (await open(await result.blob.arrayBuffer())).getPermissions(), null);
});

test("si no se puede dibujar, lo escrito se entrega igual", async (context) => {
  context.mock.method(console, "error", () => {});
  const broken = asFile("esto no es un PDF");
  assert.deepEqual(await drawFields(broken, broken), { name: "ficha-rellenado.pdf", blob: broken, note: t.fieldsUndrawn });
});
