// Dibujo de los campos de un formulario que pdf.js guarda sin él o con letras que faltan. Varios lectores los mostrarían vacíos o con otros signos. Corre dentro del worker de pdf-lib.
import {
  PDFBool,
  PDFCheckBox,
  PDFDict,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFOptionList,
  PDFStream,
  PDFString,
  PDFTextField,
  StandardFonts,
  adjustDimsForRotation,
  decodePDFRawStream,
  defaultDropdownAppearanceProvider,
  defaultOptionListAppearanceProvider,
  defaultTextFieldAppearanceProvider,
  degrees,
  drawImage,
  reduceRotation,
} from "@cantoo/pdf-lib";
import { BASELINE, LINE_HEIGHT, fitsStandardFont } from "./marks.js";

const NEED_APPEARANCES = PDFName.of("NeedAppearances");
const DEFAULT_LOOK = PDFName.of("DA");
const OFF = PDFName.of("Off");
const PIXELS_PER_POINT = 4;
const MAX_SIDE = 4000;
const PADDING = 2;

/** ¿El PDF pide que cada lector dibuje los campos por su cuenta? */
export const leavesFieldsToReader = (doc) => doc.catalog.getAcroForm()?.dict.lookup(NEED_APPEARANCES) === PDFBool.True;

const sizeIn = (look) => Number(look?.match(/([\d.]+)\s+Tf/)?.[1]) || 0; // 0: tamaño automático

/** Texto que muestra un campo: una contraseña, con asteriscos. En una lista se guarda la clave de la opción y se muestra su nombre. */
function shownText(field) {
  if (field instanceof PDFTextField) {
    const value = field.acroField.V();
    const text = value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : "";
    return [field.isPassword() ? "*".repeat(text.length) : text];
  }
  const options = field.acroField.getOptions().map(({ value, display }) => [value.decodeText(), display.decodeText()]);
  return field.acroField.getValues().map((chosen) => options.find(([value]) => value === chosen.decodeText())?.[1] ?? chosen.decodeText());
}

/** Parte un texto en líneas que quepan en ese ancho. */
function wrap(text, width, measure) {
  const words = new Intl.Segmenter(undefined, { granularity: "word" }); // El chino y el japonés no separan las palabras con espacios.
  return text.split(/\r\n?|\n/).flatMap((paragraph) => {
    const lines = [""];
    for (const { segment } of words.segment(paragraph)) {
      if (lines.at(-1) && measure(lines.at(-1) + segment.trimEnd()) > width) lines.push("");
      lines[lines.length - 1] += segment;
    }
    return lines;
  });
}

/** El texto como imagen, con las letras del equipo: pdf-lib solo trae fuentes con el alfabeto latino. */
async function textPicture(text, { width, height, look = "", multiline, cells, align = 0 }) {
  const scale = Math.min(PIXELS_PER_POINT, MAX_SIDE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(width * scale)), Math.max(1, Math.ceil(height * scale)));
  const context = canvas.getContext("2d");
  const room = width - PADDING * 2;
  const setSize = (points) => (context.font = `${points}px Arial, Helvetica, sans-serif`);
  let size = sizeIn(look);
  const automatic = !size;
  if (automatic) size = multiline ? 12 : Math.max(4, height * 0.7);
  setSize(size);
  const split = () => (multiline ? wrap(text, room, (line) => context.measureText(line).width) : [text.replace(/\s+/g, " ")]);
  let lines = split();
  while (automatic && size > 4 && (lines.length * size * LINE_HEIGHT > height || (!cells && lines.some((line) => context.measureText(line).width > room)))) {
    setSize((size -= 0.5));
    lines = split();
  }
  context.scale(scale, scale);
  setSize(size); // Cambiar la escala no cambia la letra, pero medir con ella sí debe hacerse en puntos.
  const color = look.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/)?.slice(1) ?? Array(3).fill(look.match(/([\d.]+)\s+g\b/)?.[1] ?? 0);
  context.fillStyle = `rgb(${color.map((value) => Math.round(value * 255)).join(" ")})`;
  const top = multiline ? PADDING : (height - size * LINE_HEIGHT) / 2;
  if (cells) {
    context.textAlign = "center";
    [...text].forEach((letter, index) => context.fillText(letter, ((index + 0.5) * width) / cells, top + size * BASELINE));
  } else {
    context.textAlign = ["left", "center", "right"][align] ?? "left";
    const x = [PADDING, width / 2, width - PADDING][align] ?? PADDING;
    lines.forEach((line, index) => context.fillText(line, x, top + size * (BASELINE + index * LINE_HEIGHT), room)); // Lo que no cabe se estrecha.
  }
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}

