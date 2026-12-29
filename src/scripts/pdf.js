// Operaciones de PDF en el navegador: pdf.js dibuja las páginas aquí, y pdf-lib crea los archivos nuevos en un worker.
// La versión "legacy": la otra usa funciones que Safari anterior a 26.2 y Chrome anterior a 145 no tienen, y no dibuja nada.
import { AnnotationLayer, AnnotationMode, GlobalWorkerOptions, PasswordException, PermissionFlag, getDocument } from "pdfjs-dist/legacy/build/pdf.min.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { isFillable, prepareField, saveValues } from "./form-values.js";
import { t } from "./messages.js";
import { withoutWritten } from "./ocr-text.js";
import { readPages } from "./ocr.js";
import { baseName } from "./ranges.js";
import { UserError, runWorker } from "./shared-ui.js";

GlobalWorkerOptions.workerSrc = workerUrl;

const POINTS_PER_INCH = 72;
const MAX_CANVAS_SIDE = 8000;

function friendlyPdfError(err) {
  if (err instanceof UserError) return err;
  if (err instanceof PasswordException) return new UserError(t.pdfEncrypted); // Esperable: no es un fallo.
  console.error(err);
  if (err instanceof RangeError) return new UserError(t.outOfMemory);
  return new UserError(t.pdfDamaged);
}

/** Abre el PDF con pdf.js. Quien lo abre debe cerrarlo con `pdf.loadingTask.destroy()`. */
export async function openWithPdfJs(file) {
  let task;
  try {
    task = getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      useWasm: false,
      wasmUrl: "/pdfjs/wasm/",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/",
    });
    return await task.promise;
  } catch (err) {
    task?.destroy(); // Cada documento abre su propio worker: uno fallido no debe quedar vivo.
    throw friendlyPdfError(err);
  }
}

const FIELD_TYPES = ["text", "checkbox", "radiobutton", "combobox", "listbox"];

/** Campos que se pueden rellenar: sus páginas, y `computed`, los que otros lectores calculan solos. null si no hay ninguno. */
async function inspectForm(pdf, permissions) {
  const computed = (await pdf.getCalculationOrderIds()) ?? [];
  const fields = [...((await pdf.getFieldObjects())?.values() ?? [])].flat();
  const usable = fields.filter((field) => FIELD_TYPES.includes(field.type) && isFillable(field) && field.page >= 0 && !field.hidden && (field.editable || computed.includes(field.id)));
  if (!usable.length) return null;
  const allowed = !permissions || permissions.has(PermissionFlag.FILL_INTERACTIVE_FORMS) || permissions.has(PermissionFlag.MODIFY_ANNOTATIONS);
  return { pages: [...new Set(usable.map(({ page }) => page + 1))].sort((a, b) => a - b), computed, allowed };
}

