// Tema y ancho del menú, antes de pintar: desde un módulo la página parpadearía. Es un archivo aparte porque la CSP no admite scripts en línea.
{
  const THEME = "archivolocal-theme";
  const MENU = "archivolocal-menu";
  const COLORS = { dark: "#0c0c0d", light: "#e9e9e7" }; // Iguales que --bg en global.css
  const root = document.documentElement;
  const system = matchMedia("(prefers-color-scheme: dark)");
  const memory = {}; // Si el navegador no deja guardar, la elección dura lo que dure la página.
  const read = (key) => {
    try {
      return localStorage.getItem(key) ?? memory[key];
    } catch {
      return memory[key];
    }
  };
  const write = (key, value) => {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      delete memory[key]; // Lo guardado vale para todas las páginas abiertas: una copia vieja lo taparía.
    } catch {
      memory[key] = value;
    }
  };
  const systemTheme = () => (system.matches ? "dark" : "light");

  const applyTheme = () => {
    const theme = read(THEME) in COLORS ? read(THEME) : systemTheme();
    const changed = root.dataset.theme && root.dataset.theme !== theme;
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = COLORS[theme];
    for (const button of document.querySelectorAll("[data-theme-set]")) button.setAttribute("aria-pressed", String(button.dataset.themeSet === theme));
    if (changed) dispatchEvent(new Event("themechange")); // Lo dibujado en un lienzo no cambia solo con CSS.
  };

  /** Con un archivo abierto, el menú deja el espacio al editor, salvo que la persona haya elegido cómo lo quiere. */
  const isEditing = () => ["queue", "done"].includes(document.body?.dataset.state);
  let editing = false;
  const applyMenu = () => {
    editing = isEditing();
    const mini = (read(MENU) ?? (editing ? "mini" : "open")) === "mini";
    root.dataset.menu = mini ? "mini" : "open";
    document.getElementById("menuFold")?.setAttribute("aria-expanded", String(!mini));
  };

  applyTheme();
  applyMenu();
  system.addEventListener("change", applyTheme);
  addEventListener("storage", applyTheme);
  addEventListener("pageshow", applyTheme); // Al volver con Atrás, la página puede traer el tema de antes.
  if ("onpagereveal" in window) {
    // Permite animar el cambio de página. Va aquí y no en global.css: Chrome cancela la transición si otra hoja de estilos llega antes que la que lo dice.
    const transitions = new CSSStyleSheet();
    transitions.replaceSync("@view-transition { navigation: auto; }");
    document.adoptedStyleSheets = [transitions];
    // Fuera de la vista, la pieza para soltar cruzaría volando la pantalla: en ese caso solo se funde con el resto.
    for (const moment of ["pageswap", "pagereveal"]) {
      addEventListener(moment, () => {
        const dropzone = document.getElementById("dropzone");
        if (!dropzone) return;
        const { top, bottom } = dropzone.getBoundingClientRect();
        dropzone.style.viewTransitionName = bottom > 0 && top < innerHeight ? "" : "none";
      });
    }
  }
  addEventListener("DOMContentLoaded", () => {
    applyTheme();
    applyMenu();
    // El estado se escribe en cada cambio: si se sigue editando, el menú que la persona abrió no debe cerrarse.
    new MutationObserver(() => isEditing() !== editing && applyMenu()).observe(document.body, { attributeFilter: ["data-state"] });
    document.getElementById("menuFold")?.addEventListener("click", () => {
      write(MENU, root.dataset.menu === "mini" ? "open" : "mini");
      applyMenu();
    });
    for (const button of document.querySelectorAll("[data-theme-set]")) {
      button.addEventListener("click", () => {
        const { themeSet } = button.dataset;
        write(THEME, themeSet === systemTheme() ? undefined : themeSet); // Elegir el mismo del sistema vuelve a seguirlo.
        applyTheme();
      });
    }
  });
}

// Mientras se publica una versión, un estilo o un script puede dar 404 unos segundos, y el servidor manda guardar ese error un año:
// la página quedaría rota para siempre. Se pide de nuevo sin usar lo guardado y se recarga, una sola vez por archivo.
addEventListener(
  "error",
  async ({ target }) => {
    const url = target.href ?? target.src;
    if (!url?.startsWith(`${location.origin}/_astro/`)) return;
    const key = `archivolocal-retry:${url}`;
    if (sessionStorage.getItem(key)) return;
    for (const seconds of [0, 2, 4, 8]) {
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      const response = await fetch(url, { cache: "reload" }).catch(() => null);
      if (!response?.ok) continue;
      await response.arrayBuffer(); // Hasta leerlo entero, el navegador no reemplaza el error guardado.
      // Lo que falló puede ser algo que ese archivo importa: el service worker, ya activo al recargar, también lo pide de nuevo.
      const ready = navigator.serviceWorker?.register("/sw.js").then(() => navigator.serviceWorker.ready);
      await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 3000))]).catch(() => {});
      if (["queue", "done"].includes(document.body?.dataset.state)) return; // Recargar borraría los archivos que la persona ya agregó.
      sessionStorage.setItem(key, "1");
      location.reload();
      return;
    }
  },
  true, // Los errores de carga no suben hasta window: solo se ven en la captura.
);
