// Dibujo de los campos de un formulario que pdf.js guarda sin él, o con una fuente que falta: los de letras que su fuente no tiene, los de un PDF que se lo deja a cada lector y los de uno que no trae la fuente.
// Así, varios lectores los muestran vacíos o sin algunas letras. Corre dentro del worker de pdf-lib.
import {
  PDFBool,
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
const PIXELS_PER_POINT = 4;
const MAX_SIDE = 4000;
const PADDING = 2;

/** ¿El PDF pide que cada lector dibuje los campos por su cuenta? */
export const leavesFieldsToReader = (doc) => doc.catalog.getAcroForm()?.dict.lookup(NEED_APPEARANCES) === PDFBool.True;

/** Texto que muestra un campo. En una lista se guarda la clave de la opción y se muestra su nombre. */
function shownText(field) {
  if (field instanceof PDFTextField) {
    const value = field.acroField.V();
    return value instanceof PDFString || value instanceof PDFHexString ? [value.decodeText()] : [];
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
  let size = Number(look.match(/([\d.]+)\s+Tf/)?.[1]);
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
  const lines = shownText(field);
  const isList = field instanceof PDFOptionList;
  const fits = [...lines, ...(isList ? field.getOptions() : [])].every((text) => fitsStandardFont(text.replace(/[\r\n\t]/g, " ")));
  // pdf-lib no lee los campos con formato enriquecido y muestra la clave de una opción en vez de su nombre: se le da el texto ya leído.
  const shown = Object.create(field, {
    getText: { value: () => (fits ? lines[0] : "") },
    getSelected: { value: () => (fits ? lines : []) },
    getOptions: { value: () => (fits ? field.getOptions() : []) },
  });
  const provider = field instanceof PDFTextField ? defaultTextFieldAppearanceProvider : isList ? defaultOptionListAppearanceProvider : defaultDropdownAppearanceProvider;
  const owners = [widget.dict, field.acroField.dict];
  const looks = owners.map((dict) => dict.get(DEFAULT_LOOK));
  const look = widget.getDefaultAppearance() ?? field.acroField.getDefaultAppearance() ?? doc.catalog.getAcroForm()?.dict.lookup(DEFAULT_LOOK)?.decodeText();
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

/** ¿El campo tiene dibujo, con sus fuentes? Sin la fuente, cada lector pone otra y puede perder letras como la ñ. */
function isDrawn(widget) {
  const drawing = widget.getAppearances()?.normal;
  if (!(drawing instanceof PDFStream)) return false;
  const resources = drawing.dict.lookupMaybe(PDFName.of("Resources"), PDFDict);
  if (!resources) return true; // Usa los de la página.
  const fonts = resources.lookupMaybe(PDFName.of("Font"), PDFDict);
  const operators = new TextDecoder("latin1").decode(decodePDFRawStream(drawing).decode());
  return [...operators.matchAll(/\/(\S+)\s+[-\d.]+\s+Tf/g)].every(([, name]) => fonts?.has(PDFName.of(name)));
}

/** Los campos escritos que no están bien dibujados o, con `all`, todos los escritos. */
export function undrawnFields(doc, all = false) {
  if (!doc.catalog.getAcroForm()) return [];
  return doc
    .getForm()
    .getFields()
    .filter((field) => (field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList) && shownText(field).some(Boolean))
    .flatMap((field) => field.acroField.getWidgets().map((widget) => ({ field, widget })))
    .filter(({ widget }) => all || !isDrawn(widget));
}

export async function drawAll(doc, undrawn) {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const { field, widget } of undrawn) await drawWidget(doc, font, field, widget);
  doc.catalog.getAcroForm().dict.delete(NEED_APPEARANCES); // Ya están dibujados: rehacerlos con una fuente sin esas letras los dejaría vacíos.
}
