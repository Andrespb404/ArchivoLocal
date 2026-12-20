// Cuenta archivos convertidos (api/count.js). Se envía solo la herramienta y cuántos: nada del archivo.
const ENDPOINT = "/api/count";

export function countConversions(tool, count) {
  if (!count || !navigator.onLine) return;
  // Es un adorno: si falla, la conversión del usuario ya está hecha y no hay nada que avisar.
  fetch(ENDPOINT, { method: "POST", body: JSON.stringify({ tool, count }), keepalive: true }).catch(() => {});
}

/** Total para mostrar, o null si todavía es bajo o no se pudo leer. */
export async function totalConversions() {
  try {
    const response = await fetch(ENDPOINT);
    return response.ok ? (await response.json()).total : null;
  } catch {
    return null;
  }
}
