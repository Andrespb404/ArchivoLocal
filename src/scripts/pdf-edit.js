// Operaciones de pdf-lib. Corren dentro de un worker (pdf-worker.js) para no congelar la página con PDF pesados;
// no tocan el DOM, así que también se pueden probar con node --test.
import {
  BlendMode,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  StandardFonts,
  TextRenderingMode,
  beginText,
  concatTransformationMatrix,
  degrees,
  drawObject,
  endText,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setCharacterSqueeze,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
} from "@cantoo/pdf-lib";
import { unzlibSync } from "fflate";
import { jpegOrientation, orientationMatrix, pngPixels, stripJpegMetadata } from "./exif.js";
import { BASELINE, COLORS, LINE_HEIGHT, fitsStandardFont } from "./marks.js";
import { t } from "./messages.js";
import { hideOtherPages, stripScripts } from "./pdf-clean.js";
import { drawAll, leavesFieldsToReader, undrawnFields } from "./pdf-fields.js";
import { baseName } from "./ranges.js";
import { UserError } from "./shared-ui.js";

const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
// pdf-lib descomprime los PNG en memoria: uno de 0,2 MB puede ocupar gigas. Los JPG se incrustan sin decodificar.
const MAX_PNG_PIXELS = 64_000_000;
// Una imagen sin pérdida se abre entera en memoria, a 4 bytes por píxel: alcanza para una A4 a 600 ppp.
const MAX_RAW_PIXELS = 40_000_000;
export const COMPRESSION = {
  low: { maxSide: 2400, quality: 0.8 },
  medium: { maxSide: 1600, quality: 0.65 },
  high: { maxSide: 1100, quality: 0.5 },
};

const pdfBlob = (bytes) => new Blob([bytes], { type: "application/pdf" });
// Guarda compacto. Con useObjectStreams, pdf-lib rechaza los PDF/A-1, que no lo admiten; con rewrite, a esos los guarda sin compactar.
const COMPACT = { rewrite: true };
const isEncryptedError = (err) => err?.name === "EncryptedPDFError" || /encrypted/i.test(err?.message ?? "");

function friendlyPdfError(err) {
  if (err instanceof UserError) return err;
  if (isEncryptedError(err)) return new UserError(t.pdfEncrypted); // Esperable: no es un fallo.
  console.error(err);
  if (err instanceof RangeError) return new UserError(t.outOfMemory);
  return new UserError(t.pdfDamaged);
}

