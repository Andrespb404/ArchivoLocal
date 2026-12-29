import { t } from "./messages.js";

const CACHE_NAME = "audiolocal-v2";
const PAGES = ["/", "/audio.html", "/about.html", "/privacy.html", "/terms.html", "/en.html", "/en/audio.html", "/en/about.html", "/en/privacy.html", "/en/terms.html"];
// La portada abre cualquier herramienta: sin guardarlas todas, "Listo sin conexión" sería mentira ahí. La de JPG a PDF se abre desde imágenes.
const HOME_TOOLS = { "/": ["/video.html", "/pdf.html", "/imagen.html", "/jpg-a-pdf.html"], "/en.html": ["/en/video.html", "/en/pdf.html", "/en/image.html", "/en/jpg-to-pdf.html"] };

// pdf.js los pide al abrir un PDF con escaneos CCITT, JBIG2 o JPEG 2000: sin ellos, la página sale en blanco.
const PDF_DECODERS = ["/pdfjs/wasm/jbig2_nowasm_fallback.js", "/pdfjs/wasm/openjpeg_nowasm_fallback.js"];

// Los recursos de esta primera carga se pidieron antes de que existiera el service worker, y se
// puede entrar por cualquier página: se guardan con sus assets para funcionar sin conexión.
// Se siguen también las importaciones dinámicas y el worker de PDF: si no, la herramienta abierta
// aparecería lista sin conexión y fallaría al usarla.
async function cacheSite() {
  const cache = await caches.open(CACHE_NAME);
  const pages = [...PAGES, ...(HOME_TOOLS[location.pathname] ?? [])];
  const urls = new Set([...pages, location.pathname, "/js/lame.min.js"]);
  if (HOME_TOOLS[location.pathname] || document.querySelector('[data-tool="pdf"]')) for (const file of PDF_DECODERS) urls.add(file);

  for (const entry of performance.getEntriesByType("resource")) {
    const url = new URL(entry.name);
    // Solo archivos del sitio: las peticiones de Vercel Analytics no se pueden guardar y harían fallar todo el resultado.
    if (url.origin === location.origin && /^\/(_astro|js|assets|pdfjs)\//.test(url.pathname)) urls.add(url.pathname);
  }
  const stored = new Set();
  /** Guarda la respuesta que se lee, para no pedirla dos veces. */
  const read = async (url) => {
    const response = await fetch(url);
    if (response.ok) await cache.put(url, response.clone()).then(() => stored.add(url), console.warn);
    return response.text();
  };
  for (const page of pages) {
    const html = await read(page);
    for (const [asset] of html.matchAll(/\/(?:_astro|js)\/[^"'\s)]+|\/media\/[\w-]+\.jpg/g)) urls.add(asset);
  }
  // Los scripts se dividen en partes que el HTML no nombra: hay que seguir lo que referencian.
  // Se exige el hash del nombre, tras punto o guion (los workers usan guion): pdf.js también menciona
  // "./pdf.worker.mjs", que no existe. El lector de texto (tesseract) pesa varios MB: se guarda solo cuando alguien lo usa.
  const pending = [...urls].filter((url) => url.endsWith(".js") && url.startsWith("/_astro/"));
  for (const script of pending) {
    const code = await read(script);
    for (const [, file] of code.matchAll(/["'`](?:\.\/|\/?_astro\/)((?!tesseract)[^"'`/]+[.-][\w-]{8}\.(?:m?js|wasm))["'`]/g)) {
      const chunk = `/_astro/${file}`;
      if (!urls.has(chunk)) {
        urls.add(chunk);
        if (chunk.endsWith(".js")) pending.push(chunk);
      }
    }
  }

  await Promise.allSettled([...urls].filter((url) => !stored.has(url)).map((url) => cache.add(url)));

  // Los assets llevan un hash: los que ya no existen en el servidor son de versiones anteriores.
  // No se borran por no estar en la lista, porque los de video y PDF se guardan al abrir esas herramientas.
  for (const request of await cache.keys()) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/_astro/") || urls.has(pathname)) continue;
    const response = await fetch(pathname, { method: "HEAD", cache: "no-store" }).catch(() => null);
    if (response?.status === 404) await cache.delete(request);
  }
  // El service worker guarda a la vez estas mismas peticiones y `add` puede fallar por duplicado: cuenta lo que quedó guardado.
  const saved = await Promise.all([...urls].map((url) => cache.match(url)));
  return saved.every(Boolean);
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const status = document.getElementById("offlineStatus");
  addEventListener("load", async () => {
    try {
      await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      if (await cacheSite()) status.textContent = t.offlineReady;
    } catch (err) {
      console.warn("Modo sin conexión no disponible:", err);
    }
  });
}
