// Ajustes de la herramienta de imágenes.
import { t } from "./messages.js";
import { $, resetControls, setText } from "./shared-ui.js";

const STORE = "audiolocal-image";
const { preset, task } = $("optionsSection").dataset; // Vacíos en la página general
const formatRadios = [...document.querySelectorAll('input[name="imageFormat"]')];
const qualityRadios = [...document.querySelectorAll('input[name="imageQuality"]')];
const sizeInputs = [$("imageWidth"), $("imageHeight")];

const checked = (radios) => radios.find((radio) => radio.checked)?.value;
const check = (radios, value) => {
  const radio = radios.find((candidate) => candidate.value === value);
  if (radio) radio.checked = true;
};
const pixels = (input) => (input.checkValidity() ? Number(input.value) : 0);

export const imageSettings = {
  radios: [...formatRadios, ...qualityRadios],
  sizeInputs,
  canWebp: true,

  /** Ancho y alto van en 0 si no hay límite. */
  get() {
    return { format: checked(formatRadios), quality: checked(qualityRadios), width: pixels(sizeInputs[0]), height: pixels(sizeInputs[1]) };
  },

  /** Marca las medidas mal escritas, o la que falta si `required`, y devuelve el primer campo por corregir. */
  invalidSize(required = false) {
    for (const input of sizeInputs) input.removeAttribute("aria-invalid");
    const wrong = sizeInputs.filter((input) => !input.checkValidity());
    const missing = required && !wrong.length;
    if (missing) wrong.push(sizeInputs[0]);
    for (const input of wrong) input.setAttribute("aria-invalid", "true");
    setText($("sizeError"), missing ? t.imageNoSize : wrong.length ? t.imageSizeInvalid : "");
    return wrong[0];
  },

  save() {
    if (preset || task) return; // Lo elegido en la página de una conversión no es una preferencia para las demás.
    const { format, quality } = this.get(); // Las medidas son de unas imágenes, no una preferencia
    try {
      localStorage.setItem(STORE, JSON.stringify({ format, quality }));
    } catch (err) {
      console.warn("No se pudieron guardar las preferencias:", err);
    }
  },

  load() {
    resetControls(this.radios);
    for (const input of sizeInputs) input.value = "";
    if (preset || task) return;
    try {
      const { format, quality } = JSON.parse(localStorage.getItem(STORE)) ?? {};
      check(formatRadios, format);
      check(qualityRadios, quality);
    } catch (err) {
      console.warn("No se pudieron cargar las preferencias guardadas:", err);
    }
  },

  /** Safari abre WEBP, pero no lo crea: entrega un PNG sin avisar. */
  async prepare() {
    const canvas = new OffscreenCanvas(1, 1);
    canvas.getContext("2d");
    this.canWebp = (await canvas.convertToBlob({ type: "image/webp" })).type === "image/webp";
    if (this.canWebp) return;
    setText($("autoNote"), t.imageAutoNoWebp);
    const radio = formatRadios.find(({ value }) => value === "webp");
    if (radio.checked) check(formatRadios, "auto");
    radio.disabled = true;
    radio.closest("label").querySelector("[data-detail]").textContent = t.unavailableHere;
  },

  /** `size` es la medida en que saldrá la imagen a la vista: se lee en el campo que se deje vacío. */
  sync(size) {
    $("imageQualityField").hidden = checked(formatRadios) === "png"; // PNG no pierde calidad: no hay qué elegir
    sizeInputs[0].placeholder = size?.width ?? "";
    sizeInputs[1].placeholder = size?.height ?? "";
  },
};
