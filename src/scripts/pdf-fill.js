// Rellenar los campos de un formulario PDF, escribiendo sobre la página. Los campos los crea pdf.js (drawForm).
// Lo escrito se guarda por archivo: el documento a la vista se cierra al pasar a otro.

const saved = new WeakMap(); // File → Map del id de cada campo a { value }

export const valuesOf = (item) => saved.get(item.file) ?? new Map();
export const hasValues = (item) => valuesOf(item).size > 0;

/** Pone en un documento recién abierto lo que ya se había escrito en ese archivo. */
export function restoreValues(item, pdf) {
  for (const [id, entry] of valuesOf(item)) pdf.annotationStorage.setValue(id, { ...entry });
}

const layer = document.createElement("div");
layer.className = "form-layer";
layer.setAttribute("role", "group");
let open = null; // { item, pdf, form: { div, width }, stage, label }
let wantsFocus = false;
let onChange = () => {};

// pdf.js mide los campos en puntos: necesita saber cuántos píxeles ocupa cada uno.
new ResizeObserver(([entry]) => open && layer.style.setProperty("--total-scale-factor", entry.contentRect.width / open.form.width)).observe(layer);

// pdf.js ya guardó el valor cuando llegan aquí. No sirve mirar solo lo que tiene guardado: al dibujar una opción marcada también la anota.
for (const type of ["input", "change"]) {
  layer.addEventListener(type, () => {
    if (!open) return; // Al quitar un campo a medio escribir, Chrome avisa otra vez de un cambio ya guardado.
    saved.set(open.item.file, new Map(open.pdf.annotationStorage));
    onChange();
  });
}

export const startFill = (changed) => (onChange = changed);

function focusFirst() {
  const field = [...layer.querySelectorAll("input:enabled, textarea:enabled, select:enabled")].find((control) => control.getClientRects().length); // Hay formularios con campos ocultos.
  if (!field) return;
  wantsFocus = false;
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center", inline: "nearest" });
}

/** Lleva al primer campo, aunque su página todavía no esté dibujada. */
export function goToForm() {
  wantsFocus = true;
  if (open) focusFirst();
}

/** Pone los campos sobre la página, o los retira si no se está rellenando. Con los mismos campos no hace nada: quien escribe perdería el foco. */
export function showForm(next) {
  if (open?.form === next?.form) return;
  open = null;
  layer.remove();
  open = next;
  if (!next) return;
  const { width, height } = next.stage.querySelector("canvas");
  layer.style.setProperty("--ratio", width / height);
  next.stage.style.setProperty("--points", next.form.width);
  layer.setAttribute("aria-label", next.label);
  layer.replaceChildren(next.form.div);
  next.stage.append(layer);
  next.stage.scrollTo(0, 0);
  if (wantsFocus) focusFirst();
}