async function openWithPdfLib(file) {
  try {
    return await PDFDocument.load(await file.arrayBuffer());
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

async function copyPagesTo(output, source, indices) {
  // Antes de copiar: lo que se quite después ya estaría guardado en el archivo nuevo.
  for (const index of indices) stripScripts(source.getPage(index));
  const restore = hideOtherPages(source, indices);
  const pages = await output.copyPages(source, indices).finally(restore); // Dividir reutiliza el original.
  for (const page of pages) output.addPage(page);
  return pages;
}

/** Un PDF por cada rango. Devuelve [{ name, blob }]. */
export async function splitPdf(file, ranges, { onProgress = () => {} } = {}) {
  const source = await openWithPdfLib(file);
  const base = baseName(file.name);
  const outputs = [];
  try {
    for (const [index, range] of ranges.entries()) {
      onProgress(Math.round((index / ranges.length) * 100), t.renderingPart(index + 1, ranges.length));
      const output = await PDFDocument.create();
      await copyPagesTo(output, source, range.map((number) => number - 1));
      const label = range.length > 1 ? `${range[0]}-${range.at(-1)}` : range[0];
      outputs.push({ name: `${base}-${label}.pdf`, blob: pdfBlob(await output.save()) });
    }
    return outputs;
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** Une los PDF en el orden recibido. `onItem` indica cuál se procesa, para señalarlo si falla; con `files.length`, que se está guardando. */
export async function mergePdfs(files, { onItem = () => {} } = {}) {
  const output = await PDFDocument.create();
  for (const [index, file] of files.entries()) {
    onItem(index);
    const source = await openWithPdfLib(file);
    try {
      await copyPagesTo(output, source, source.getPageIndices());
    } catch (err) {
      throw friendlyPdfError(err);
    }
  }
  onItem(files.length);
  return pdfBlob(await output.save());
}

/** Una página por imagen, sin agrandarla ni deformarla. `size` es "a4" o "letter", según la orientación de la imagen, o "image": la página mide lo mismo que ella. */
export async function imagesToPdf(files, { size = "a4" } = {}, { onItem = () => {} } = {}) {
  const output = await PDFDocument.create();
  for (const [index, file] of files.entries()) {
    onItem(index);
    let image;
    let orientation = 1;
    try {
      const bytes = await file.arrayBuffer();
      const isPng = new Uint8Array(bytes, 0, 1)[0] === 0x89;
      if (isPng && pngPixels(new Uint8Array(bytes)) > MAX_PNG_PIXELS) throw new UserError(t.imageTooLarge);
      if (!isPng) orientation = jpegOrientation(new Uint8Array(bytes));
      image = isPng ? await output.embedPng(bytes) : await output.embedJpg(stripJpegMetadata(new Uint8Array(bytes)));
    } catch (err) {
      if (err instanceof UserError) throw err;
      console.error(err);
      throw new UserError(t.imageUnreadable);
    }
    const shownWidth = orientation >= 5 ? image.height : image.width;
    const shownHeight = orientation >= 5 ? image.width : image.height;
    let paper = PAPER[size] ?? PAPER.a4;
    if (shownWidth > shownHeight) paper = paper.toReversed();
    let fit = Math.min(paper[0] / shownWidth, paper[1] / shownHeight, 1);
    if (size === "image") {
      fit = Math.min(1, PAPER.a4[1] / Math.max(shownWidth, shownHeight)); // A un punto por píxel, una foto mediría más de un metro.
      paper = [shownWidth * fit, shownHeight * fit];
    }
    const [pageWidth, pageHeight] = paper;
    const x = (pageWidth - shownWidth * fit) / 2;
    const y = (pageHeight - shownHeight * fit) / 2;
    const [a, b, c, d, e, f] = orientationMatrix(orientation, image.width, image.height);
    const page = output.addPage([pageWidth, pageHeight]);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(fit * a, fit * b, fit * c, fit * d, x + fit * e, y + fit * f));
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
    page.pushOperators(popGraphicsState());
  }
  onItem(files.length);
  return pdfBlob(await output.save());
}

const isQuarterTurn = (value) => [0, 90, 180, 270].includes(value);

/** Reordena, quita, repite o gira páginas: `pages` es [{ page, rotate }] en el orden final. Un PDF por archivo. */
export async function organizePdf(file, { pages }, { onProgress = () => {} } = {}) {
  const source = await openWithPdfLib(file);
  const count = source.getPageCount();
  const valid = pages?.length > 0 && pages.every(({ page, rotate }) => Number.isInteger(page) && page >= 1 && page <= count && isQuarterTurn(rotate));
  if (!valid) throw new UserError(t.rangesInvalid(count));
  onProgress(10, t.processing);
  try {
    // Si solo se giran, se guarda el mismo documento: copiar las páginas perdería marcadores, campos y capas.
    const inPlace = pages.length === count && pages.every(({ page }, index) => page === index + 1);
    const output = inPlace ? source : await PDFDocument.create();
    const result = inPlace ? source.getPages() : await copyPagesTo(output, source, pages.map(({ page }) => page - 1));
    result.forEach((page, index) => {
      if (pages[index].rotate) page.setRotation(degrees((page.getRotation().angle + pages[index].rotate) % 360));
    });
    return { name: `${baseName(file.name)}-${t.organizedSuffix}.pdf`, blob: pdfBlob(await output.save(COMPACT)) };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** La parte de la página que se ve, igual que la calcula pdf.js, y los grados que el visor la gira en sentido horario. */
function shownPage(page) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  const box = width > 0 && height > 0 ? { x, y, width, height } : media;
  return { box, turn: (((Math.round(page.getRotation().angle / 90) * 90) % 360) + 360) % 360 };
}

/** Tamaño de la página tal como se ve. */
const shownSize = (box, turn) => (turn % 180 ? { width: box.height, height: box.width } : { width: box.width, height: box.height });

/** De un punto de la página que se ve, medido desde abajo a la izquierda, a sus coordenadas en el PDF. */
function pagePoint(box, turn, vx, vy) {
  const [x, y] = { 0: [vx, vy], 90: [box.width - vy, vx], 180: [box.width - vx, box.height - vy], 270: [vy, box.height - vx] }[turn];
  return { x: box.x + x, y: box.y + y };
}

/**
 * Dónde dibujar el número para que se vea derecho, aunque la página tenga /Rotate o una CropBox desplazada.
 * `box` y `turn` son los de shownPage.
 */
export function numberPlacement(box, turn, position, textWidth, size) {
  const { width, height } = shownSize(box, turn);
  const margin = size * 2;
  const vx = position === "bottom-center" ? (width - textWidth) / 2 : width - margin - textWidth;
  const vy = position === "top-right" ? height - margin - size : margin;
  return { ...pagePoint(box, turn, vx, vy), rotate: turn };
}

/** Agrega el número de página a cada página, empezando en `start`. Marcadores y formularios se conservan. */
export async function numberPages(file, { position = "bottom-center", start = 1 }, { onProgress = () => {} } = {}) {
  const doc = await openWithPdfLib(file);
  const first = Number.isInteger(start) && start >= 0 ? start : 1;
  try {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    for (const [index, page] of pages.entries()) {
      if (index % 50 === 0) onProgress(Math.round((index / pages.length) * 90), t.processing);
      const text = String(first + index);
      const { box, turn } = shownPage(page);
      const size = Math.min(24, Math.max(8, Math.min(box.width, box.height) / 50));
      const { x, y, rotate } = numberPlacement(box, turn, position, font.widthOfTextAtSize(text, size), size);
      page.drawText(text, { x, y, size, font, rotate: degrees(rotate) });
    }
    onProgress(95, t.processing);
    return { name: `${baseName(file.name)}-${t.numberedSuffix}.pdf`, blob: pdfBlob(await doc.save(COMPACT)) };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** ¿Tiene una firma digital con certificado? Deja de ser válida al guardar cualquier cambio. */
const hasDigitalSignature = (doc) =>
  doc.context.enumerateIndirectObjects().some(([, object]) => object instanceof PDFDict && object.get(PDFName.of("FT")) === PDFName.of("Sig") && object.has(PDFName.of("V")));

/** Quita un campo del formulario, y también sus grupos si quedan vacíos. */
function dropField(doc, ref) {
  for (let child = ref; child; ) {
    const parent = doc.context.lookup(child, PDFDict).get(PDFName.of("Parent"));
    const siblings = parent ? doc.context.lookup(parent, PDFDict).lookup(PDFName.of("Kids")) : doc.catalog.getAcroForm()?.dict.lookup(PDFName.of("Fields"));
    const index = siblings instanceof PDFArray ? siblings.indexOf(child) : undefined;
    if (index === undefined) return;
    siblings.remove(index);
    child = siblings.size() ? null : parent;
  }
}

const numbersOf = (array, count) =>
  array instanceof PDFArray && array.size() === count ? array.asArray().map((_, index) => array.lookup(index, PDFNumber).asNumber()) : null;

/** Rectángulo que contiene varios puntos. */
const around = (points) => {
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) };
};

/**
 * Los visores dibujan los campos y las notas encima de la página: taparían lo que se ponga en `area`.
 * Los que están ahí pasan a ser parte de la página, tal como se ven, y dejan de poderse llenar.
 */
function flattenUnder(page, area) {
  const { doc } = page;
  const named = (dict, key) => dict.lookup(PDFName.of(key));
  for (const ref of [...(page.node.Annots()?.asArray() ?? [])]) {
    const annotation = doc.context.lookup(ref);
    const rect = annotation instanceof PDFDict && numbersOf(named(annotation, "Rect"), 4);
    if (!rect || (named(annotation, "F")?.asNumber() ?? 0) & (2 | 32)) continue; // Oculto: no tapa nada.
    const to = around([{ x: rect[0], y: rect[1] }, { x: rect[2], y: rect[3] }]);
    if (to.left >= area.right || to.right <= area.left || to.bottom >= area.top || to.top <= area.bottom) continue;
    // Una casilla tiene un dibujo por estado; AS dice cuál se ve.
    let looks = named(annotation, "AP");
    let key = PDFName.of("N");
    if (looks instanceof PDFDict && looks.lookup(key) instanceof PDFDict) [looks, key] = [looks.lookup(key), annotation.get(PDFName.of("AS"))];
    const look = looks instanceof PDFDict && key ? looks.lookup(key) : null;
    const box = look instanceof PDFStream && numbersOf(named(look.dict, "BBox"), 4);
    if (!box) continue;
    const [a, b, c, d, e, f] = numbersOf(named(look.dict, "Matrix"), 6) ?? [1, 0, 0, 1, 0, 0];
    const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]];
    const from = around(corners.map(([x, y]) => ({ x: a * x + c * y + e, y: b * x + d * y + f })));
    if (from.right === from.left || from.top === from.bottom) continue;
    const sx = (to.right - to.left) / (from.right - from.left);
    const sy = (to.top - to.bottom) / (from.top - from.bottom);
    const drawn = page.node.newXObject("Field", looks.get(key));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, to.left - from.left * sx, to.bottom - from.bottom * sy), drawObject(drawn), popGraphicsState());
    page.node.removeAnnot(ref);
    if (annotation.get(PDFName.of("Subtype")) === PDFName.of("Widget")) dropField(doc, ref);
  }
}

