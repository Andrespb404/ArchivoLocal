// Red primero, caché como respaldo: los usuarios siempre reciben la última versión si tienen conexión.
const CACHE_NAME = "audiolocal-v2";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

// Archivos que la portada le pasa a una herramienta (src/scripts/handoff.js). Solo en memoria, y se entregan una vez.
const handoffs = new Map();

self.addEventListener("message", ({ data, ports: [port] }) => {
  if (data.files) handoffs.set(data.id, data.files);
  port.postMessage(data.files ? null : handoffs.get(data.id));
  if (!data.files) handoffs.delete(data.id);
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      try {
        let response = await fetch(request);
        // Un 404 aquí es una versión a medio publicar, o ya reemplazada. El nombre lleva un hash: la copia guardada, si la hay, es la misma.
        // El servidor manda guardar un año hasta los 404 (ver js/theme.js): se pide de nuevo sin usar lo guardado, y con espera.
        for (const seconds of [0, 1, 3]) {
          if (response.status !== 404 || !url.pathname.startsWith("/_astro/")) break;
          const cached = await caches.match(url.pathname);
          if (cached) return cached;
          await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
          response = await fetch(request, { cache: "reload" });
        }
        if (response.status === 200) { // El video de la portada llega por partes (206), y la caché no las admite.
          const copy = response.clone();
          // Por ruta, sin la query: "/?utm=x" y "/" son la misma página, y una copia vieja no debe sobrevivir a un despliegue.
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, copy)));
        }
        return response;
      } catch (err) {
        const cached = await caches.match(url.pathname);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const home = await caches.match(url.pathname.startsWith("/en") ? "/en.html" : "/");
          if (home) return home;
        }
        throw err;
      }
    })(),
  );
});
