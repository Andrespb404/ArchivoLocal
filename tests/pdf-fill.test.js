import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFBool, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, decodePDFRawStream } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { prepareField, saveValues } from "../src/scripts/form-values.js";
import { drawFields, unansweredFields } from "../src/scripts/pdf-edit.js";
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

const NAME = { x: 20, y: 300, width: 200, height: 20 };
const Tf = "0 g /Helvetica 12 Tf";

/** Un formulario de una página que arma `build`. */
async function formWith(build) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  await build(doc.getForm(), page, doc);
  return asFile(await doc.save({ updateFieldAppearances: false }));
}

/** Rellena como la herramienta, menos el worker. `values`: { campo: valor }, o una lista con el valor de cada una de sus casillas. */
async function fill(file, values) {
  const opened = async (source) => open(await source.arrayBuffer());
  const pdf = await opened(file);
  const fields = await pdf.getFieldObjects();
  const entries = Object.entries(values).flatMap(([name, value]) => fields.get(name).filter(({ page }) => page >= 0).map(({ id }, index) => [id, { value: Array.isArray(value) ? value[index] : value }]));
  await pdf.loadingTask.destroy();
  const { filled, written } = await saveValues(file, new Map(entries), { open: opened, unanswered: (ids) => unansweredFields(file, ids) });
  const { blob, note } = await drawFields(filled, file, written);
  assert.equal(note, undefined);
  return PDFDocument.load(await blob.arrayBuffer());
}

/** Lo que se lee en el dibujo de un campo. pdf-lib escribe el texto en hexadecimal; pdf.js, tal cual. */
function textIn(doc, name) {
  const operators = new TextDecoder("latin1").decode(decodePDFRawStream(drawingOf(doc, name)).decode());
  return [...operators.matchAll(/<([0-9A-F]+)>\s*Tj/gi)].map(([, hex]) => new TextDecoder("windows-1252").decode(Buffer.from(hex, "hex"))).join("|");
}

test("una contraseña no queda a la vista en el dibujo de su campo", async () => {
  const file = await formWith((form, page, doc) => {
    const field = form.createTextField("clave");
    field.enablePassword();
    field.addToPage(page, NAME);
    doc.catalog.getAcroForm().dict.set(NEED_APPEARANCES, PDFBool.True);
  });
  assert.equal(textIn(await fill(file, { clave: "Secreta" }), "clave"), "*******");
});

/** Una pregunta con dos casillas del mismo nombre, «Si» y «No», con la primera marcada. */
const yesOrNo = () =>
  formWith((form, page, doc) => {
    const question = form.createCheckBox("estado");
    ["Si", "No"].forEach((option, index) => {
      question.addToPage(page, { x: 20 + index * 60, y: 300, width: 16, height: 16 });
      const widget = question.acroField.getWidgets()[index];
      const drawings = widget.getAppearances().normal;
      widget.dict.set(PDFName.of("AP"), doc.context.obj({ N: { [option]: drawings.get(PDFName.of("Yes")), Off: drawings.get(PDFName.of("Off")) } }));
      widget.setAppearanceState(PDFName.of(index ? "Off" : "Si"));
    });
    question.acroField.dict.set(PDFName.of("V"), PDFName.of("Si"));
  });

test("al cambiar de «Si» a «No» en una pregunta con dos casillas, se guarda la nueva respuesta", async () => {
  const field = fieldOf(await fill(await yesOrNo(), { estado: [false, true] }), "estado");
  assert.equal(String(field.dict.get(PDFName.of("V"))), "/No");
  assert.deepEqual(field.getWidgets().map((widget) => String(widget.getAppearanceState())), ["/Off", "/No"]);
});

test("lo que el formulario propone y se ve en pantalla también se guarda", async () => {
  const file = await formWith((form, page) => {
    form.createTextField("nombre").addToPage(page, NAME);
    const country = form.createTextField("pais");
    country.addToPage(page, { ...NAME, y: 250 });
    country.acroField.dict.set(PDFName.of("DV"), PDFString.of("Colombia"));
  });
  const doc = await fill(file, { nombre: "Ana" });
  assert.equal(doc.getForm().getTextField("pais").getText(), "Colombia");
});

