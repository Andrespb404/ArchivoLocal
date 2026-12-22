// Cuenta archivos convertidos y los pasos de la página (api/count.js). Nunca se envía nada del archivo.
import { messageKey } from "./messages.js";

const ENDPOINT = "/api/count";
const counted = new Set(); // Solo en memoria: no se guarda nada en el dispositivo

function send(body) {
  if (!navigator.onLine) return;
  // Es un adorno: si falla, la conversión del usuario ya está hecha y no hay nada que avisar.
  fetch(ENDPOINT, { method: "POST", body: JSON.stringify(body), keepalive: true }).catch(() => {});
}

export function countConversions(tool, count) {
  if (count) send({ tool, count });
}

/** Cuenta un paso de src/data/steps.js, una vez por página abierta: importa cuánta gente llega, no cuántas veces lo repite. */
export function countStep(step, detail) {
  const key = `${step} ${detail}`;
  if (counted.has(key) || !navigator.onLine) return; // Sin conexión no se marca: el paso puede repetirse al volver
  counted.add(key);
  send({ page: location.pathname, step, detail });
}

/** De un error se envía el nombre del mensaje, nunca su texto: podría traer algo del archivo. */
export const countError = (step, message) => countStep(step, messageKey(message));

/** Total para mostrar, o null si todavía es bajo o no se pudo leer. */
export async function totalConversions() {
  try {
    const response = await fetch(ENDPOINT);
    return response.ok ? (await response.json()).total : null;
  } catch {
    return null;
  }
}
