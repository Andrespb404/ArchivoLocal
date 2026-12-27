// Utilidades de interfaz comunes a todas las herramientas.
import { Zip, ZipPassThrough } from "fflate";
import { countError, countStep } from "./counter.js";
import { openWith, takeFiles, toolFor } from "./handoff.js";
import { t } from "./messages.js";

export const ZIP_MAX_BYTES = 4 * 1024 ** 3;
const ZIP_FLUSH_BYTES = 32 * 1024 ** 2;
const ROW_LEAVE_MS = 220;
const DONATE_STORE = "audiolocal-donate";
const DONATE_EVERY_MS = 30 * 24 * 60 * 60 * 1000;
const DONATE_DELAY_MS = 1200; // La descarga empieza primero: el aviso no debe taparla.
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";

export const $ = (id) => document.getElementById(id);

export function setText(element, text) {
  // Evita que los lectores de pantalla repitan un estado que no cambió.
  if (element.textContent !== text) element.textContent = text;
}

export function showToast(message, type = "info") {
  const toast = $("toast");
  toast.textContent = message;
  toast.className = `toast ${type} show`;
  clearTimeout(toast.timeoutId);
  toast.timeoutId = setTimeout(() => toast.classList.remove("show"), 4000);
}

/** Mantiene la pantalla encendida hasta llamar a lo que devuelve: al apagarse, el celular pausa la conversión. */
function keepAwake() {
  let lock;
  let done = false;
  // El navegador suelta la pantalla al cambiar de pestaña: se pide otra vez al volver.
  const request = async () => {
    if (document.hidden) return;
    lock = await navigator.wakeLock?.request("screen").catch(console.warn); // Con poca batería puede negarse
    if (done) lock?.release();
  };
  document.addEventListener("visibilitychange", request);
  request();
  return () => {
    done = true;
    document.removeEventListener("visibilitychange", request);
    lock?.release();
  };
}

let pageTitle;
let letSleep = null;
/** Avance junto a "Cancelar" y en el título de la pestaña: la fila puede quedar fuera de la vista. Sin `label`, no hay nada en curso. */
export function showRun(label, percent, ready = "") {
  pageTitle ??= document.title;
  $("run").hidden = !label;
  if (label) letSleep ??= keepAwake();
  else letSleep = letSleep?.();
  if (label) {
    setText($("runLabel"), percent ? `${label} · ${percent}%` : label);
    $("run").style.setProperty("--p", percent / 100);
  }
  const status = label ? `${percent ? `${percent}% · ` : ""}${label}` : ready;
  const title = status ? `${status} · ArchivoLocal` : pageTitle;
  if (document.title !== title) document.title = title;
}

/** Invita a donar tras una descarga, cuando el usuario ya tiene lo suyo. Si no se puede recordar la fecha, no se muestra: saldría siempre. */
function inviteToDonate() {
  const dialog = $("donateDialog");
  if (!dialog?.showModal || document.body.dataset.state !== "done") return;
  // Con archivos por descargar uno a uno, taparía el siguiente botón.
  if (document.querySelector('#queueList [data-action="download"]:not([hidden], .is-saved)')) return;
  try {
    if (Date.now() - Number(localStorage.getItem(DONATE_STORE)) < DONATE_EVERY_MS) return;
    localStorage.setItem(DONATE_STORE, Date.now());
  } catch {
    return;
  }
  // Los eventos van aquí y no al cargar: el worker de PDF también importa este archivo y no tiene página.
  dialog.addEventListener("click", (event) => {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    // Sin closedby: Chrome en Android cierra al levantar el dedo, y el clic del mismo toque activa lo que haya debajo.
    // Con el teclado, las coordenadas del clic no sirven: por eso también se mira el destino.
    const outside = event.target === dialog && (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
    if (outside || event.target.closest("a, button")) dialog.close();
  });
  dialog.showModal();
}

export function saveFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  countStep("download");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  setTimeout(inviteToDonate, DONATE_DELAY_MS);
}

// shortcut: fflate no escribe ZIP64, así que el total se limita a 4 GB; cambiar de librería si hace falta más.
export async function zipBlobs(files) {
  // Se lee y se escribe por partes: en Blobs, el navegador puede pasar a disco lo que no quepa en memoria.
  const parts = [];
  let chunks = [];
  let buffered = 0;
  const flush = () => {
    parts.push(new Blob(chunks));
    chunks = [];
    buffered = 0;
  };
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
    buffered += chunk.length;
    if (buffered >= ZIP_FLUSH_BYTES) flush();
  });
  for (const { name, blob } of files) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      entry.push(value ?? new Uint8Array(0), done);
      if (done) break;
    }
  }
  zip.end();
  flush();
  return new Blob(parts, { type: "application/zip" });
}

// Lee el token para que el JS y el CSS siempre coincidan sobre "reducir movimiento".
const motionEnabled = () => getComputedStyle(document.documentElement).getPropertyValue("--rise").trim() !== "0px";

