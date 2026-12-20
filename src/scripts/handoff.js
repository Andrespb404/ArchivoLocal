// Lleva los archivos elegidos en la portada a su herramienta. El service worker los guarda en memoria mientras cambia
// la página: recibe solo la referencia, así que un video de 2 GB no se copia ni queda en el disco.
const PREFIX = "#archivos=";
const TIMEOUT_MS = 3000;

const KINDS = [
  ["audio", /\.(mp3|wav|ogg|opus|aac|m4a|flac)$/i, /^audio\//],
  ["video", /\.(mp4|m4v|mov|mkv|webm|ts)$/i, /^video\//],
  ["pdf", /\.(pdf|jpe?g|png)$/i, /^(application\/pdf|image\/(jpeg|png))$/],
];

/** Herramienta para estos archivos, o undefined. Manda la extensión: Windows deja el tipo vacío en MKV o FLAC. */
export function toolFor(files) {
  const kinds = [...files].map(({ name, type }) => (KINDS.find(([, extension]) => extension.test(name)) ?? KINDS.find(([, , mime]) => mime.test(type)))?.[0]).filter(Boolean);
  // La de audio también abre videos; la de video no abre audios.
  return kinds[0] === "video" && kinds.includes("audio") ? "audio" : kinds[0];
}

async function ask(message) {
  // Registrar de nuevo no cuesta nada, y así funciona aunque la página todavía no termine de cargar.
  await navigator.serviceWorker.register("/sw.js");
  const { active } = await navigator.serviceWorker.ready;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event) => resolve(event.data);
    active.postMessage(message, [port2]);
  });
}

const askInTime = (message) =>
  Promise.race([ask(message), new Promise((resolve) => setTimeout(resolve, TIMEOUT_MS))]).catch((err) => console.warn("No se pudieron pasar los archivos:", err));

export async function openWith(files, path) {
  const id = crypto.randomUUID();
  await askInTime({ id, files: [...files] });
  location.assign(path + PREFIX + id);
}

/** Archivos que manda la portada: null si no manda nada, y undefined si se perdieron en el camino. */
export async function takeFiles() {
  if (!location.hash.startsWith(PREFIX)) return null;
  const id = location.hash.slice(PREFIX.length);
  history.replaceState(history.state, "", location.pathname + location.search); // Al recargar ya no están.
  return askInTime({ id });
}
