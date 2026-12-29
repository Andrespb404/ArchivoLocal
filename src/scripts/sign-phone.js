// «Firmar con el teléfono», del lado de la computadora: muestra el código QR y espera la firma.
import encodeQR from "qr";
import { createLink, relay, toHash, unseal } from "./sign-link.js";
import { paintDrawing } from "./sign-pad.js";

const ASK_EVERY_MS = 2000;
const GIVE_UP_MS = 5 * 60_000;
const MAX_FAILURES = 5; // Seguidos: una red que parpadea no debe cerrar el código.
const MODULE_PX = 5;

const link = createLink(); // El mismo mientras la página siga abierta: desde el teléfono se puede mandar otra firma sin escanear de nuevo.

function drawCode(canvas, text) {
  const rows = encodeQR(text, "raw", { ecc: "medium", border: 4 });
  canvas.width = canvas.height = rows.length;
  canvas.style.width = `${rows.length * MODULE_PX}px`;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, rows.length, rows.length);
  context.fillStyle = "#000";
  rows.forEach((row, y) => row.forEach((dark, x) => dark && context.fillRect(x, y, 1, 1)));
}

/** La firma, en un lienzo, o null si no llegó a tiempo. `ready` avisa que el código ya se puede escanear. */
export async function receiveSignature(code, path, signal, ready) {
  const end = Date.now() + GIVE_UP_MS;
  let waiting = false;
  let failures = 0;
  while (Date.now() < end) {
    let data;
    try {
      const response = await relay(link.id);
      if (!response.ok) throw new Error(`/api/sign respondió ${response.status}`);
      ({ data } = await response.json());
      failures = 0;
    } catch (err) {
      if (!waiting || ++failures === MAX_FAILURES) throw err;
    }
    signal.throwIfAborted();
    if (data) return paintDrawing(await unseal(data, link.key));
    if (!waiting) {
      drawCode(code, new URL(path + toHash(link), location.origin).href);
      ready();
      waiting = true;
    }
    await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
    signal.throwIfAborted();
  }
  return null;
}