/** Páginas, campos y si tiene contraseña o restricciones. Uno con contraseña de apertura no se puede contar: pages es null. */
export async function inspectPdf(file) {
  let pdf;
  try {
    pdf = await openWithPdfJs(file);
  } catch (err) {
    if (err instanceof UserError && err.message === t.pdfEncrypted) return { pages: null, encrypted: true };
    throw err;
  }
  try {
    const permissions = await pdf.getPermissions();
    const form = await inspectForm(pdf, permissions);
    const xfa = !form && (await pdf.getMetadata()).info.IsXFAPresent; // Un formulario que solo sabe dibujar Acrobat
    // Sin cifrado no hay permisos: uno que abre sin contraseña pero tiene restricciones también cuenta como cifrado.
    return { pages: pdf.numPages, encrypted: permissions !== null, form, xfa };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Dibuja una página en un lienzo nuevo, tal como se ve en pantalla, sin pasar de `maxPixels` píxeles en total. `smooth` suaviza las imágenes que agranda. Devuelve también su tamaño en puntos. */
async function drawPage(pdf, number, dpi, { maxPixels = Infinity, smooth = false } = {}) {
  const page = await pdf.getPage(number);
  try {
    const { width, height } = page.getViewport({ scale: 1 });
    // El tope evita agotar la memoria con páginas enormes, como planos.
    const viewport = page.getViewport({ scale: Math.min(dpi / POINTS_PER_INCH, MAX_CANVAS_SIDE / Math.max(width, height), Math.sqrt(maxPixels / (width * height))) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d");
    if (smooth) {
      context.imageSmoothingQuality = "high";
      Object.defineProperty(context, "imageSmoothingEnabled", { get: () => true, set: () => {} }); // pdf.js lo apaga al agrandar.
    }
    context.fillStyle = "#fff"; // JPG no tiene transparencia, y el fondo de un PDF se ve blanco.
    context.fillRect(0, 0, canvas.width, canvas.height);
    // "print" evita requestAnimationFrame, que se detiene en pestañas ocultas y pausaría la conversión.
    const intent = "print";
    // Al imprimir cambian las notas, los campos y las capas que salen. En la imagen debe salir lo que se ve en pantalla, ni más ni menos.
    const shown = new Set((await page.getAnnotations({ intent: "display" })).map(({ id }) => id));
    for (const { id, annotationFlags } of await page.getAnnotations({ intent: "any" })) {
      const noPrint = !shown.has(id) || Boolean(annotationFlags & (2 | 32)); // Los campos ocultos también vienen en la lista.
      pdf.annotationStorage.setValue(id, { noPrint });
    }
    const layers = await pdf.getOptionalContentConfig({ intent });
    for (const [id, { visible }] of await pdf.getOptionalContentConfig({ intent: "display" })) layers.setVisibility(id, visible, false);
    await page.render({ canvas, canvasContext: context, viewport, background: "rgb(255,255,255)", intent, annotationMode: AnnotationMode.ENABLE_STORAGE, optionalContentConfigPromise: Promise.resolve(layers) }).promise;
    return { canvas, width, height };
  } finally {
    page.cleanup();
  }
}

/** El lienzo como archivo. Lo vacía: así libera la memoria sin esperar al recolector. */
async function canvasToBlob(canvas, mime) {
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((result) => (result ? resolve(result) : reject(new RangeError("canvas"))), mime, 0.92);
  });
  canvas.width = 0;
  return blob;
}

/** Las páginas pedidas, a JPG o PNG. Devuelve [{ name, blob }]. */
export async function pdfToImages(file, { format, dpi, pages }, { onProgress = () => {}, signal } = {}) {
  const pdf = await openWithPdfJs(file);
  const base = baseName(file.name);
  const mime = format === "png" ? "image/png" : "image/jpeg";
  const images = [];
  try {
    for (const [index, number] of pages.entries()) {
      signal?.throwIfAborted();
      onProgress(Math.round((index / pages.length) * 100), t.renderingPage(index + 1, pages.length));
      const blob = await canvasToBlob((await drawPage(pdf, number, dpi)).canvas, mime);
      const suffix = String(number).padStart(String(pdf.numPages).length, "0");
      images.push({ name: `${base}-${suffix}.${format}`, blob });
    }
    return images;
  } catch (err) {
    if (signal?.aborted) throw err;
    throw friendlyPdfError(err);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

const REDACT_DPI = 200; // Nítido al leer y al imprimir, y una hoja pesa menos de 1 MB.

/** Una página en JPG con sus recuadros pintados de negro: lo que tapan ya no está en los píxeles. */
async function drawCovered(pdf, number, boxes) {
  const { canvas, width, height } = await drawPage(pdf, number, REDACT_DPI);
  const context = canvas.getContext("2d");
  context.fillStyle = "#000";
  for (const box of boxes) {
    // Hacia afuera, para que en el borde no asome un resto de letra.
    const [left, top] = [Math.floor(box.x * canvas.width) - 1, Math.floor(box.y * canvas.height) - 1];
    context.fillRect(left, top, Math.ceil((box.x + box.width) * canvas.width) + 1 - left, Math.ceil((box.y + box.height) * canvas.height) + 1 - top);
  }
  return { jpg: await canvasToBlob(canvas, "image/jpeg"), width, height };
}

/**
 * Borra lo que tapan los recuadros: `boxes` es [{ page, x, y, width, height }], en fracciones de la página como se ve.
 * Todas las páginas pasan a ser una imagen: un PDF comparte cosas entre páginas de tantas formas que copiar las demás podría traer algo de lo tapado.
 */
export async function redactPdf(file, { boxes }, { onProgress = () => {}, signal } = {}) {
  const pdf = await openWithPdfJs(file);
  const images = [];
  try {
    for (let number = 1; number <= pdf.numPages; number++) {
      signal?.throwIfAborted();
      onProgress(Math.round(((number - 1) / pdf.numPages) * 90), t.renderingPage(number, pdf.numPages));
      images.push(await drawCovered(pdf, number, boxes.filter(({ page }) => page === number)));
    }
    onProgress(90, t.processing);
    return await inWorker("pagesFromImages", [file.name, images], { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw friendlyPdfError(err);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

// Medido con hojas de prueba: con menos se confunden letras, y con más tarda más sin leer mejor.
const OCR_DPI = 300;
const OCR_PIXELS = 7_000_000; // Por área y no por lado: si no, un recibo largo o una captura de chat queda con letras de pocos píxeles.
// Con menos letras, lo escrito puede ser solo el número de página o un sello puesto sobre un escaneo.
const ENOUGH_TEXT = 200;

/** El texto que una página ya trae escrito. */
async function writtenText(pdf, number) {
  const page = await pdf.getPage(number);
  const { items } = await page.getTextContent();
  page.cleanup();
  return { page, items, text: items.map(({ str, hasEOL }) => str + (hasEOL ? "\n" : "")).join("") };
}

/** Dónde está ese texto, en fracciones de la página girada `turn` grados. */
function writtenBoxes({ page, items }, turn) {
  const viewport = page.getViewport({ scale: 1, rotation: page.rotate + turn });
  return items.filter(({ str }) => str.trim()).map(({ transform: [a, b, c, d, x, y], width, height }) => {
    const [along, up] = [width / (Math.hypot(a, b) || 1), height / (Math.hypot(c, d) || 1)];
    const [x1, y1] = viewport.convertToViewportPoint(x, y);
    const [x2, y2] = viewport.convertToViewportPoint(x + a * along + c * up, y + b * along + d * up);
    return { x: Math.min(x1, x2) / viewport.width, y: Math.min(y1, y2) / viewport.height, width: Math.abs(x2 - x1) / viewport.width, height: Math.abs(y2 - y1) / viewport.height };
  });
}

/** Lee las páginas escaneadas. `output` es "pdf", el mismo documento con su texto para buscar y copiar, o "txt". Las páginas que ya traen texto no se leen. Devuelve { name, blob, note? }. */
export async function readPdf(file, { output, language }, { onProgress = () => {}, signal } = {}) {
  const pdf = await openWithPdfJs(file);
  try {
    const written = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      signal?.throwIfAborted();
      written.push(await writtenText(pdf, number));
    }
    signal?.throwIfAborted();
    const scanned = [...written.keys()].filter((index) => written[index].text.replace(/\s/g, "").length < ENOUGH_TEXT);
    const draw = async (index) => {
      const { canvas } = await drawPage(pdf, scanned[index] + 1, OCR_DPI, { maxPixels: OCR_PIXELS, smooth: true });
      const image = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      canvas.width = 0; // Libera la memoria sin esperar al recolector.
      return image;
    };
    const found = scanned.length ? await readPages(scanned.length, draw, language, { onProgress, signal }) : [];

    if (output === "txt") {
      const texts = written.map(({ text }) => text.trim());
      found.forEach(({ text }, index) => (texts[scanned[index]] = text || texts[scanned[index]]));
      const text = texts.filter(Boolean).join("\n\n");
      if (!text) throw new UserError(t.ocrNotFound);
      return { name: `${baseName(file.name)}.txt`, blob: new Blob([text, "\n"], { type: "text/plain;charset=utf-8" }) };
    }
    const pages = found
      .map(({ turn, lines }, index) => ({ page: scanned[index] + 1, turn, lines: withoutWritten(lines, writtenBoxes(written[scanned[index]], turn)) }))
      .filter(({ lines }) => lines.length);
    if (pages.length) return await inWorker("addTextLayer", [file, { pages }], { signal });
    if (!written.some(({ text }) => text.trim())) throw new UserError(t.ocrNotFound);
    return { name: `${baseName(file.name)}-${t.ocrSuffix}.pdf`, blob: new Blob([file], { type: "application/pdf" }), note: t.ocrHadText };
  } catch (err) {
    if (signal?.aborted) throw err;
    throw friendlyPdfError(err);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

// Lado mayor en píxeles reales: nítido a unos 100 px en pantallas 2x, y 300 miniaturas ocupan unos 30 MB.
const THUMB_PIXELS = 200;

/**
 * Dibuja una página en el lienzo, con su propio giro. `pixels` es su lado mayor.
 * Los campos salen con lo que se haya escrito en ellos. Con `boxes`, un Map vacío, no salen: van encima, con drawForm, y ahí quedan dibujadas sus casillas.
 */
export async function renderPage(pdf, number, canvas, pixels = THUMB_PIXELS, boxes = null) {
  const page = await pdf.getPage(number);
  try {
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: pixels / Math.max(natural.width, natural.height) });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const annotationMode = boxes ? AnnotationMode.ENABLE_FORMS : AnnotationMode.ENABLE_STORAGE;
    await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, background: "rgb(255,255,255)", annotationMode, annotationCanvasMap: boxes }).promise;
  } finally {
    page.cleanup();
  }
}

/** Los campos de una página, listos para escribir en ellos; lo escrito queda en `pdf.annotationStorage`. Devuelve también el ancho de la página en puntos. */
export async function drawForm(pdf, number, { boxes, computed }) {
  const page = await pdf.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const storage = pdf.annotationStorage;
  const fieldObjects = await pdf.getFieldObjects();
  const sameField = (name) => (fieldObjects?.get(name) ?? []).filter((field) => field.page >= 0);
  const annotations = (await page.getAnnotations()).filter(({ fieldType }) => fieldType).map((field) => prepareField(field, { storage, boxes, computed }));
  const div = document.createElement("div");
  const layer = new AnnotationLayer({ div, page, viewport: viewport.clone({ dontFlip: true }), annotationStorage: storage, annotationCanvasMap: boxes, linkService: {} });
  await layer.render({ annotations, fieldObjects });

  const control = (id) => div.querySelector(`[data-element-id="${id}"]`);
  for (const { id, fieldName, alternativeText, radioButton, buttonValue, exportValue } of annotations) {
    // Las opciones de una misma pregunta comparten el nombre: cada una debe decir cuál es.
    const isOption = radioButton || new Set(sameField(fieldName).map(({ exportValues }) => exportValues)).size > 1;
    control(id)?.setAttribute("aria-label", [alternativeText || fieldName, isOption && (buttonValue ?? exportValue)].filter(Boolean).join(": "));
  }
  const choose = (select, value) => [...select.options].forEach((option) => (option.selected = [value].flat().includes(option.value)));
  for (const select of div.querySelectorAll("select")) {
    const written = () => storage.getRawValue(select.dataset.elementId)?.value;
    // pdf.js marca toda opción que sea parte de la elegida: con «Norte de Santander» mostraría «Santander».
    if (written() !== undefined) choose(select, written());
    // Un campo puede estar en varias páginas. pdf.js copia lo escrito en los de texto, pero no lo elegido en las listas.
    select.addEventListener("input", () => {
      for (const { id } of sameField(select.name)) {
        if (id === select.dataset.elementId) continue;
        storage.setValue(id, { value: written() });
        if (control(id)) choose(control(id), written());
      }
    });
  }
  return { div, width: viewport.width };
}

/** Guarda lo escrito en los campos: `values` es un Map de su id a { value }. pdf.js lo agrega al final del archivo, sin tocar lo demás. Devuelve { name, blob, note? }. */
export async function fillPdf(file, values, { signal } = {}) {
  try {
    const unanswered = (ids) => inWorker("unansweredFields", [file, ids], { signal });
    const { filled, written } = await saveValues(file, values, { open: openWithPdfJs, unanswered });
    return await inWorker("drawFields", [filled, file, written], { signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw friendlyPdfError(err);
  }
}

/** Ejecuta una operación de pdf-edit.js en un worker propio. Cancelar lo termina, aunque esté a mitad de un archivo. */
function inWorker(op, args, report = {}) {
  report.signal?.throwIfAborted();
  // El nombre lleva el idioma: el worker no tiene documento del que leerlo.
  const worker = new Worker(new URL("./pdf-worker.js", import.meta.url), { type: "module", name: t.locale });
  return runWorker(worker, { op, args }, report, t.pdfDamaged);
}

/** Un PDF por cada rango. Devuelve [{ name, blob }]. */
export const splitPdf = (file, ranges, report) => inWorker("splitPdf", [file, ranges], report);
/** Une los PDF en el orden recibido. `onItem` indica cuál se procesa, para señalarlo si falla. */
export const mergePdfs = (files, report) => inWorker("mergePdfs", [files], report);
/** Una página por imagen, sin agrandarla ni deformarla. `settings.size`: "a4", "letter" o "image". */
export const imagesToPdf = (files, settings, report) => inWorker("imagesToPdf", [files, settings], report);
/** Reordena, quita o gira páginas. Devuelve { name, blob }. */
export const organizePdf = (file, settings, report) => inWorker("organizePdf", [file, settings], report);
/** Recomprime las fotos del PDF. Devuelve { name, blob, before, note? }. */
export const compressPdf = (file, settings, report) => inWorker("compressPdf", [file, settings], report);
/** Agrega el número de cada página. Devuelve { name, blob }. */
export const numberPages = (file, settings, report) => inWorker("numberPages", [file, settings], report);
/** Pone firmas y textos sobre las páginas. Devuelve { name, blob, note? }. */
export const stampPdf = (file, settings, report) => inWorker("stampPdf", [file, settings], report);
/** Pide una contraseña para abrir el PDF. Devuelve { name, blob }. */
export const protectPdf = (file, settings, report) => inWorker("protectPdf", [file, settings], report);
/** Quita la contraseña o las restricciones. Devuelve { name, blob, note? }. */
export const unlockPdf = (file, settings, report) => inWorker("unlockPdf", [file, settings], report);