/** Cuáles de estos campos no tienen respuesta guardada. `ids`: como los nombra pdf.js, «12R» o «12R1». */
export async function unansweredFields(file, ids) {
  const isAnswered = (field) => field.get(PDFName.of("V")) !== undefined || (field.has(PDFName.of("Parent")) && isAnswered(field.lookup(PDFName.of("Parent"), PDFDict)));
  try {
    const { context } = await PDFDocument.load(await file.arrayBuffer(), { password: "", updateMetadata: false });
    return ids.filter((id) => {
      const [number, generation] = id.split("R").map(Number);
      const field = context.lookup(PDFRef.of(number, generation));
      return field instanceof PDFDict && !isAnswered(field);
    });
  } catch (err) {
    console.error(err); // Lo escrito se guarda igual: solo queda sin guardar lo que el formulario proponía.
    return [];
  }
}

/** Dibuja los campos de `file` que pdf.js dejó sin dibujo o mal dibujados. `written` son los ids de los que acaba de escribir. Si no hay ninguno, el archivo no cambia. */
export async function drawFields(file, original, written = []) {
  const asIs = { name: `${baseName(file.name)}-${t.filledSuffix}.pdf`, blob: file };
  try {
    const doc = await PDFDocument.load(await file.arrayBuffer(), { password: "", preserveXFA: true, updateMetadata: false });
    // pdf.js también lo pide si a una fuente le falta una letra. Si ya venía así, lo dibujado puede no ser lo escrito.
    const all = leavesFieldsToReader(doc) && leavesFieldsToReader(await PDFDocument.load(await original.arrayBuffer(), { password: "" }));
    const undrawn = undrawnFields(doc, { all, written });
    if (!undrawn.length) return asIs;
    // pdf-lib lo guardaría sin sus restricciones, y quitarlas no es lo que se pidió.
    if (doc.context.isDecrypted) return { ...asIs, note: t.fieldsUndrawn };
    const note = hasDigitalSignature(doc) ? t.signatureLost : undefined;
    await drawAll(doc, undrawn);
    return { ...asIs, blob: pdfBlob(await doc.save({ ...COMPACT, updateFieldAppearances: false })), note };
  } catch (err) {
    console.error(err); // Lo escrito ya está guardado: es mejor entregarlo que perderlo.
    return { ...asIs, note: t.fieldsUndrawn };
  }
}

