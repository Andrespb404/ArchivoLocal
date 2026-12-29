// Lector de texto. Pide una página, la lee y pide la siguiente, hasta que recibe null: así nunca guarda más de una.
import { gunzipSync } from "fflate";
import { createOCREngine, supportsFastBuild } from "tesseract-wasm";
import { bestReading, linesOf, turnPixels } from "./ocr-text.js";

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
  engine.setVariable("user_defined_dpi", "300"); // Sin esto la estima, y al equivocarse toma los cuadros de las facturas por dibujos y no los lee.
  return engine;
}

/** Lee una página. Devuelve su texto, sus líneas y los grados que hubo que girarla para dejarla derecha. */
function read(engine, image) {
  const onProgress = (value) => postMessage({ type: "progress", value });
  const attempt = (turn, findTables) => {
    const turned = turnPixels(image, turn);
    engine.setVariable("textord_tabfind_find_tables", findTables ? "1" : "0");
    engine.loadImage(turned);
    const lines = linesOf(engine.getTextBoxes("word", onProgress), turned);
    return { turn, lines, text: lines.length ? engine.getText().trim() : "", width: turned.width, height: turned.height };
  };
  engine.loadImage(image);
  // Buscar tablas ayuda a leerlas, pero en una que quedó de lado puede tardar un minuto: primero se encuentra el giro.
  const best = bestReading((360 - engine.getOrientation().rotation) % 360, (turn) => attempt(turn, !turn));
  const { turn, lines, text } = best.turn && best.confidence ? attempt(best.turn, true) : best;
  engine.clearImage();
  return { turn, lines, text };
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
