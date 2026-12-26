// Imágenes: qué es cada archivo, en qué formato y tamaño saldrá, y la conversión, que corre en image-worker.js.
import { t } from "./messages.js";
import { UserError } from "./shared-ui.js";

export const LABELS = { jpg: "JPG", png: "PNG", webp: "WEBP", avif: "AVIF", heic: "HEIC" };
export const HEAD_BYTES = 65536;
export const MAX_PIXELS = 65_000_000; // Las cámaras de 64 megapíxeles pasan un poco de 64 millones
const WEBP_MAX_SIDE = 16383; // Límite del formato: Chrome recorta lo que pase de ahí, sin avisar
const TYPES = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const QUALITY = { high: 0.9, medium: 0.75, low: 0.5 };

const ascii = (bytes, start, end) => String.fromCharCode(...bytes.subarray(start, end));

/** Qué imagen es, según sus primeros bytes: la extensión puede mentir. `animated` si trae más de un cuadro. */
export function readImage(head) {
  if (ascii(head, 0, 3) === "\xff\xd8\xff") return { kind: "jpg", animated: false };
  if (ascii(head, 1, 4) === "PNG") return { kind: "png", animated: pngIsAnimated(head) };
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return { kind: "webp", animated: ascii(head, 12, 16) === "VP8X" && (head[20] & 2) > 0 };
  if (ascii(head, 4, 8) !== "ftyp") return { kind: null, animated: false };
  const brands = ascii(head, 8, Math.min(head[2] * 256 + head[3], 256)); // AVIF y HEIC usan la misma caja
  if (/avi[fs]/.test(brands)) return { kind: "avif", animated: brands.startsWith("avis") };
  return { kind: /hei|hev|mif1/.test(brands) ? "heic" : null, animated: brands.startsWith("hev") };
}

/** Las fotos del iPhone usan más colores que la web (Display P3). libheif no lo tiene en cuenta: sin esto saldrían apagadas. */
export function isDisplayP3(head) {
  const text = new TextDecoder("latin1").decode(head);
  return text.replaceAll("\0", "").includes("Display P3") || text.includes("colrnclx\0\x0c"); // Por su nombre o por su número
}

/** Un PNG animado lleva el bloque acTL antes de los datos de imagen. */
function pngIsAnimated(head) {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  for (let offset = 8; offset + 8 <= head.length; offset += 12 + view.getUint32(offset)) {
    const name = ascii(head, offset + 4, offset + 8);
    if (name === "acTL") return true;
    if (name === "IDAT") return false;
  }
  return false;
}

