import { countError, totalConversions } from "./counter.js";
import { openWith, toolFor } from "./handoff.js";
import { t } from "./messages.js";
import { bindFilePicker, showToast } from "./shared-ui.js";

document.body.dataset.state = "empty"; // Como en las herramientas: al arrastrar se resalta el recuadro, sin tapar la página.

const stopOpening = () => document.documentElement.classList.remove("is-opening");

bindFilePicker((files) => {
  if (!files.length) return;
  const tool = toolFor(files);
  if (!tool) {
    countError("reject", t.noToolForFile);
    return showToast(t.noToolForFile, "warning");
  }
  const link = document.querySelector(`nav a[data-nav="${tool}"]`);
  // Sin conexión, el service worker muestra la portada en lugar de una herramienta que no está guardada.
  if (link.pathname === location.pathname) return showToast(t.toolNotSaved, "warning");
  document.documentElement.classList.add("is-opening");
  // Si se detiene la carga, la portada sigue abierta: el botón debe volver.
  openWith(files, link.pathname).finally(() => setTimeout(stopOpening, 10_000));
}, t.dropHere);
// Al volver con Atrás, el navegador puede mostrar la portada tal como quedó.
addEventListener("pageshow", ({ persisted }) => persisted && stopOpening());

// Solo se ofrece, sin redirigir: los buscadores y quien prefiera el español se quedan aquí.
const inEnglish = document.getElementById("inEnglish");
if (inEnglish) inEnglish.hidden = !navigator.language.startsWith("en");

totalConversions().then((total) => {
  if (!total) return;
  const line = document.getElementById("totalLine");
  line.textContent = t.totalConverted(total.toLocaleString(t.locale));
  line.hidden = false;
});

// Los dibujos cuentan su historia una vez al verse, y otra al pasar el cursor si ya terminó.
const play = (art) => {
  art.classList.remove("play");
  void art.getBoundingClientRect(); // Sin este reflujo el navegador no reinicia la animación.
  art.classList.add("play");
};
const seen = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    seen.unobserve(target);
    play(target);
  }
}, { threshold: 0.6 });
for (const art of document.querySelectorAll(".cat .art")) {
  seen.observe(art);
  const replay = () => {
    const busy = art.getAnimations({ subtree: true }).some((a) => a.animationName && a.playState === "running");
    if (art.classList.contains("play") && !busy) play(art);
  };
  art.closest(".cat").addEventListener("pointerenter", replay);
}

// El video arranca solo, sin sonido, salvo que la persona haya pedido menos movimiento. Siempre se puede pausar.
const demo = document.getElementById("demo");
const toggle = document.getElementById("demoToggle");
const showToggle = () => (toggle.textContent = demo.paused ? toggle.dataset.play : toggle.dataset.pause);
demo.addEventListener("play", showToggle);
demo.addEventListener("pause", showToggle);
// Sin conexión queda la imagen: el botón no tendría qué mostrar.
const hideToggle = () => (toggle.hidden = true);
if (demo.error) hideToggle();
demo.addEventListener("error", hideToggle);
toggle.addEventListener("click", () => (demo.paused ? demo.play().catch(showToggle) : demo.pause()));
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) demo.play().catch(showToggle);
