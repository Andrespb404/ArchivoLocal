// Menú lateral: grupos que se despliegan de a uno y, en pantallas angostas, el panel que lo muestra completo.
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const wide = matchMedia("(min-width: 1024px)");
const groups = [...document.querySelectorAll("[data-group]")];
const openMenu = $("openMenu");

for (const button of groups) {
  button.addEventListener("click", () => {
    const mini = wide.matches && root.dataset.menu === "mini";
    const open = mini || button.getAttribute("aria-expanded") !== "true";
    if (mini) root.dataset.menu = "open"; // Contraído, un toque en el ícono abre el menú en ese grupo.
    $("menuFold").setAttribute("aria-expanded", String(root.dataset.menu !== "mini"));
    for (const other of groups) other.setAttribute("aria-expanded", String(other === button && open));
  });
}

function showPanel(open) {
  root.classList.toggle("menu-open", open);
  openMenu.setAttribute("aria-expanded", String(open));
  // Lo que queda debajo del panel no debe recibir el foco.
  for (const covered of [$("skipLink"), $("topBar"), $("content"), $("consent")]) covered.inert = open;
}

openMenu.addEventListener("click", () => {
  showPanel(true);
  $("closeMenu").focus();
});
const closePanel = () => {
  if (!root.classList.contains("menu-open")) return;
  showPanel(false);
  openMenu.focus();
};
$("closeMenu").addEventListener("click", closePanel);
addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closePanel();
  // Contraído, la lista que sale al lado tapa el editor: se oculta hasta que salga el cursor o el foco.
  for (const group of document.querySelectorAll(".group:is(:hover, :focus-within)")) group.classList.add("is-shut");
});
for (const group of document.querySelectorAll(".group")) {
  for (const leaving of ["pointerleave", "focusout"]) group.addEventListener(leaving, () => group.classList.remove("is-shut"));
}
wide.addEventListener("change", () => showPanel(false));
addEventListener("pageshow", ({ persisted }) => persisted && showPanel(false));

$("menuDrop")?.addEventListener("click", () => {
  if (root.classList.contains("menu-open")) closePanel();
  $("fileInput").click();
});
