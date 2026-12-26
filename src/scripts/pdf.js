// Operaciones de PDF en el navegador: pdf.js dibuja las páginas aquí, y pdf-lib crea los archivos nuevos en un worker.
// La versión "legacy": la otra usa funciones que Safari anterior a 26.2 y Chrome anterior a 145 no tienen, y no dibuja nada.
import { AnnotationMode, GlobalWorkerOptions, PasswordException, getDocument } from "pdfjs-dist/legacy/build/pdf.min.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { t } from "./messages.js";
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

/** Páginas y si tiene contraseña o restricciones. Uno con contraseña de apertura no se puede contar: pages es null. */
export async function inspectPdf(file) {
  let pdf;
  try {
    pdf = await openWithPdfJs(file);
  } catch (err) {
    if (err instanceof UserError && err.message === t.pdfEncrypted) return { pages: null, encrypted: true };
    throw err;
  }
  try {
    // Sin cifrado no hay permisos: uno que abre sin contraseña pero tiene restricciones también cuenta como cifrado.
    return { pages: pdf.numPages, encrypted: (await pdf.getPermissions()) !== null };
  } finally {
    await pdf.loadingTask.destroy();
  }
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
      const page = await pdf.getPage(number);
      const natural = page.getViewport({ scale: 1 });
      // El tope evita agotar la memoria con páginas enormes, como planos.
      const scale = Math.min(dpi / POINTS_PER_INCH, MAX_CANVAS_SIDE / Math.max(natural.width, natural.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff"; // JPG no tiene transparencia, y el fondo de un PDF se ve blanco.
      context.fillRect(0, 0, canvas.width, canvas.height);
      // Al imprimir se omiten las notas y los campos que no son para papel, pero en la imagen debe salir lo que se ve en pantalla.
      for (const { id } of await page.getAnnotations({ intent: "display" })) pdf.annotationStorage.setValue(id, { noPrint: false });
      // "print" evita requestAnimationFrame, que se detiene en pestañas ocultas y pausaría la conversión.
      await page.render({ canvas, canvasContext: context, viewport, background: "rgb(255,255,255)", intent: "print", annotationMode: AnnotationMode.ENABLE_STORAGE }).promise;
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((result) => (result ? resolve(result) : reject(new RangeError("canvas"))), mime, 0.92);
      });
      page.cleanup();
      canvas.width = 0; // Libera la memoria del lienzo sin esperar al recolector.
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

// Lado mayor en píxeles reales: nítido a unos 100 px en pantallas 2x, y 300 miniaturas ocupan unos 30 MB.
const THUMB_PIXELS = 200;

/** Dibuja una página en el lienzo, con su propio giro. `pixels` es su lado mayor. */
export async function renderPage(pdf, number, canvas, pixels = THUMB_PIXELS) {
  const page = await pdf.getPage(number);
  try {
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: pixels / Math.max(natural.width, natural.height) });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport, background: "rgb(255,255,255)" }).promise;
  } finally {
    page.cleanup();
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
