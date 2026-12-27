// Ajustes de la herramienta de video.
import { validateFile } from "./audio.js";
import { countError } from "./counter.js";
import { t } from "./messages.js";
import { $, UserError, resetControls, setText, showToast } from "./shared-ui.js";

const STORE = "audiolocal-video";
const { preset, task } = $("optionsSection").dataset; // Vacíos en la página general
const containerRadios = [...document.querySelectorAll('input[name="videoContainer"]')];
const qualityRadios = [...document.querySelectorAll('input[name="videoQuality"]')];
const heightSelect = $("videoHeight");
const maxInput = $("videoMax"); // Tampoco se guarda: es el límite de un envío
// Girar y los cambios del sonido no se guardan: son ediciones de un video, no preferencias.
const rotateSelect = $("videoRotate");
const muteCheckbox = $("videoMute");
const normalizeCheckbox = $("normalize");
const fadeInSelect = $("fadeIn");
const fadeOutSelect = $("fadeOut");
const soundEdits = [normalizeCheckbox, fadeInSelect, fadeOutSelect];

const soundtrackInput = $("soundtrackInput");
let soundtrack = null; // { file, duration }: audio que reemplaza al de los videos

/** Cambia el audio nuevo y avisa al editor por la casilla de silencio: uno y otra se excluyen. */
function setSoundtrack(file) {
  soundtrack = file && { file };
  if (file) muteCheckbox.checked = false;
  muteCheckbox.dispatchEvent(new Event("change"));
}

function rejectSoundtrack(message) {
  showToast(message, "error");
  countError("reject", message);
}

// Antes que el editor: cuando este lea los ajustes, ya no debe haber audio nuevo.
// Con "?." porque la página de audio también carga este módulo, sin estos controles.
muteCheckbox?.addEventListener("change", () => {
  if (muteCheckbox.checked) soundtrack = null;
});

$("btnSoundtrack")?.addEventListener("click", () => soundtrackInput.click());
$("btnSoundtrackClear")?.addEventListener("click", () => {
  setSoundtrack(null);
  $("btnSoundtrack").focus();
});
soundtrackInput?.addEventListener("change", async () => {
  const [file] = soundtrackInput.files;
  soundtrackInput.value = "";
  if (!file) return;
  const rejection = validateFile(file, "audio");
  if (rejection) return rejectSoundtrack(rejection);
  // Vale desde ya: si se convierte mientras se comprueba, no debe salir con el sonido anterior.
  setSoundtrack(file);
  $("btnSoundtrackClear").focus();
  try {
    const { probeMedia } = await import("./video.js");
    const { duration } = await probeMedia(file, "audio");
    if (soundtrack?.file !== file) return;
    soundtrack.duration = duration;
    muteCheckbox.dispatchEvent(new Event("change"));
  } catch (err) {
    console.warn(err);
    if (soundtrack?.file !== file) return;
    setSoundtrack(null);
    $("btnSoundtrack").focus();
    rejectSoundtrack(err instanceof UserError ? err.message : t.unreadable);
  }
});

const checked = (radios) => radios.find((radio) => radio.checked)?.value;

function checkRadio(radios, value) {
  const radio = radios.find((candidate) => candidate.value === value);
  if (radio) radio.checked = true;
}

let qualityChosen = false;
let lowered = false;
for (const radio of qualityRadios) radio.addEventListener("change", () => (qualityChosen = true));
// Baja se eligió con la resolución anterior: con otra, Media puede bastar. "?." por la página de audio.
heightSelect?.addEventListener("change", () => videoSettings.restoreQuality());

export const videoSettings = {
  controls: [...containerRadios, ...qualityRadios, heightSelect, maxInput, rotateSelect, muteCheckbox, ...soundEdits],

  get() {
    return {
      container: checked(containerRadios),
      quality: maxInput.value ? "same" : checked(qualityRadios), // Con un tamaño máximo, la calidad sale de él
      height: Number(heightSelect.value),
      max: Number(maxInput.value),
      rotate: Number(rotateSelect.value),
      mute: muteCheckbox.checked,
      normalize: normalizeCheckbox.checked,
      fadeIn: Number(fadeInSelect.value),
      fadeOut: Number(fadeOutSelect.value),
      soundtrack,
    };
  },

  /** Pasa de Media a Baja, salvo que el usuario ya haya elegido una calidad. */
  lowerQuality() {
    if (qualityChosen || checked(qualityRadios) !== "medium") return false;
    checkRadio(qualityRadios, "low");
    lowered = true;
    return true;
  },

  /** ¿Baja la puso la página, y no el usuario? */
  isLowered: () => lowered && !qualityChosen,

  /** Baja se eligió por un video concreto: con otros archivos se vuelve a Media. */
  restoreQuality() {
    if (lowered && !qualityChosen) checkRadio(qualityRadios, "medium");
    lowered = false;
  },

  save() {
    if (preset) return; // Lo elegido en la página de una conversión no es una preferencia para las demás.
    const { container, height } = this.get();
    const quality = checked(qualityRadios);
    try {
      localStorage.setItem(STORE, JSON.stringify({ container, quality, height }));
    } catch (err) {
      console.warn("No se pudieron guardar las preferencias:", err);
    }
  },

  load() {
    resetControls(this.controls);
    try {
      // En la página de una tarea, parte queda bajo "Más opciones": una resolución guardada achicaría el video sin aviso.
      const settings = !task && JSON.parse(localStorage.getItem(STORE));
      if (settings) {
        checkRadio(containerRadios, settings.container);
        checkRadio(qualityRadios, settings.quality);
        if ([...heightSelect.options].some((option) => option.value === String(settings.height))) heightSelect.value = settings.height;
      }
    } catch (err) {
      console.warn("No se pudieron cargar las preferencias guardadas:", err);
    }
    checkRadio(containerRadios, preset); // El destino de la página gana a la preferencia
  },

  async prepare() {
    const { availableContainers } = await import("./video.js");
    const available = await availableContainers();
    for (const radio of containerRadios) {
      radio.disabled = !available[radio.value];
      if (radio.disabled) radio.closest("label").querySelector("[data-detail]").textContent = t.unavailableHere;
    }
    if (containerRadios.find((radio) => radio.checked)?.disabled) {
      const usable = containerRadios.find((radio) => !radio.disabled);
      if (usable) usable.checked = true;
    }
    // Sin codificadores aún se puede copiar el video a otro contenedor, por eso solo se avisa.
    $("videoNote").hidden = containerRadios.some((radio) => !radio.disabled);
  },

  sync() {
    for (const control of soundEdits) control.disabled = muteCheckbox.checked;
    if (!maxInput.validity.valid) maxInput.value = maxInput.validity.badInput ? "" : maxInput.validity.rangeOverflow ? maxInput.max : maxInput.min;
    for (const radio of qualityRadios) radio.disabled = Boolean(maxInput.value);
    $("maxNote").hidden = !maxInput.value;
    $("btnSoundtrack").hidden = Boolean(soundtrack);
    $("soundtrackChosen").hidden = !soundtrack;
    setText($("soundtrackName"), soundtrack?.file.name ?? "");
  },
};