// El DOM se limpia con un temporizador: si la pestaña no pinta, la animación no terminaría nunca.
export function animateRowOut(row) {
  row.inert = true;
  const style = getComputedStyle(row);
  const keyframes = { opacity: [1, 0] };
  if (motionEnabled()) {
    Object.assign(keyframes, {
      height: [`${row.offsetHeight}px`, "0px"],
      minHeight: [style.minHeight, "0px"],
      paddingTop: [style.paddingTop, "0px"],
      paddingBottom: [style.paddingBottom, "0px"],
      marginBottom: [style.marginBottom, "0px"],
    });
  }
  row.animate(keyframes, { duration: ROW_LEAVE_MS, easing: EASE, fill: "forwards" });
  setTimeout(() => row.remove(), ROW_LEAVE_MS);
}

// El texto visible va al inicio de la etiqueta, para que el control por voz lo encuentre.
export function setRowButton(button, label, fileName) {
  setText(button, label);
  button.setAttribute("aria-label", `${label} ${fileName}`);
}

/** Lo que se le pide al selector. En iPhone y iPad, si la lista no nombra HEIC, Fotos entrega la copia en JPG que hace iOS. */
export function pickable(accept, { userAgent, platform, maxTouchPoints } = navigator) {
  const isIos = /iPhone|iPad/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
  return isIos ? accept.replace(/,(\.|image\/)hei[cf]/g, "") : accept;
}

/** Selector de archivos y arrastre en toda la página: soltar fuera de la tarjeta no debe navegar al archivo. */
export function bindFilePicker(onFiles, dropText) {
  const fileInput = $("fileInput");
  const title = $("dropzoneTitle");
  const openPicker = () => fileInput.click();
  fileInput.accept = pickable(fileInput.accept);
  const receive = (files) => {
    if (files.length) countStep("add");
    onFiles(files);
  };
  $("dropzone").addEventListener("click", openPicker);
  $("btnAddMore")?.addEventListener("click", openPicker);
  fileInput.addEventListener("change", () => {
    receive(fileInput.files);
    fileInput.value = "";
  });
  // El menú ya deja elegir mientras esta página termina de cargar.
  if (fileInput.files.length) queueMicrotask(() => fileInput.dispatchEvent(new Event("change")));

  let idleText = title.textContent;
  const setDragging = (dragging) => {
    // El texto puede cambiar según el modo: se recuerda el que había al empezar a arrastrar.
    if (dragging && !document.body.classList.contains("drag-over")) idleText = title.textContent;
    document.body.classList.toggle("drag-over", dragging);
    setText(title, dragging ? dropText : idleText);
  };
  const carriesFiles = (event) => event.dataTransfer?.types.includes("Files");
  document.addEventListener("dragover", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setDragging(true);
  });
  document.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) setDragging(false);
  });
  document.addEventListener("drop", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    setDragging(false);
    receive(event.dataTransfer.files);
  });

  takeFiles().then((files) => {
    const [pdf, image] = ["pdf", "image"].map((tool) => document.querySelector(`nav a[data-nav="${tool}"]`).pathname);
    // Una portada abierta desde antes de existir la herramienta de imágenes las sigue mandando a la de PDF.
    if (files && location.pathname === pdf && toolFor(files) === "image") return openWith(files, image);
    document.documentElement.classList.remove("is-opening"); // Ya no se está abriendo nada: vuelve el botón
    if (files) receive(files);
    else if (files === undefined) {
      showToast(t.filesLost, "warning");
      countError("reject", t.filesLost);
    }
  });
}

/** Le pasa un trabajo a un worker y espera su resultado. Cancelar lo termina, aunque esté a mitad. */
export function runWorker(worker, job, { onItem = () => {}, onProgress = () => {}, signal } = {}, failure = t.conversionFailed) {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener("abort", stop);
      worker.terminate();
    };
    const stop = () => {
      finish();
      reject(signal.reason);
    };
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) return stop(); // Cancelaron antes de llegar aquí
    worker.onmessage = ({ data }) => {
      if (data.type === "item") onItem(data.index);
      else if (data.type === "progress") onProgress(data.value, data.stage);
      else {
        finish();
        if (data.type === "done") resolve(data.result);
        else reject(new UserError(data.message ?? failure));
      }
    };
    worker.onerror = (event) => {
      console.error(event.message);
      finish();
      reject(new UserError(event.message ? t.outOfMemory : t.reloadNeeded)); // Sin mensaje, el archivo del worker no cargó
    };
    worker.postMessage(job);
  });
}

/** Vuelve los controles a como vienen en la página: el navegador puede restaurar los de antes al recargar. */
export function resetControls(controls) {
  for (const control of controls) {
    if (control.tagName === "SELECT") control.value = ([...control.options].find((option) => option.defaultSelected) ?? control.options[0]).value;
    else if (control.type === "number") control.value = control.defaultValue;
    else control.checked = control.defaultChecked;
  }
}

/** Error cuyo texto ya está pensado para mostrarse al usuario. */
export class UserError extends Error {}
