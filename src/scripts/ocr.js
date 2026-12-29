// Reparte las páginas de un PDF escaneado entre varios lectores de texto, cada uno en su worker.
import english from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";
import spanish from "@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz?url";
// Por ruta: el paquete no deja importar estos archivos por su nombre.
import simpleWasm from "../../node_modules/tesseract-wasm/dist/tesseract-core-fallback.wasm?url";
import wasm from "../../node_modules/tesseract-wasm/dist/tesseract-core.wasm?url";
import { t } from "./messages.js";
import { runWorker } from "./shared-ui.js";

const MODELS = { es: spanish, en: english };
const MAX_READERS = 3;

/** Lee `count` páginas. `draw(index)` devuelve los píxeles de cada una: { data, width, height }. Devuelve, en orden, [{ turn, lines, text }]. */
export async function readPages(count, draw, language, { onProgress = () => {}, signal } = {}) {
  const stop = new AbortController(); // Si un lector falla, los demás no deben seguir.
  signal?.addEventListener("abort", () => stop.abort(signal.reason), { once: true });
  const progress = Array(count).fill(0);
  let next = 0;
  let finished = 0;
  const update = () => onProgress(Math.round(progress.reduce((sum, value) => sum + value, 0) / count), t.renderingPage(Math.min(finished + 1, count), count));

  const reader = () => {
    const worker = new Worker(new URL("./ocr-worker.js", import.meta.url), { type: "module" });
    let current = null;
    const giveNext = async () => {
      if (current !== null) {
        progress[current] = 100;
        finished++;
      }
      current = next < count ? next++ : null;
      update();
      if (current === null) return worker.postMessage(null);
      const image = await draw(current);
      worker.postMessage({ index: current, image }, [image.data.buffer]);
    };
    const job = { assets: { wasm, simpleWasm, model: MODELS[language] }, texts: { notLoaded: t.ocrNotLoaded, reloadNeeded: t.reloadNeeded, outOfMemory: t.outOfMemory } };
    const report = {
      onItem: () => giveNext().catch((err) => stop.abort(err)),
      onProgress: (value) => {
        progress[current] = Math.max(progress[current], value); // Una página que se vuelve a leer empieza otra vez en 0.
        update();
      },
      signal: stop.signal,
    };
    return runWorker(worker, job, report, t.ocrFailed);
  };

  onProgress(0, t.ocrLoading);
  const readers = Math.min(count, MAX_READERS, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
  try {
    const results = await Promise.all(Array.from({ length: readers }, reader));
    return results.flat().sort((a, b) => a.index - b.index);
  } catch (err) {
    stop.abort(err);
    throw err;
  }
}