test("lo que ya venía escrito igual a la propuesta conserva su dibujo, y una pregunta sin dibujo, su opción marcada", async () => {
  const file = await formWith((form, page) => {
    form.createTextField("nombre").addToPage(page, NAME);
    const total = form.createTextField("total");
    total.setText("$1,500.00");
    total.addToPage(page, { ...NAME, y: 250 });
    total.updateAppearances(form.getDefaultFont());
    const country = form.createDropdown("moneda");
    country.setOptions(["COP", "Pesos (COP)"]);
    country.select("Pesos (COP)");
    country.addToPage(page, { ...NAME, y: 200 });
    country.updateAppearances(form.getDefaultFont());
    for (const [name, value] of [["total", "1500"], ["moneda", "COP"]]) for (const key of ["V", "DV"]) form.getField(name).acroField.dict.set(PDFName.of(key), PDFString.of(value));
    const sex = form.createRadioGroup("sexo");
    ["F", "M"].forEach((option, index) => sex.addOptionToPage(option, page, { x: 20 + index * 60, y: 150, width: 16, height: 16 }));
    sex.select("M");
    sex.acroField.dict.set(PDFName.of("DV"), sex.acroField.dict.get(PDFName.of("V")));
    sex.acroField.dict.delete(PDFName.of("V"));
    for (const widget of sex.acroField.getWidgets()) widget.dict.delete(PDFName.of("AP"));
  });
  const before = await PDFDocument.load(await file.arrayBuffer());
  const doc = await fill(file, { nombre: "Ana" });
  assert.equal(doc.getForm().getTextField("nombre").getText(), "Ana");
  assert.equal(textIn(doc, "total"), "$1,500.00");
  assert.equal(textIn(doc, "moneda"), "Pesos (COP)");
  const states = (source) => fieldOf(source, "sexo").getWidgets().map((widget) => String(widget.getAppearanceState()));
  assert.deepEqual(states(doc), states(before));
});

test("con una fuente recortada, lo escrito se dibuja con otra que tiene todas las letras", async () => {
  const file = await formWith((form, page) => {
    const field = form.createTextField("nombre");
    field.addToPage(page, NAME);
    const cropped = field.doc.context.register(field.doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "ABCDEF+Helvetica", Encoding: "WinAnsiEncoding" }));
    field.doc.catalog.getAcroForm().dict.set(PDFName.of("DR"), field.doc.context.obj({ Font: { Corta: cropped } }));
    field.acroField.dict.set(DEFAULT_LOOK, PDFString.of("0 g /Corta 12 Tf"));
  });
  const doc = await fill(file, { nombre: "Zúñiga" });
  assert.equal(textIn(doc, "nombre"), "Zúñiga");
  const fonts = fontsOf(drawingOf(doc, "nombre"));
  for (const [name] of fonts.entries()) assert.equal(String(fonts.lookup(name, PDFDict).get(PDFName.of("BaseFont"))), "/Helvetica");
});

test("una casilla que no trae dibujo queda marcada a la vista", async () => {
  const file = await formWith((form, page) => {
    const field = form.createCheckBox("acepto");
    field.addToPage(page, { ...NAME, width: 16, height: 16 });
    field.acroField.getWidgets()[0].dict.delete(PDFName.of("AP"));
  });
  const doc = await fill(file, { acepto: true });
  const [widget] = fieldOf(doc, "acepto").getWidgets();
  assert.ok(widget.getAppearances().normal.has(widget.getAppearanceState()));
  assert.equal(doc.getForm().getCheckBox("acepto").isChecked(), true);
});

const listWith = (options, look = Tf) =>
  formWith((form, page) => {
    const field = form.createOptionList("plan");
    field.setOptions(options);
    field.addToPage(page, { ...NAME, height: 60 });
    field.acroField.dict.set(DEFAULT_LOOK, PDFString.of(look));
  });

test("una lista con signos como el euro los muestra bien", async () => {
  const doc = await fill(await listWith(["Básico: 10 €", "“Familiar”"]), { plan: "“Familiar”" });
  assert.match(textIn(doc, "plan"), /€/);
  assert.match(textIn(doc, "plan"), /“Familiar”/);
});

test("en una lista larga se ve la opción elegida", async () => {
  const options = Array.from({ length: 20 }, (_, index) => `Opción € ${index + 1}`);
  for (const look of [Tf, "0 g /Helvetica 0 Tf"]) {
    const doc = await fill(await listWith(options, look), { plan: options[17] });
    assert.equal(textIn(doc, "plan").split("|")[0], options[17], look);
  }
});

test("al volver a una página, un campo muestra lo recién escrito y una lista, la respuesta que no está entre sus opciones", () => {
  const settings = { storage: new Map([["1R", { value: "Nuevo" }]]), boxes: new Map([["3R", {}]]), computed: ["3R"] };
  assert.equal(prepareField({ id: "1R", textContent: ["Viejo"] }, settings).textContent, null);
  assert.deepEqual(prepareField({ id: "2R", textContent: ["Viejo"] }, settings).textContent, ["Viejo"]);
  const list = prepareField({ id: "4R", combo: true, fieldValue: ["Perú"], options: [{ exportValue: "Chile", displayValue: "Chile" }] }, settings);
  assert.deepEqual(list.options.map(({ displayValue }) => displayValue), ["Perú", "Chile"]);
  assert.equal(prepareField({ id: "3R", readOnly: true }, settings).readOnly, false);
  assert.equal(settings.boxes.size, 0);
  assert.equal(prepareField({ id: "5R", radioButton: true, buttonValue: null }, settings).readOnly, true);
  assert.equal(prepareField({ id: "6R", password: true }, settings).readOnly, true); // Se perdería o quedaría a la vista
});
