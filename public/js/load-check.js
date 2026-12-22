// Script clásico aparte: si falla el módulo de la herramienta, este sigue funcionando y avisa en vez de dejar la página muerta.
// Va antes del contenido: si llega un archivo de la portada (src/scripts/handoff.js), "Abriendo…" se ve desde el primer cuadro.
const root = document.documentElement;
root.classList.toggle("is-opening", location.hash.startsWith("#archivos="));
addEventListener("load", () => {
  if (document.body.dataset.state) return;
  root.classList.remove("is-opening");
  document.getElementById("loadError").hidden = false;
});