/** Medidas para que quepa en ese ancho y ese alto (0: sin límite), sin deformarse ni agrandarse. */
export function fitSize({ width, height }, { width: maxWidth, height: maxHeight }) {
  const scale = Math.min(1, (maxWidth || Infinity) / width, (maxHeight || Infinity) / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const isResized = (meta, settings) => fitSize(meta, settings).width !== meta.width || fitSize(meta, settings).height !== meta.height;

/** Formato de salida. "auto" deja los JPG en JPG, pasa a JPG las fotos HEIC, para que se abran en todas partes, y lo demás a WEBP, que pesa menos y admite transparencia; "same" también deja los PNG en PNG. */
export function outputKind(meta, settings, canWebp = true) {
  const { format } = settings;
  if (TYPES[format]) return format;
  if (meta.kind === "heic") return "jpg";
  if (meta.kind === "jpg" || (format === "same" && meta.kind === "png")) return meta.kind;
  const { width, height } = fitSize(meta, settings);
  if (canWebp && Math.max(width, height) <= WEBP_MAX_SIDE) return "webp";
  return meta.kind === "png" ? "png" : "jpg";
}

/** En la página de cambiar el tamaño, sin medidas ni otro formato no hay nada que hacer. */
export const needsSize = ({ format, width, height }) => format === "same" && !width && !height;

/** Texto del botón: lo que se hará de verdad con estas imágenes. */
export function imageAction(task, metas, settings, canWebp) {
  const kinds = metas.map((meta) => outputKind(meta, settings, canWebp));
  const implicit = !TYPES[settings.format]; // Nadie pidió un formato
  const opens = implicit && metas.every(({ kind }) => kind === "heic"); // A una foto HEIC le falta abrirse en todas partes, no pesar menos
  const same = implicit || metas.every(({ kind }, index) => kind === kinds[index]);
  const shrinks = kinds.some((kind) => kind !== "png"); // PNG no pierde calidad: casi no comprime
  if (task === "compress" && shrinks) return t.imageAction.compress(metas.length);
  if (needsSize(settings) || ((task === "resize" || same) && metas.some((meta) => isResized(meta, settings)))) return t.imageAction.resize(metas.length);
  if (!opens && (implicit || (same && shrinks))) return t.imageAction.compress(metas.length);
  return t.convertTo(metas.length, LABELS[kinds[0]]);
}

function hasTransparency(context, width, height) {
  const rows = 256; // Por franjas: leerla entera duplicaría la memoria
  for (let y = 0; y < height; y += rows) {
    const { data } = context.getImageData(0, y, width, Math.min(rows, height - y));
    for (let alpha = 3; alpha < data.length; alpha += 4) if (data[alpha] < 255) return true;
  }
  return false;
}

/** Guarda la imagen en el formato `to`. Si no cambia de tamaño ni de formato pedido y no baja de peso, devuelve la original. */
export async function encodeImage({ file, kind, format, to, quality, width, height }) {
  if (typeof OffscreenCanvas === "undefined") throw new UserError(t.imageCannotCreate(LABELS[to])); // Safari anterior a 16.4
  if (to === "webp" && Math.max(width, height) > WEBP_MAX_SIDE) throw new UserError(t.webpTooLong);
  const bitmap = await createImageBitmap(file); // Ya sale derecha: aplica la orientación de las fotos de celular
  const resized = bitmap.width !== width || bitmap.height !== height;
  const originalSize = (file.size * width * height) / (bitmap.width * bitmap.height); // Lo que pesaría a este tamaño
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  // Si el lienzo pasa el límite del navegador, dibujar no hace nada y saldría una imagen vacía.
  context.fillRect(width - 1, height - 1, 1, 1);
  if (!context.getImageData(width - 1, height - 1, 1, 1).data[3]) throw new RangeError("El lienzo no cabe");
  context.clearRect(width - 1, height - 1, 1, 1);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const transparent = to === "jpg" && kind !== "jpg" && hasTransparency(context, width, height);
  if (transparent && !TYPES[format]) to = "png"; // Nadie pidió JPG: es lo que queda en un navegador que no crea WEBP
  const flattened = transparent && to === "jpg";
  if (flattened) {
    context.globalCompositeOperation = "destination-over"; // Blanco detrás: JPG no guarda transparencia
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
  }

  const save = async (value) => {
    const blob = await canvas.convertToBlob({ type: TYPES[to], quality: value });
    if (blob.type !== TYPES[to]) throw new UserError(t.imageCannotCreate(LABELS[to])); // El navegador entrega un PNG sin avisar
    return blob;
  };
  let blob = await save(QUALITY[quality]);
  // Sin pérdida, las capturas suelen pesar menos. Una foto no, y probarlo tarda segundos: se nota en que ya bajó a menos de un cuarto.
  if (to === "webp" && kind === "png" && blob.size > originalSize / 4) {
    const exact = await save(1);
    if (exact.size < blob.size) blob = exact;
  }
  const kept = !resized && kind !== "heic" && (!TYPES[format] || to === kind) && blob.size >= file.size;
  return kept ? { blob: file.slice(0, file.size, `image/${kind === "jpg" ? "jpeg" : kind}`), kind, width, height, kept } : { blob, kind: to, width, height, flattened };
}
