import { totalConversions } from "./counter.js";
import { openWith, toolFor } from "./handoff.js";
import { t } from "./messages.js";
import { bindFilePicker, showToast } from "./shared-ui.js";

document.body.dataset.state = "empty"; // Como en las herramientas: al arrastrar se resalta el recuadro, sin tapar la página.

bindFilePicker((files) => {
  if (!files.length) return;
  const tool = toolFor(files);
  if (!tool) return showToast(t.noToolForFile, "warning");
  const link = document.querySelector(`nav a[data-nav="${tool}"]`);
  // Sin conexión, el service worker muestra la portada en lugar de una herramienta que no está guardada.
  if (link.pathname === location.pathname) return showToast(t.toolNotSaved, "warning");
  openWith(files, link.pathname);
}, t.dropHere);

// Solo se ofrece, sin redirigir: los buscadores y quien prefiera el español se quedan aquí.
const inEnglish = document.getElementById("inEnglish");
if (inEnglish) inEnglish.hidden = !navigator.language.startsWith("en");

totalConversions().then((total) => {
  if (!total) return;
  const line = document.getElementById("totalLine");
  line.textContent = t.totalConverted(total.toLocaleString(t.locale));
  line.hidden = false;
});