async function drawWidget(doc, font, field, widget) {
  if (field instanceof PDFCheckBox) {
    const state = widget.getAppearanceState();
    return field.updateWidgetAppearance(widget, state && state !== OFF ? state : PDFName.of("Yes"));
  }
  const lines = shownText(field);
  const isList = field instanceof PDFOptionList;
  const fits = [...lines, ...(isList ? field.getOptions() : [])].every((text) => fitsStandardFont(text.replace(/[\r\n\t]/g, " ")));
  const owners = [widget.dict, field.acroField.dict];
  const looks = owners.map((dict) => dict.get(DEFAULT_LOOK));
  const look = widget.getDefaultAppearance() ?? field.acroField.getDefaultAppearance() ?? doc.catalog.getAcroForm()?.dict.lookup(DEFAULT_LOOK)?.decodeText();
  // pdf-lib dibuja una lista desde su primera opción: si la elegida no cabe, se empieza por ella.
  const options = () => {
    const names = field.getOptions();
    const chosen = names.indexOf(lines[0]);
    const room = widget.getRectangle().height / (font.heightAtSize(sizeIn(look) || 4) * 1.2); // Con tamaño automático, pdf-lib achica la letra hasta 4 puntos, más o menos.
    return isList && chosen + 1 > room ? names.slice(chosen) : names;
  };
  // pdf-lib no lee los campos con formato enriquecido y muestra la clave de una opción en vez de su nombre: se le da el texto ya leído.
  const shown = Object.create(field, {
    getText: { value: () => (fits ? lines[0] : "") },
    getSelected: { value: () => (fits ? lines : []) },
    getOptions: { value: () => (fits ? options() : []) },
  });
  const provider = field instanceof PDFTextField ? defaultTextFieldAppearanceProvider : isList ? defaultOptionListAppearanceProvider : defaultDropdownAppearanceProvider;
  const operators = provider(shown, widget, font);
  // Al dibujar, pdf-lib cambia la letra del campo y fija su tamaño automático: quien lo siga editando debe encontrarlo como estaba.
  owners.forEach((dict, index) => (looks[index] ? dict.set(DEFAULT_LOOK, looks[index]) : dict.delete(DEFAULT_LOOK)));
  if (fits) return field.updateWidgetAppearanceWithFont(widget, font, { normal: operators });

  const { width, height } = adjustDimsForRotation(widget.getRectangle(), reduceRotation(widget.getAppearanceCharacteristics()?.getRotation()));
  const isText = field instanceof PDFTextField;
  const picture = await textPicture(lines.join("\n"), {
    width,
    height,
    look,
    multiline: isList || (isText && field.isMultiline()),
    cells: isText && field.isCombed() ? field.getMaxLength() : 0,
    align: isText ? field.getAlignment() : 0,
  });
  const image = await doc.embedPng(picture);
  const flat = { rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) };
  field.updateWidgetAppearanceWithFont(widget, font, { normal: [...operators, ...drawImage("Text", { x: 0, y: 0, width, height, ...flat })] });
  widget.getAppearances().normal.dict.lookup(PDFName.of("Resources")).set(PDFName.of("XObject"), doc.context.obj({ Text: image.ref }));
}

/** Fuentes con las que está dibujado un campo, con undefined donde falta una: cada lector pondría otra y puede perder letras como la ñ. null si no tiene dibujo. */
function fontsOf(widget) {
  const drawing = widget.getAppearances()?.normal;
  if (!(drawing instanceof PDFStream)) return null;
  const resources = drawing.dict.lookupMaybe(PDFName.of("Resources"), PDFDict);
  if (!resources) return []; // Usa los de la página.
  const fonts = resources.lookupMaybe(PDFName.of("Font"), PDFDict);
  const operators = new TextDecoder("latin1").decode(decodePDFRawStream(drawing).decode());
  return [...operators.matchAll(/\/(\S+)\s+[-\d.]+\s+Tf/g)].map(([, name]) => fonts?.lookupMaybe(PDFName.of(name), PDFDict));
}

/** Una fuente recortada (ABCDEF+Nombre) trae solo las letras que el PDF ya usaba. De las compuestas (Type0), pdf.js sí avisa si falta una. */
const isSubset = (font) => /^\/[A-Z]{6}\+/.test(String(font.get(PDFName.of("BaseFont")))) && font.get(PDFName.of("Subtype")) !== PDFName.of("Type0");
/** En las listas, pdf.js escribe mal los signos que no están en Latin-1, como el euro o las comillas curvas. */
const hasOddOption = (field) => field instanceof PDFOptionList && field.getOptions().some((option) => /[^\x20-\x7e\xa0-\xff]/.test(option));

/** Los campos que no están bien dibujados o, con `all`, todos los que tienen algo. De los que ya venían en el PDF (no están en `written`) solo se rehace el dibujo que falta. */
export function undrawnFields(doc, { all = false, written = [] } = {}) {
  if (!doc.catalog.getAcroForm()) return [];
  const ids = new Set(written);
  const isWritten = new Set();
  for (const [{ objectNumber, generationNumber }, object] of doc.context.enumerateIndirectObjects()) {
    if (ids.has(`${objectNumber}R${generationNumber || ""}`)) isWritten.add(object); // Así nombra pdf.js los campos.
  }
  const needsDrawing = ({ field, widget }) => {
    if (field instanceof PDFCheckBox) return !widget.getAppearances() && (all || (widget.getAppearanceState() ?? OFF) !== OFF);
    if (!(field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList) || !shownText(field).some(Boolean)) return false;
    const fonts = fontsOf(widget);
    return all || !fonts?.every(Boolean) || (isWritten.has(widget.dict) && (fonts.some(isSubset) || hasOddOption(field)));
  };
  return doc
    .getForm()
    .getFields()
    .flatMap((field) => field.acroField.getWidgets().map((widget) => ({ field, widget })))
    .filter(needsDrawing);
}

export async function drawAll(doc, undrawn) {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const { field, widget } of undrawn) await drawWidget(doc, font, field, widget);
  doc.catalog.getAcroForm().dict.delete(NEED_APPEARANCES); // Ya están dibujados: rehacerlos con una fuente sin esas letras los dejaría vacíos.
}
