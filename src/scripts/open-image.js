// Abre una imagen en cualquier formato y la convierte. Lo usan la herramienta de imágenes y la de PDF.
import heifScript from "libheif-js/libheif-wasm/libheif.js?url";
import heifWasm from "libheif-js/libheif-wasm/libheif.wasm?url";
import { pngPixels } from "./exif.js";
import { HEAD_BYTES, LABELS, MAX_PIXELS, isDisplayP3, readImage } from "./image.js";
import { t } from "./messages.js";
import { UserError, runWorker } from "./shared-ui.js";

const readHead = async (file) => new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());

/** La foto HEIC en un formato que este navegador lee. Se hace una vez: cada cambio de opciones parte de esta copia. */
function openHeic(file, head, signal) {
  if (typeof OffscreenCanvas === "undefined") throw new UserError(t.imageCannotCreate(LABELS.jpg)); // Safari anterior a 16.4
  const texts = { notLoaded: t.heicNotLoaded, reloadNeeded: t.reloadNeeded, tooLarge: t.imageTooLarge, outOfMemory: t.outOfMemory };
  const job = { file, script: heifScript, wasm: heifWasm, displayP3: isDisplayP3(head), maxPixels: MAX_PIXELS, texts };
  return runWorker(new Worker(new URL("./heic-worker.js", import.meta.url)), job, { signal }, t.imageUnreadable);
}

/** Qué imagen es y cuánto mide. `source` es la que el navegador puede leer. */
export async function readMeta(file, signal) {
  const head = await readHead(file);
  const { kind, animated } = readImage(head);
  if (!kind) throw new UserError(t.imageFormats);
  // Un PNG de pocos KB puede abrirse en gigabytes: se mide antes.
  if (kind === "png" && pngPixels(head) > MAX_PIXELS) throw new UserError(t.imageTooLarge);
  const source = kind === "heic" ? await openHeic(file, head, signal) : file;
  const bitmap = await createImageBitmap(source).catch((err) => {
    console.warn(err);
    throw new UserError(t.imageUnreadable);
  });
  const { width, height } = bitmap;
  bitmap.close();
  if (width * height > MAX_PIXELS) throw new UserError(t.imageTooLarge);
  return { kind, animated, width, height, source };
}

/** Convierte en un worker: `job` es lo que recibe encodeImage. */
export function convertImage(job, signal) {
  // El nombre lleva el idioma: el worker no tiene documento del que leerlo.
  return runWorker(new Worker(new URL("./image-worker.js", import.meta.url), { type: "module", name: t.locale }), job, { signal }, t.conversionFailed);
}

/** La imagen como la admite un PDF: JPG y PNG van intactos, y lo demás pasa a JPG, con fondo blanco si era transparente. */
export async function imageForPdf(file, signal) {
  const { kind } = readImage(await readHead(file));
  if (kind === "jpg" || kind === "png") return file;
  const { source, width, height } = await readMeta(file, signal);
  return (await convertImage({ file: source, kind, format: "jpg", to: "jpg", quality: "high", width, height }, signal)).blob;
}