/** Pone firmas (`png`) y textos sobre las páginas; las medidas se explican en marks.js. Marcadores y formularios se conservan, menos los campos que queden debajo. */
export async function stampPdf(file, { marks }) {
  const doc = await openWithPdfLib(file);
  try {
    const note = hasDigitalSignature(doc) ? t.signatureLost : undefined;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const images = new Map(); // La misma firma en varias páginas se guarda una vez.
    for (const { page: number, photo, x, y, width: share, png, text, size, color } of marks) {
      const page = doc.getPage(number - 1);
      const { box, turn } = shownPage(page);
      const { width, height } = shownSize(box, turn);
      const place = (below) => ({ ...pagePoint(box, turn, x * width, height - y * height - below), rotate: degrees(turn) });
      const clear = (markWidth, markHeight) =>
        flattenUnder(page, around([pagePoint(box, turn, x * width, height - y * height), pagePoint(box, turn, x * width + markWidth, height - y * height - markHeight)]));
      if (png) {
        if (!images.has(png)) images.set(png, await doc.embedPng(png));
        const image = images.get(png);
        const imageWidth = share * width;
        const imageHeight = (imageWidth * image.height) / image.width;
        clear(imageWidth, imageHeight);
        // La foto de una firma trae el papel: multiplicada, el blanco no tapa lo que hay debajo.
        const blendMode = photo ? BlendMode.Multiply : undefined;
        page.drawImage(image, { ...place(imageHeight), width: imageWidth, height: imageHeight, blendMode });
      } else {
        const points = size * Math.min(width, height);
        const [r, g, b] = COLORS[color].match(/\w\w/g).map((hex) => parseInt(hex, 16) / 255);
        clear(font.widthOfTextAtSize(text, points), points * LINE_HEIGHT);
        page.drawText(text, { ...place(points * BASELINE), size: points, font, color: rgb(r, g, b) });
      }
    }
    const suffix = marks.some(({ kind }) => kind === "sign") ? t.signedSuffix : t.editedSuffix;
    return { name: `${baseName(file.name)}-${suffix}.pdf`, blob: pdfBlob(await doc.save(COMPACT)), note };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** Lo que la fuente del PDF puede escribir de una palabra leída: una letra que no tiene haría fallar el archivo entero. */
export const writable = (text) => [...text.replace(/[ﬀ-ﬆ]/g, (ligature) => ligature.normalize("NFKC"))].filter(fitsStandardFont).join("");

/**
 * Escribe sobre cada página, sin que se vea, el texto leído en ella: así se puede buscar y copiar. `pages` es [{ page, turn, lines }]:
 * los grados que hay que girar la página para dejarla derecha, y sus palabras, medidas ya derecha (ver ocr-text.js).
 */
export async function addTextLayer(file, { pages }) {
  const doc = await openWithPdfLib(file);
  try {
    const note = hasDigitalSignature(doc) ? t.signatureLost : undefined;
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const { page: number, turn: extra, lines } of pages) {
      const page = doc.getPage(number - 1);
      const { box, turn } = shownPage(page);
      const angle = (turn + extra) % 360;
      const { width, height } = shownSize(box, angle);
      const [cos, sin] = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] }[angle];
      const fontKey = page.node.newFontDictionary(font.name, font.ref);
      const operators = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
      for (const line of lines) {
        const heights = line.map((word) => word.height).sort((a, b) => a - b);
        const size = Math.max(1, heights[heights.length >> 1] * height);
        for (const word of line) {
          const text = writable(word.text);
          if (!text) continue;
          const { x, y } = pagePoint(box, angle, word.x * width, height - (word.y + word.height) * height);
          operators.push(
            setFontAndSize(fontKey, size),
            setCharacterSqueeze((word.width * width * 100) / font.widthOfTextAtSize(text, size)),
            setTextMatrix(cos, sin, -sin, cos, x, y),
            showText(font.encodeText(`${text} `)), // Sin el espacio, al copiar saldrían las palabras pegadas.
          );
        }
      }
      // Va antes del contenido: algunos escáneres dejan la escala cambiada al final de la página, y el texto quedaría en otro sitio.
      const layer = doc.context.register(doc.context.contentStream([...operators, endText(), popGraphicsState()]));
      page.node.set(PDFName.of("Contents"), doc.context.obj([layer, ...(page.node.normalizedEntries().Contents?.asArray() ?? [])]));
    }
    return { name: `${baseName(file.name)}-${t.ocrSuffix}.pdf`, blob: pdfBlob(await doc.save(COMPACT)), note };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** Un PDF nuevo solo con estas imágenes, una por página: [{ jpg, width, height }], en puntos. No recibe el PDF original, así que nada suyo puede quedar dentro. */
export async function pagesFromImages(name, images) {
  try {
    const output = await PDFDocument.create();
    for (const { jpg, width, height } of images) {
      const image = await output.embedJpg(await jpg.arrayBuffer());
      output.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    }
    return { name: `${baseName(name)}-${t.redactedSuffix}.pdf`, blob: pdfBlob(await output.save()) };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/** Pide la contraseña para abrir el PDF. El archivo se guarda tal cual: marcadores y formularios se conservan. */
export async function protectPdf(file, { password }) {
  if (!password) throw new UserError(t.passwordMissing);
  const doc = await openWithPdfLib(file);
  try {
    doc.encrypt({ userPassword: password, ownerPassword: password });
    return { name: `${baseName(file.name)}-${t.protectedSuffix}.pdf`, blob: pdfBlob(await doc.save({ useObjectStreams: true })) };
  } catch (err) {
    if (/PDF\/A/.test(err?.message ?? "")) throw new UserError(t.pdfaCannotEncrypt);
    throw friendlyPdfError(err);
  }
}

const TYPE = PDFName.of("Type");
const XREF = PDFName.of("XRef");
const isEncryptionDict = (dict) => dict?.get(PDFName.of("Filter")) === PDFName.of("Standard") && dict.has(PDFName.of("O"));

/** Quita la contraseña o las restricciones. Vacía, sirve para los PDF que abren sin contraseña pero no dejan imprimir o copiar. */
export async function unlockPdf(file, { password = "" }) {
  let doc;
  try {
    doc = await PDFDocument.load(await file.arrayBuffer(), { password });
  } catch (err) {
    // pdf-lib responde "Password incorrect" o "NEEDS PASSWORD".
    if (/password/i.test(err?.message ?? "")) throw new UserError(password ? t.pdfWrongPassword : t.pdfNeedsPassword);
    throw friendlyPdfError(err);
  }
  try {
    // pdf-lib quita /Encrypt del tráiler, pero deja el diccionario de cifrado y el xref viejo: al guardar, el archivo seguiría marcado como cifrado.
    const encrypted = doc.context.isDecrypted; // El diccionario puede venir dentro del tráiler, y entonces no aparece en la lista.
    for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
      const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : null;
      if (isEncryptionDict(dict) || dict?.get(TYPE) === XREF) doc.context.delete(ref);
    }
    const name = `${baseName(file.name)}-${t.unlockedSuffix}.pdf`;
    if (!encrypted) return { name, blob: new Blob([file], { type: "application/pdf" }), note: t.pdfNotLocked };
    return { name, blob: pdfBlob(await doc.save(COMPACT)) };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

/**
 * Datos de una imagen del PDF para decidir si se puede recomprimir. Solo de 8 bits en RGB o gris, en JPEG o sin pérdida (Flate):
 * CMYK, paletas, máscaras o arreglos de color (Decode) se verían mal al pasar por un lienzo del navegador.
 */
export function describeImage(dict) {
  if (dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Image")) return null;
  const filter = dict.lookup(PDFName.of("Filter"));
  const filters = filter instanceof PDFArray ? filter.asArray().map((item) => item.toString()) : [filter?.toString()];
  let colorSpace = dict.lookup(PDFName.of("ColorSpace"));
  let components = { "/DeviceRGB": 3, "/DeviceGray": 1 }[colorSpace?.toString()];
  if (colorSpace instanceof PDFArray && colorSpace.lookup(0)?.toString() === "/ICCBased") {
    components = colorSpace.lookup(1)?.dict?.lookup(PDFName.of("N"))?.asNumber?.();
    colorSpace = "/ICCBased";
  }
  const parms = dict.lookup(PDFName.of("DecodeParms"));
  const parm = parms instanceof PDFArray ? parms.lookup(0) : parms;
  return {
    filters,
    hasPredictor: parm instanceof PDFDict && (parm.lookup(PDFName.of("Predictor"))?.asNumber?.() ?? 1) > 1,
    components,
    bits: dict.lookup(PDFName.of("BitsPerComponent"))?.asNumber?.(),
    width: dict.lookup(PDFName.of("Width"))?.asNumber?.(),
    height: dict.lookup(PDFName.of("Height"))?.asNumber?.(),
    hasDecode: Boolean(dict.get(PDFName.of("Decode"))),
    hasMask: Boolean(dict.get(PDFName.of("Mask"))),
    hasSoftMask: Boolean(dict.lookup(PDFName.of("SMask"))),
    isMask: dict.lookup(PDFName.of("ImageMask"))?.toString() === "true",
  };
}

// shortcut: las Flate con predictor (el filtro por fila de los PNG) se quedan como están; deshacerlo aquí si aparecen muchos PDF así.
// Con transparencia tampoco: lo que oculta la máscara suele ser negro, y al reducirla se vería como un borde.
const isRaw = ({ filters, hasPredictor, hasSoftMask, width, height }) => filters[0] === "/FlateDecode" && !hasPredictor && !hasSoftMask && width * height <= MAX_RAW_PIXELS;

export const canRecompress = (info) =>
  Boolean(info) && info.filters.length === 1 && (info.filters[0] === "/DCTDecode" || isRaw(info)) && (info.components === 3 || info.components === 1) && info.bits === 8 && !info.hasDecode && !info.hasMask && !info.isMask;

/** Tamaño reducido para que el lado mayor no pase de `maxSide`, sin agrandar nunca. */
export function targetSize(width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const KEEP_KEYS = ["SMask", "Intent", "Interpolate", "Metadata", "OC"];

/** Píxeles de una imagen sin pérdida, como los pide el lienzo. */
function rawPixels(contents, { width, height, components }) {
  const size = width * height * components;
  const raw = unzlibSync(contents, { out: new Uint8Array(size) });
  if (raw.length !== size) throw new Error("La imagen no trae los píxeles que dice el PDF");
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const [green, blue] = components === 3 ? [1, 2] : [0, 0];
  for (let from = 0, to = 0; from < size; from += components, to += 4) {
    pixels[to] = raw[from];
    pixels[to + 1] = raw[from + green];
    pixels[to + 2] = raw[from + blue];
  }
  return new ImageData(pixels, width, height);
}

async function recompressImage(context, ref, stream, info, { maxSide, quality }) {
  const lossless = isRaw(info);
  const source = lossless ? rawPixels(stream.contents, info) : new Blob([stream.contents], { type: "image/jpeg" });
  // "none": el PDF ya coloca la imagen; aplicar la orientación EXIF del JPEG la giraría dos veces.
  const bitmap = await createImageBitmap(source, { imageOrientation: "none" });
  const { width, height } = targetSize(bitmap.width, bitmap.height, maxSide);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality })).arrayBuffer());
  // Un dibujo o una captura sin pérdida se vería peor en JPEG: solo se cambia si el ahorro es grande, como en una foto o un escaneo.
  if (bytes.length >= stream.contents.length * (lossless ? 0.6 : 1)) return;
  // Los píxeles sin pérdida pasaron sin convertir: siguen necesitando su perfil de color. El lienzo siempre guarda en RGB, aunque la imagen fuera gris.
  const ColorSpace = lossless && info.components === 3 ? stream.dict.get(PDFName.of("ColorSpace")) : "DeviceRGB";
  const replacement = context.stream(bytes, { Type: "XObject", Subtype: "Image", Width: width, Height: height, ColorSpace, BitsPerComponent: 8, Filter: "DCTDecode" });
  for (const key of KEEP_KEYS) {
    const value = stream.dict.get(PDFName.of(key));
    if (value) replacement.dict.set(PDFName.of(key), value);
  }
  context.assign(ref, replacement);
}

/** Recomprime las fotos y los escaneos del PDF. El texto y los vectores no cambian. Si no se gana nada, devuelve el original. */
export async function compressPdf(file, { level = "medium" }, { onProgress = () => {} } = {}) {
  const doc = await openWithPdfLib(file);
  const settings = COMPRESSION[level] ?? COMPRESSION.medium;
  const name = `${baseName(file.name)}-${t.compressedSuffix}.pdf`;
  try {
    const objects = doc.context.enumerateIndirectObjects();
    // La transparencia de otra imagen debe seguir en gris: recomprimida sale en RGB, y el visor deja de dibujar la imagen.
    const masks = new Set(objects.map(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of("SMask"))));
    const all = objects.filter(([ref, object]) => object instanceof PDFRawStream && !masks.has(ref) && describeImage(object.dict));
    const images = all.filter(([, { dict }]) => canRecompress(describeImage(dict)));
    const kept = all.filter((entry) => !images.includes(entry)).reduce((sum, [, { contents }]) => sum + contents.length, 0);
    for (const [index, [ref, stream]] of images.entries()) {
      onProgress(Math.round((index / images.length) * 90), t.compressingImage(index + 1, images.length));
      try {
        await recompressImage(doc.context, ref, stream, describeImage(stream.dict), settings);
      } catch (err) {
        console.warn("Imagen sin recomprimir:", err); // Una imagen que el navegador no lee se deja como estaba.
      }
    }
    onProgress(95, t.processing);
    const bytes = await doc.save(COMPACT);
    if (bytes.length > file.size * 0.97) {
      // Ordenar el archivo por dentro siempre ahorra un poco: no es lo que se pidió, y sin aviso parecería que no funcionó.
      const note = kept > file.size / 4 ? t.pdfImagesKept : t.pdfAlreadyOptimized;
      return { name, blob: new Blob([file], { type: "application/pdf" }), before: file.size, note };
    }
    return { name, blob: pdfBlob(bytes), before: file.size };
  } catch (err) {
    throw friendlyPdfError(err);
  }
}

