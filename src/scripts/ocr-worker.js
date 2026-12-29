// Lector de texto. Pide una página, la lee y pide la siguiente, hasta que recibe null: así nunca guarda más de una.
import { gunzipSync } from "fflate";
import { createOCREngine, supportsFastBuild } from "tesseract-wasm";
import { confidenceOf, linesOf, turnPixels } from "./ocr-text.js";

const GOOD_READING = 0.7; // Un texto derecho y legible da más de 0,8; el mismo texto de lado o al revés, menos de 0,5.

let receive = null;
const nextPage = () => {
  postMessage({ type: "item" });
  return new Promise((resolve) => (receive = resolve));
};

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes; // Algunos servidores ya lo entregan descomprimido.
}

async function openEngine({ wasm, simpleWasm, model }) {
  const [wasmBinary, trained] = await Promise.all([download(supportsFastBuild() ? wasm : simpleWasm), download(model)]);
  const engine = await createOCREngine({ wasmBinary: wasmBinary.buffer });
  engine.loadModel(trained);
  engine.setVariable("thresholding_method", "2"); // Sauvola: separa la tinta del papel por zonas, y así lee también las fotos con sombras.
  return engine;
}

/** Lee una página. Devuelve su texto, sus líneas y los grados que hubo que girarla para dejarla derecha. */
function read(engine, image) {
  const onProgress = (value) => postMessage({ type: "progress", value });
  const attempt = (turn) => {
    const turned = turnPixels(image, turn);
    engine.loadImage(turned);
    const lines = linesOf(engine.getTextBoxes("word", onProgress), turned);
    return { turn, lines, text: lines.length ? engine.getText().trim() : "", confidence: confidenceOf(lines) };
  };
  engine.loadImage(image);
  const turn = (360 - engine.getOrientation().rotation) % 360;
  let best = attempt(turn);
  // El giro es una suposición: con títulos en mayúsculas o páginas casi vacías se equivoca.
  if (turn && best.confidence < GOOD_READING) {
    const upright = attempt(0);
    if (upright.confidence >= best.confidence) best = upright;
  }
  engine.clearImage();
  return best;
}

async function start({ assets, texts }) {
  const fail = (err, message = null) => {
    console.error(err);
    postMessage({ type: "error", message: err instanceof RangeError || /memory|OOM/i.test(err?.message) ? texts.outOfMemory : message });
  };
  let engine;
  try {
    engine = await openEngine(assets);
  } catch (err) {
    return fail(err, navigator.onLine ? texts.reloadNeeded : texts.notLoaded);
  }
  try {
    const result = [];
    for (let page = await nextPage(); page; page = await nextPage()) result.push({ index: page.index, ...read(engine, page.image) });
    postMessage({ type: "done", result });
  } catch (err) {
    fail(err);
  }
}

self.onmessage = ({ data }) => (receive ? receive(data) : start(data));
