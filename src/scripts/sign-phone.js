// «Firmar con el teléfono», del lado de la computadora: muestra el código QR y espera la firma.
import encodeQR from "qr";
import { createLink, relay, toHash, unseal } from "./sign-link.js";
import { paintDrawing } from "./sign-pad.js";

const ASK_EVERY_MS = 2000;
const ASK_LIMIT_MS = 8000; // Con la pausa, menos de los 15 s que api/sign.js guarda lo que la computadora ya leyó.
const GIVE_UP_MS = 5 * 60_000;
const MAX_FAILURES = 5; // Seguidos: una red que parpadea no debe cerrar el código.
const MODULE_PX = 5;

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

/**
 * La firma, en un lienzo, o null si no llegó. `ready` avisa que el código ya se puede escanear.
 * Al cancelar también puede devolver una: la que el teléfono ya había dado por enviada.
 */
export async function receiveSignature(code, path, signal, ready) {
  const link = createLink(); // Uno por espera: con el mismo, el cierre de una se cruzaría con la siguiente.
  const ask = async (done) => {
    const response = await relay({ id: link.id, done }, ASK_LIMIT_MS);
    if (!response.ok) throw new Error(`/api/sign respondió ${response.status}`);
    return (await response.json()).data;
  };
  const stopped = new Promise((resolve) => signal.addEventListener("abort", resolve));
  const end = Date.now() + GIVE_UP_MS;
  let data = null;
  let problem;
  let shown = false;
  let failures = 0;
  while (!signal.aborted && Date.now() < end) {
    try {
      data = await ask();
      failures = 0;
    } catch (err) {
      if (!shown) throw err; // Nadie ha visto el código: no hay nada que cerrar.
      if (++failures === MAX_FAILURES) problem = err;
    }
    if (data || problem || signal.aborted) break;
    if (!shown) {
      drawCode(code, new URL(path + toHash(link), location.origin).href);
      ready();
      shown = true;
    }
    await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS))]);
  }
  // Avisa que ya nadie espera, para que el teléfono no dé por enviada una firma que no se recogería, y trae la que llegó justo al final.
  const last = ask(true).catch(() => null);
  data ??= await last;
  if (problem && !data) throw problem;
  return data && paintDrawing(await unseal(data, link.key));
}
