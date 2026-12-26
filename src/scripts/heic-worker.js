// Entrega una foto HEIC en un formato que el navegador sí lee. Safari las abre por su cuenta: ahí devuelve la misma.
// Worker clásico y sin imports, para cargar libheif con importScripts: su licencia (LGPL) pide que vaya aparte y se pueda sustituir.
const STRIP = 256; // Por franjas: copiar la foto entera duplicaría la memoria

const LEVELS = 16383;
const toLinear = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
const fromLinear = Uint8Array.from({ length: LEVELS + 1 }, (_, i) => Math.round(255 * (i / LEVELS <= 0.0031308 ? (i / LEVELS) * 12.92 : 1.055 * (i / LEVELS) ** (1 / 2.4) - 0.055)));
const level = (value) => fromLinear[Math.round(Math.min(Math.max(value, 0), 1) * LEVELS)];

/** Pasa los colores de Display P3 a sRGB. El lienzo sabe hacerlo solo, pero no en Firefox. */
function p3ToSrgb(data) {
  for (let i = 0; i < data.length; i += 4) {
    const r = toLinear[data[i]];
    const g = toLinear[data[i + 1]];
    const b = toLinear[data[i + 2]];
    data[i] = level(1.22494 * r - 0.22494 * g);
    data[i + 1] = level(-0.042057 * r + 1.042057 * g);
    data[i + 2] = level(-0.019638 * r - 0.078636 * g + 1.098274 * b);
  }
}

/** Una foto a medio descargar se abriría con la parte que falta en verde. */
function isCut(buffer) {
  const view = new DataView(buffer);
  for (let at = 0; at + 16 <= buffer.byteLength; ) {
    const size = view.getUint32(at) === 1 ? Number(view.getBigUint64(at + 8)) : view.getUint32(at) || buffer.byteLength - at; // 0: llega hasta el final
    // "mdat", los datos de la foto. Lo que sigue no importa: algunos celulares agregan cosas suyas.
    if (view.getUint32(at + 4) === 0x6d646174 && at + size > buffer.byteLength) return true;
    if (size < 8) return false; // Menos que su propio encabezado: está dañada y no se avanzaría nunca
    at += size;
  }
  return false;
}

self.onmessage = async ({ data: { file, script, wasm, displayP3, maxPixels, texts } }) => {
  const fail = (message = null) => postMessage({ type: "error", message });
  // Se prueba aquí y no en la página porque la conversión también corre en un worker.
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (bitmap) {
    bitmap.close();
    return postMessage({ type: "done", result: file });
  }

  let lib;
  try {
    importScripts(script);
    lib = self.libheif({ wasmBinary: await (await fetch(wasm)).arrayBuffer() });
  } catch (err) {
    console.error(err);
    return fail(navigator.onLine ? texts.reloadNeeded : texts.notLoaded);
  }

  try {
    const buffer = await file.arrayBuffer();
    if (isCut(buffer)) return fail();
    const images = new lib.HeifDecoder().decode(buffer);
    const image = images.find((candidate) => candidate.is_primary()) ?? images[0];
    if (!image) return fail();
    const width = image.get_width(); // Ya con el giro aplicado
    const height = image.get_height();
    if (width * height > maxPixels) return fail(texts.tooLarge);

    const { heif_colorspace, heif_chroma, heif_error_code } = lib;
    const decoded = await lib.heif_js_decode_image2(image.handle, heif_colorspace.heif_colorspace_RGB, heif_chroma.heif_chroma_interleaved_RGBA);
    if (!decoded?.channels) {
      console.error(decoded);
      return fail(decoded?.code === heif_error_code.heif_error_Memory_allocation_error ? texts.outOfMemory : null);
    }
    const [{ data, stride }] = decoded.channels;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const strip = new ImageData(width, STRIP);
    const alpha = image.has_alpha_channel();
    const premultiplied = alpha && image.is_premultiplied_alpha();
    for (let top = 0; top < height; top += STRIP) {
      for (let y = top; y < Math.min(top + STRIP, height); y++) strip.data.set(data.subarray(y * stride, y * stride + width * 4), (y - top) * width * 4);
      if (premultiplied) for (let i = 0; i < strip.data.length; i++) if (i % 4 < 3) strip.data[i] *= 255 / (strip.data[i | 3] || 255);
      if (displayP3) p3ToSrgb(strip.data);
      context.putImageData(strip, 0, top);
    }
    // Con 0.98 la pérdida no se nota y la copia pesa menos de la mitad que con 1: un lote grande cabe en la memoria.
    const blob = await canvas.convertToBlob(alpha ? { type: "image/png" } : { type: "image/jpeg", quality: 0.98 });
    postMessage({ type: "done", result: blob });
  } catch (err) {
    console.error(err);
    fail(err instanceof RangeError ? texts.outOfMemory : null);
  }
};
