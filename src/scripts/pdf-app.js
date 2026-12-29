// Interfaz de la herramienta de PDF. Reutiliza la cola y las filas de las demás herramientas.
import { formatBytes } from "./audio.js";
import { t } from "./messages.js";
import {
  compressPdf,
  drawForm,
  fillPdf,
  imagesToPdf,
  inspectPdf,
  mergePdfs,
  numberPages,
  openWithPdfJs,
  organizePdf,
  pdfToImages,
  protectPdf,
  readPdf,
  redactPdf,
  renderPage,
  splitPdf,
  stampPdf,
  unlockPdf,
} from "./pdf.js";
import { countConversions, countError, countStep } from "./counter.js";
import { createDownloads } from "./downloads.js";
import { toolLink } from "./handoff.js";
import { imageForPdf } from "./open-image.js";
import { goToForm, hasValues, restoreValues, showForm, startFill, valuesOf } from "./pdf-fill.js";
import { boxesOf, hasMarks, marksOf, marksToStamp, showMarks, startMarks, stopPhone } from "./pdf-marks.js";
import { STATUS, batchProgress, conversionLabel, countByStatus, createItem, errorSummary, hasUnsavedResults, moveItemUp, requeue, runQueue, stageLabel, uniqueName } from "./queue.js";
import { baseName, pageOrder, parseRanges } from "./ranges.js";
import { $, UserError, animateRowOut, bindFilePicker, pickable, resetControls, setRowButton, setText, showRun, showToast, zipBlobs } from "./shared-ui.js";

const MAX_PDF_SIZE = 200 * 1024 * 1024;
const STORE = "audiolocal-pdf";
const MODES = {
  "to-images": { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  "from-images": { accept: pickable(".jpg,.jpeg,.png,.webp,.avif,.heic,.heif,image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif"), ordered: true, kind: "image" },
  merge: { accept: ".pdf,application/pdf", ordered: true, kind: "pdf" },
  split: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  organize: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  compress: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  number: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  sign: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  redact: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  fill: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  ocr: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  protect: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
  unlock: { accept: ".pdf,application/pdf", ordered: false, kind: "pdf" },
};
// Modos con su propio panel de opciones (id `${modo}Options`).
const OPTION_PANELS = ["to-images", "from-images", "split", "organize", "compress", "number", "sign", "redact", "fill", "ocr", "protect", "unlock"];
// Modos en los que se pone algo sobre la página, y si un archivo ya lo tiene.
const ON_PAGE = { sign: hasMarks, redact: (item) => boxesOf(item).length > 0, fill: hasValues };

const tool = document.querySelector(".converter");
const modeRadios = [...document.querySelectorAll('input[name="pdfMode"]')];
const imageFormatRadios = [...document.querySelectorAll('input[name="imageFormat"]')];
const dpiSelect = $("pdfDpi");
const rangesInput = $("pdfRanges");
const rangesHintText = $("rangesHint").textContent;
const rangesJoin = $("pdfRangesJoin");
const imagePagesInput = $("pdfImagePages");
const imagePagesHintText = $("imagePagesHint").textContent;
const orderInput = $("pdfOrder");
const orderHintText = $("orderHint").textContent;
// Campo de páginas de cada modo que lo usa: se valida al escribir, antes de convertir.
const PAGE_FIELDS = {
  split: [rangesInput, "rangesHint", rangesHintText],
  organize: [orderInput, "orderHint", orderHintText],
  "to-images": [imagePagesInput, "imagePagesHint", imagePagesHintText],
};
const numberStart = $("pdfNumberStart");
const password = $("pdfPassword");
const passwordRepeat = $("pdfPasswordRepeat");
const passwordHintText = $("passwordHint").textContent;
const unlockPassword = $("pdfUnlockPassword");
const pageGrid = $("pageGrid");
const thumbTemplate = $("pageThumbTemplate");
const previewStage = $("previewStage");
const pagesLabel = $("pageGridLabel").textContent;
// shortcut: con más páginas se usa el campo de texto; para miles de miniaturas habría que virtualizar la lista.
const MAX_THUMBS = 500;
// Lado mayor de la página a la vista: nítida en pantallas 2x, y unos 7 MB de memoria.
const PREVIEW_PIXELS = 1600;
// Al rellenar, la página ocupa todo el ancho, para poder leer los campos.
const FORM_PIXELS = 2400;
const ANY_ACCEPT = pickable($("fileInput").accept); // Sin archivos, sirve cualquiera: la herramienta se elige después.
const queueList = $("queueList");
const rowTemplate = $("queueRowTemplate");
const btnConvert = $("btnConvert");
const btnCancel = $("btnCancel");
const btnZip = $("btnZip");
const btnClear = $("btnClear");
const btnAgain = $("btnAgain");

const items = [];
const downloads = createDownloads({ items, combined: () => combined, updateRow, updateState });
const rows = new Map();
const imageCopies = new WeakMap(); // Imágenes ya abiertas para el PDF. Por archivo: al pasar por otra herramienta la fila se crea de nuevo.
let nextId = 1;
let analysis = Promise.resolve();
let converting = null;
let earlier = new Set(); // Los que ya estaban listos cuando empezó
let combined = null; // Resultado único de "unir" e "imágenes a PDF": { blob, name, downloaded }
let parked = []; // Archivos que no sirven para el modo actual: vuelven si el usuario regresa a uno que los admita.
let chosen = null; // Archivo elegido con "Ver" cuando hay varios.
let view = null; // Documento a la vista: { item, pdf, page, shown, asForm, form, observer, near, removed, closed, drawing, painting }
let editing = false; // Organizar: las miniaturas del PDF a la vista se pueden mover, girar y quitar.
let announceTimer = null;
let dragged = null;

const currentMode = () => modeRadios.find((radio) => radio.checked).value;
const mode = () => MODES[currentMode()];
const { preset, task } = $("optionsSection").dataset; // Vacíos en la página general
const modesBox = $("pdfOthers") ?? $("pdfModes"); // En la página de una tarea, las demás herramientas van plegadas
/** "Girar PDF" usa la herramienta de organizar, y "Agregar texto", la de firmar, pero se presentan como lo que son. */
const shownMode = () => (task && currentMode() === preset ? task : currentMode());

function kindOf(file) {
  if (/^image\/(jpeg|png|webp|avif|hei[cf])$/.test(file.type) || /\.(jpe?g|png|webp|avif|hei[cf])$/i.test(file.name)) return "image";
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name) ? "pdf" : null;
}

function validate(file) {
  const kind = kindOf(file);
  if (mode().kind === "image") return kind === "image" ? null : t.imageFormats;
  if (kind !== "pdf") return t.pdfInvalid;
  return file.size > MAX_PDF_SIZE ? t.pdfTooLarge : null;
}

function rowMeta(item) {
  if (item.status === STATUS.ERROR) return item.error;
  if (item.status === STATUS.ANALYZING) return t.analyzing;
  // Al unir, el porcentaje de un archivo no dice nada: el avance es el del conjunto.
  if (item.status === STATUS.CONVERTING) return stageLabel(mode().ordered ? { stage: item.stage } : item);
  const size = formatBytes(item.file.size);
  if (item.status === STATUS.DONE && item.result) {
    const { count, blob, before, note } = item.result;
    const size = before ? `${formatBytes(blob.size)} (${t.before(formatBytes(before))})` : formatBytes(blob.size);
    return [`${t.filesCreated(count)} · ${size}`, note].filter(Boolean).join(" · ");
  }
  return [item.meta?.pages && t.pagesCount(item.meta.pages), item.meta?.encrypted && (item.meta.pages === null ? t.pdfLocked : t.pdfRestricted), size].filter(Boolean).join(" · ");
}

function createRow(item, order = 0) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  const { name } = item.file;
  row.dataset.id = item.id;
  row.style.setProperty("--i", Math.min(order, 8));
  const nameField = row.querySelector('[data-field="name"]');
  nameField.textContent = name;
  nameField.title = name;
  row.querySelector('[data-field="progress"]').setAttribute("aria-label", t.progressOf(name));
  setRowButton(row.querySelector('[data-action="play"]'), t.view, name);
  setRowButton(row.querySelector('[data-action="retry"]'), t.retry, name);
  setRowButton(row.querySelector('[data-action="remove"]'), t.remove, name);
  setRowButton(row.querySelector('[data-action="up"]'), t.moveUp, name);
  rows.set(item.id, row);
  queueList.append(row);
  return row;
}

function updateRow(item) {
  const row = rows.get(item.id) ?? createRow(item);
  const busy = item.status === STATUS.CONVERTING;
  const isError = item.status === STATUS.ERROR;
  const hasOwnResult = item.status === STATUS.DONE && Boolean(item.result);

  row.classList.toggle("is-busy", busy);
  row.classList.toggle("is-done", item.status === STATUS.DONE);
  row.classList.toggle("is-error", isError);
  row.style.setProperty("--p", item.progress / 100);
  const meta = row.querySelector('[data-field="meta"]');
  meta.textContent = rowMeta(item);
  const elsewhere = isError && toolLink(item.file);
  if (elsewhere) meta.append(" ", elsewhere);
  row.querySelector('[data-field="eq"]').hidden = !(busy || item.status === STATUS.ANALYZING);

  const progress = row.querySelector('[data-field="progress"]');
  progress.hidden = !busy;
  progress.value = item.progress;

  const action = (name) => row.querySelector(`[data-action="${name}"]`);
  action("download").hidden = !hasOwnResult;
  action("download").classList.toggle("is-saved", item.downloaded);
  setRowButton(action("download"), item.downloaded ? t.downloaded : t.download, item.file.name);
  action("retry").hidden = !(isError && item.retryable);
  action("up").hidden = !mode().ordered || items.indexOf(item) === 0 || Boolean(converting) || Boolean(combined);
  const canView = items.length > 1 && item.status !== STATUS.DONE && viewable(item);
  action("play").hidden = !canView;
  action("play").setAttribute("aria-pressed", String(view?.item === item));
  row.classList.toggle("is-selected", canView && view?.item === item);
  // Unir toma la lista al empezar: quitar un archivo a mitad no lo sacaría del resultado.
  action("remove").disabled = busy || (Boolean(converting) && mode().ordered);
}

const updateAllRows = () => items.forEach(updateRow);

/** Lo que entra en esta conversión: los que ya estaban listos no cuentan en el avance. */
const batch = () => items.filter((item) => !(earlier.has(item) && item.status === STATUS.DONE));

/** Se llama en cada avance: updateState haría de más. */
function renderRun() {
  if (!converting) return showRun("", 0, document.body.dataset.state === "done" ? $("filesTitle").textContent : "");
  const current = batch();
  const counts = countByStatus(current);
  const percent = batchProgress(current);
  const only = counts.done + counts.converting + counts.pending === 1 && current.find((item) => item.status === STATUS.CONVERTING);
  showRun(only ? only.stage || t.converting : conversionLabel(counts), percent);
}

const wrongPassword = (item) => item.status === STATUS.ERROR && item.retryable && Boolean(item.meta?.encrypted);

/** Una sola acción principal por estado, igual que en audio y video. */
function updateState() {
  const counts = countByStatus(items);
  const running = Boolean(converting);
  const hasWork = counts.pending + counts.analyzing > 0;
  let state = "queue";
  if (items.length === 0) state = "empty";
  else if ((counts.done > 0 || combined) && !hasWork && !running) state = "done";
  document.body.dataset.state = state;

  $("dropzone").hidden = state !== "empty";
  $("trustLine").hidden = state !== "empty";
  $("filesSection").hidden = state === "empty";
  $("actions").hidden = state === "empty";
  if (state === "empty") {
    parked = [];
    for (const [input] of Object.values(PAGE_FIELDS)) input.value = ""; // Eran las páginas del PDF anterior.
  }
  // Solo las herramientas que sirven para estos archivos: con una imagen, las de PDF dejarían la lista vacía.
  const kinds = [...items.map((item) => item.file), ...parked].filter((file) => file.size <= MAX_PDF_SIZE).map(kindOf);
  const fits = modeRadios.filter((radio) => kinds.includes(MODES[radio.value].kind));
  for (const radio of modeRadios) radio.closest("label").hidden = !fits.includes(radio);
  modesBox.hidden = running || state === "done" || !fits.some((radio) => !radio.checked);
  $("fileInput").accept = items.length ? mode().accept : ANY_ACCEPT;
  $("menuDrop").disabled = $("btnAddMore").hidden = running && mode().ordered; // Agregar uno ahora anularía el resultado.

  const currentModeName = currentMode();
  const onPage = Boolean(ON_PAGE[currentModeName]);
  syncView();
  syncMarks();
  if (tool.dataset.mode !== currentModeName) {
    tool.dataset.mode = currentModeName;
    // Para firmar, censurar o rellenar, en una columna, la página va antes que las opciones: es lo que se está editando.
    tool.querySelector(".side")[onPage ? "before" : "after"]($("pdfEditor"));
  }
  $("pdfEditor").hidden = !view || state !== "queue" || (running && editing);
  $("pagesPanel").hidden = !pageGrid.children.length;
  $("pagesPanel").classList.toggle("is-editing", editing);
  $("btnPdfsRotate").hidden = rotatable().length < 2;
  $("previewPanel").hidden = editing;
  // Con varios PDF, la lista puede quedar fuera de la vista: el título dice cuál se está cambiando.
  setText($("pageGridLabel"), editing && items.length > 1 ? `${pagesLabel}: ${view.item.file.name}` : pagesLabel);
  // Con miniaturas, el orden se cambia ahí. La página de una tarea siempre muestra su título.
  const byThumbs = currentModeName === "organize" && Boolean(view) && hasThumbs(view.item);
  // Las opciones salen con el editor: antes, este las empujaría justo cuando se van a tocar.
  $("optionsSection").hidden = state !== "queue" || running || !items.some((item) => item.meta) || (!preset && (byThumbs || currentModeName === "merge"));
  for (const panel of OPTION_PANELS) $(`${panel}Options`).hidden = currentModeName !== panel;
  $("organizeOptions").hidden ||= byThumbs;
  if (currentModeName === "fill") showFillOptions();
  rangesJoin.disabled = !rangesInput.value.trim(); // Todas las páginas en un solo PDF es el mismo archivo.

  btnConvert.hidden = running || !hasWork;
  const needsTwo = currentModeName === "merge" && counts.pending === 1;
  let badRanges = null;
  for (const [mode, [input, hintId, hintText]] of Object.entries(PAGE_FIELDS)) {
    // Con miniaturas, el campo de texto no se usa: lo que tenga escrito no debe bloquear Convertir.
    const uses = (item) => mode !== "organize" || !hasThumbs(item);
    const bad = currentModeName === mode && items.find((item) => item.status === STATUS.PENDING && uses(item) && !parseRanges(input.value, item.meta.pages));
    input.setAttribute("aria-invalid", String(Boolean(bad)));
    setText($(hintId), bad ? t.rangesInvalid(bad.meta.pages) : hintText);
    badRanges ||= bad;
  }
  // El campo de orden puede estar oculto por el PDF a la vista: si es lo que impide convertir, debe verse.
  if (badRanges && !running) $("optionsSection").hidden = $(`${currentModeName}Options`).hidden = false;
  // Si solo algunos se desbloquearon, el campo para corregir la contraseña de los demás debe seguir a la vista.
  if (currentModeName === "unlock" && !running && items.some(wrongPassword)) $("optionsSection").hidden = false;
  const mismatch = Boolean(passwordRepeat.value) && password.value !== passwordRepeat.value;
  passwordRepeat.setAttribute("aria-invalid", String(mismatch));
  setText($("passwordHint"), mismatch ? t.passwordMismatch : passwordHintText);
  const badOptions =
    (currentModeName === "protect" && (!password.value || password.value !== passwordRepeat.value)) ||
    (currentModeName === "number" && (!numberStart.value || !numberStart.checkValidity()));
  const unmarked = findUnmarked();
  const waits = (onPage || mode().ordered) && counts.analyzing > 0; // Uno sin revisar todavía no tiene nada puesto, y quedaría fuera de la unión.
  btnConvert.disabled = counts.pending === 0 || waits || needsTwo || Boolean(badRanges) || badOptions;
  let action = t.pdfActions[shownMode()];
  if (currentModeName === "to-images") action = t.convertTo(1, imageFormatRadios.find((radio) => radio.checked).value.toUpperCase());
  // Uno con contraseña o dañado no entra: el botón lo dice antes de crear el archivo.
  else if (mode().ordered && counts.error) action = (currentModeName === "merge" ? t.joinMany : t.imagesSome)(counts.pending, counts.pending + counts.error);
  setText(btnConvert, waits ? t.analyzing : needsTwo ? t.needTwo : unmarked ? t.needMarks[currentModeName] : ["sign", "fill"].includes(currentModeName) && counts.pending ? t.savePdf : counts.pending === 0 && counts.analyzing ? t.analyzing : action);
  if (preset) {
    setText($("taskTitle"), t.pdfActions[shownMode()]);
    setText($("taskLead"), `${t.pdfDrop[shownMode()].hint}.`);
  }
  btnCancel.hidden = !running;

  const singleOutput = combined || (counts.done === 1 && items.find((item) => item.result));
  btnZip.hidden = (counts.done === 0 && !combined) || running;
  btnZip.classList.toggle("btn-primary", state === "done");
  btnZip.classList.toggle("btn-wide", state === "done");
  setText($("zipLabel"), downloads.label() ?? (singleOutput ? t.download : t.downloadAll));
  btnClear.hidden = running;
  btnAgain.hidden = state !== "done";
  $("btnNext").hidden = state !== "done" || !nextResult();
  downloads.syncShare(state === "done");

  // Al unir no hace falta: todos terminan en el mismo archivo.
  $("queueHint").hidden = items.length < 2 || state !== "queue" || running || mode().ordered;
  setText($("queueHint"), unmarked ? t.marksMissing[currentModeName](unmarked.file.name) : currentModeName === "organize" ? t.pdfOrganizeHint : t.pdfSeveralHint);

  let title = t.files;
  if (state === "done") title = combined && counts.error ? t.partReady(counts.error) : counts.done === 1 || combined ? t.oneReady : t.manyReady(counts.done);
  setText($("filesTitle"), title);

  const parts = [];
  if (running) parts.push(conversionLabel(countByStatus(batch())));
  else {
    if (counts.analyzing) parts.push(t.analyzingCount(counts.analyzing));
    if (counts.pending) parts.push(t.pendingCount(counts.pending));
    if (counts.done && state !== "done") parts.push(t.readyCount(counts.done));
  }
  if (combined && !running) parts.push(`${combined.name} · ${formatBytes(combined.blob.size)}`);
  if (counts.error) parts.push(errorSummary(items));
  setText($("queueStatus"), parts.join(" · "));
  $("statusEq").hidden = !(running || counts.analyzing);
  renderRun();
}

/** Panel de Rellenar: cómo se hace o, en un PDF sin campos, la herramienta que sí sirve. */
function showFillOptions() {
  const item = view?.item;
  const form = item && isForm(item) ? item.meta.form : null;
  const writable = Boolean(item) && !item.meta.form && !item.meta.xfa && !item.meta.encrypted;
  $("fillFields").hidden = !form;
  $("fillEmpty").hidden = !writable;
  if (!form && !writable && !preset) $("optionsSection").hidden = true;
  $("btnFillText").classList.toggle("btn-primary", !items.some((candidate) => candidate.status === STATUS.PENDING));
  $("fillPages").hidden = !form || form.pages.length === item.meta.pages;
  if (form) setText($("fillPages"), t.fillPages(form.pages));
  $("fillComputed").hidden = !form?.computed.length;
}

/**
 * Por qué un PDF no sirve para la herramienta elegida, o null si sirve. Con contraseña o restricciones sirve para Desbloquear;
 * si abre sin contraseña, también para PDF a imagen (pdf.js lo dibuja igual) y para rellenarlo, cuando su autor lo permite.
 */
function misfit({ encrypted, pages, form, xfa }) {
  const name = currentMode();
  const opens = pages !== null;
  if (name === "fill" && opens && !form) return xfa ? t.pdfOnlyAcrobat : t.pdfNoFields;
  const usable = !encrypted || name === "unlock" || (opens && (name === "to-images" || (name === "fill" && form.allowed)));
  return usable ? null : t.pdfEncrypted;
}

/** Un PDF que no sirve queda en error, pero no se borra al cambiar de herramienta. */
function checkFit(item) {
  const error = misfit(item.meta);
  Object.assign(item, error ? { status: STATUS.ERROR, error, retryable: false } : { status: STATUS.PENDING, error: null });
}

async function analyze(item) {
  if (!items.includes(item)) return;
  const isImage = kindOf(item.file) === "image";
  try {
    const meta = isImage ? { source: imageCopies.get(item.file) ?? (await imageForPdf(item.file, item.reading.signal)) } : await inspectPdf(item.file);
    if (isImage) imageCopies.set(item.file, meta.source);
    Object.assign(item, { status: STATUS.PENDING, meta });
    if (!isImage) checkFit(item);
  } catch (err) {
    if (!items.includes(item)) return; // Lo quitaron mientras se abría
    if (!(err instanceof UserError)) console.error(err);
    Object.assign(item, { status: STATUS.ERROR, error: err instanceof UserError ? err.message : isImage ? t.imageUnreadable : t.pdfDamaged });
  }
  if (item.status === STATUS.ERROR) countError("reject", item.error);
  if (!items.includes(item)) return;
  updateRow(item);
  updateState();
}

/** Con la lista vacía, unas imágenes llevan a "Imagen a PDF", y un PDF saca de ahí. */
function matchMode(files) {
  const kinds = files.map(kindOf);
  if (items.length || kinds.includes(mode().kind) || !kinds.some(Boolean)) return;
  modeRadios.find((radio) => radio.value === (mode().kind === "pdf" ? "from-images" : "to-images")).checked = true;
  changeMode();
}

function addFiles(files, { focus = true } = {}) {
  const wasEmpty = items.length === 0;
  if (converting && mode().ordered) return showToast(t.joinBusy, "warning"); // Se puede soltar uno aunque el botón no esté.
  if (combined && !combined.downloaded && !confirm(t.confirmReconvert)) return;
  files = [...files];
  matchMode(files);
  dropCombined();
  files.forEach((file, order) => {
    const rejection = validate(file);
    if (rejection) countError("reject", rejection);
    const item = Object.assign(createItem(nextId++, file, rejection), { reading: new AbortController() });
    items.push(item);
    createRow(item, order);
    // Uno a la vez: abrir varios archivos grandes en paralelo puede agotar la memoria.
    if (!rejection) analysis = analysis.then(() => analyze(item));
  });
  updateAllRows();
  updateState();
  if (focus && wasEmpty && items.length) $("filesTitle").focus();
}

function removeItem(item) {
  const row = rows.get(item.id);
  const hadFocus = row.contains(document.activeElement);
  items.splice(items.indexOf(item), 1);
  item.reading.abort();
  rows.delete(item.id);
  animateRowOut(row);
  if (item.status === STATUS.DONE) dropCombined(); // Uno con error no era parte del resultado
  updateAllRows();
  const waiting = parked; // Al quitar el último, vuelven los apartados: no deben perderse sin aviso.
  updateState();
  if (!items.length && waiting.length) addFiles(waiting, { focus: false });
  if (hadFocus) (items.length ? $("filesTitle") : $("btnBrowse")).focus();
}

/** Vuelve a dejar pendiente uno ya convertido. `joined` es el PDF combinado del que hacía parte. */
function reopen(item, joined) {
  if (joined?.downloaded || (item.downloaded && !item.result.partial)) undelivered.delete(item.file); // Lo descargado ya lo contiene entero
  requeue(item);
}

/** Cambiar la lista invalida el PDF combinado: los archivos vuelven a estar pendientes. */
function dropCombined() {
  if (!combined) return;
  const joined = combined;
  combined = null;
  for (const item of items) if (item.status === STATUS.DONE) reopen(item, joined);
}

function moveUp(touched) {
  const item = moveItemUp(items, touched);
  if (!item) return;
  rows.get(item.id).after(rows.get(items[items.indexOf(item) + 1].id));
  updateAllRows();
  // Al llegar arriba, "Mover arriba" se oculta y el foco no debe perderse.
  const row = rows.get(item.id);
  const up = row.querySelector('[data-action="up"]');
  (up.hidden ? row.querySelector('[data-action="remove"]') : up).focus({ preventScroll: true });
}

const undelivered = new WeakSet(); // Archivos que salieron de "Seguir con este PDF" sin descargarse antes: solo existen aquí.
/** El resultado, si es un solo PDF que otra herramienta puede abrir: { blob, name, downloaded }. */
function nextResult() {
  const done = items.filter((item) => item.status === STATUS.DONE);
  const result = combined ?? (done.length === 1 && { ...done[0].result, downloaded: done[0].downloaded });
  const opens = result?.blob?.type === "application/pdf" && result.blob.size <= MAX_PDF_SIZE && currentMode() !== "protect";
  return opens ? result : null;
}

const hasUnsaved = () => hasUnsavedResults(items.filter((item) => item.result)) || Boolean(combined && !combined.downloaded);
const arrangement = (item) => (editing && view.item === item ? thumbPages() : item.layout);
/** Organizar: ¿se movió, giró o quitó alguna página? */
function isArranged(item) {
  const pages = arrangement(item);
  return Boolean(pages) && (pages.length !== item.meta.pages || pages.some(({ page, rotate }, index) => page !== index + 1 || rotate));
}
/** Resultados con los que se siguió, firmas, textos, recuadros, campos escritos y cambios de páginas que todavía no están en ningún PDF guardado. */
const losesEdits = (list = [...items, ...parked.map((file) => ({ file }))]) => list.some((item) => {
  const done = item.status === STATUS.DONE;
  if (undelivered.has(item.file) && (!done || item.result?.partial)) return true;
  // Un TXT no lleva lo que se puso encima de las páginas.
  return (!done || item.result?.blob.type.startsWith("text/")) && (marksOf(item).length > 0 || hasValues(item) || (isArranged(item) && JSON.stringify(arrangement(item)) !== item.savedPages));
});

// ==================== PÁGINAS A LA VISTA ====================
const viewable = (item) => Boolean(item.meta) && (kindOf(item.file) === "image" || item.meta.pages > 0);

/** Organizar con miniaturas. Sin ellas (demasiadas páginas) queda el campo de texto. */
const hasThumbs = (item) => item.meta.pages > 0 && item.meta.pages <= MAX_THUMBS;

/** Abre, cambia o cierra el documento a la vista según la lista. Se llama en cada cambio de estado: si ya está bien, no hace nada. */
function syncView() {
  // Lo movido o girado solo vale en Organizar.
  if (currentMode() !== "organize") for (const item of items) item.layout = null;
  const opens = (item) => items.includes(item) && viewable(item);
  // Primero lo que falta convertir: en un PDF ya hecho, los cambios no llegarían a ningún resultado. Durante la conversión no se salta de uno a otro.
  let item = items.find((candidate) => candidate.status === STATUS.PENDING && viewable(candidate));
  if (opens(view?.item) && (converting || !item)) ({ item } = view);
  if (opens(chosen) && chosen.status !== STATUS.DONE) item = chosen;
  item ??= items.find(viewable) ?? null;
  if ((view?.item ?? null) !== item) {
    if (view) closeView();
    if (item) openView(item);
    updateAllRows();
  }
  const canEdit = currentMode() === "organize" && Boolean(item) && hasThumbs(item) && !item.meta.encrypted;
  // En otra herramienta, las páginas a la vista deben ser las del archivo.
  if (editing && !canEdit) resetPages();
  editing = canEdit;
}

/** Al firmar, censurar o rellenar, el primer PDF que todavía no tiene nada puesto. */
const findUnmarked = () => ON_PAGE[currentMode()] && items.find((item) => item.status === STATUS.PENDING && !ON_PAGE[currentMode()](item));

/** ¿Los campos van sobre la página, para escribir en ellos? En las demás herramientas son parte del dibujo. */
const isForm = ({ meta, status }) => currentMode() === "fill" && Boolean(meta.form) && status !== STATUS.ERROR;
/** ¿La página dibujada es la pedida, y como la necesita esta herramienta? */
const isPainted = ({ item, page, shown, asForm }) => shown === page && asForm === isForm(item);

/** Lo puesto solo se ve en su herramienta, y sobre la página que ya está dibujada. */
function syncMarks() {
  const onPage = Boolean(ON_PAGE[currentMode()]);
  const painted = view && isPainted(view);
  // Una firma que llegara ahora no entraría en el PDF que se guarda, o saldría puesta en otro.
  if (converting || currentMode() !== "sign" || view?.item.status !== STATUS.PENDING || view.item.meta.encrypted) stopPhone();
  // En un PDF ya hecho, lo que se ponga no llegaría a su resultado.
  const ready = onPage && view?.pdf && view.item.status !== STATUS.DONE && painted && previewStage.querySelector("canvas");
  const label = ready && t.pageOf(view.page, view.item.meta.pages);
  showMarks(ready && currentMode() !== "fill" && !view.item.meta.encrypted ? { item: view.item, page: view.page, stage: previewStage, covering: currentMode() === "redact", label } : null);
  showForm(ready && view.form ? { item: view.item, pdf: view.pdf, form: view.form, stage: previewStage, label } : null);
  if (view?.pdf && !painted) paintPage(view);
  $("pdfEditor").inert = onPage && Boolean(converting);
}

function closeView() {
  if (editing) view.item.layout = thumbPages(); // Al volver a este PDF, sus páginas siguen como se dejaron.
  editing = false;
  view.closed = true;
  view.observer.disconnect();
  view.pdf?.loadingTask.destroy();
  pageGrid.replaceChildren();
  previewStage.replaceChildren();
  view = null;
  showForm(null);
}

function createThumb(page) {
  const node = thumbTemplate.content.firstElementChild.cloneNode(true);
  node.dataset.page = page;
  setTurns(node, 0);
  node.querySelector('[data-field="page"]').textContent = t.pageNumber(page);
  for (const button of node.querySelectorAll("[data-action]")) {
    const label = t.thumbActions[button.dataset.action](page);
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  return node;
}

/** Al rellenar se empieza en la primera página con campos. */
const firstPage = (item) => (isForm(item) ? item.meta.form.pages[0] : 1);

async function openView(item) {
  const pages = item.meta.pages ?? 1; // Una imagen es una sola página y no necesita miniaturas.
  const state = { item, pdf: null, page: 1, shown: null, asForm: false, form: null, near: new Set(), removed: new Map(), closed: false, drawing: false, painting: false };
  view = state;
  const nodes = hasThumbs(item) ? Array.from({ length: pages }, (_, index) => createThumb(index + 1)) : [];
  if (item.layout) {
    nodes.forEach((node) => state.removed.set(Number(node.dataset.page), node));
    for (const { page, rotate } of item.layout) {
      setTurns(nodes[page - 1], rotate / 90);
      state.removed.delete(page);
    }
  }
  pageGrid.replaceChildren(...(item.layout?.map(({ page }) => nodes[page - 1]) ?? nodes));
  updateThumbButtons();
  // Se dibujan solo las que están cerca de la pantalla, una a la vez: al desplazarse rápido no se dibujan las que ya pasaron.
  state.observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) state.near.add(entry.target);
        else state.near.delete(entry.target);
      }
      drawThumbs(state);
    },
    { rootMargin: "400px 0px" },
  );
  nodes.forEach((node) => state.observer.observe(node));
  $("previewBar").hidden = pages === 1;
  showPage(firstPage(item));
  if (!item.meta.pages) return paintPage(state);
  try {
    const pdf = await openWithPdfJs(item.file);
    if (state.closed) return pdf.loadingTask.destroy();
    restoreValues(item, pdf);
    state.pdf = pdf;
    paintPage(state);
    drawThumbs(state);
  } catch {
    // Quedan los números de página: las herramientas funcionan igual.
    if (!state.closed) showNoPreview();
  }
}

function showNoPreview() {
  const note = document.createElement("p");
  note.className = "preview-failed";
  note.textContent = t.noPreview;
  previewStage.replaceChildren(note);
}

/** Desplaza solo la tira: scrollIntoView también movería la página. */
function revealThumb(node) {
  const strip = $("pagesPanel");
  const box = node.getBoundingClientRect();
  const frame = strip.getBoundingClientRect();
  if (box.top < frame.top) strip.scrollTop += box.top - frame.top;
  else if (box.bottom > frame.bottom) strip.scrollTop += box.bottom - frame.bottom;
}

function showPage(number) {
  const pages = view.item.meta.pages ?? 1;
  view.page = Math.min(Math.max(number, 1), pages);
  setText($("previewLabel"), t.pageOf(view.page, pages));
  $("btnPagePrev").disabled = view.page === 1;
  $("btnPageNext").disabled = view.page === pages;
  // Solo la miniatura actual entra en el orden de Tab; las demás, con las flechas.
  for (const node of pageGrid.children) {
    const open = node.querySelector('[data-action="show"]');
    const current = Number(node.dataset.page) === view.page;
    open.tabIndex = current ? 0 : -1;
    if (current) open.setAttribute("aria-current", "true");
    else open.removeAttribute("aria-current");
    if (current && !editing) revealThumb(node);
  }
  syncMarks(); // Lo que se ponga antes de ver la página nueva no debe quedar en la anterior.
}

/** En la primera o la última página, el botón usado se desactiva: el foco pasa al otro. */
function turnPage(step) {
  showPage(view.page + step);
  const [used, other] = step < 0 ? [$("btnPagePrev"), $("btnPageNext")] : [$("btnPageNext"), $("btnPagePrev")];
  if (used.disabled) other.focus();
}

async function paintImage(file, canvas) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, PREVIEW_PIXELS / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.ceil(bitmap.width * scale);
  canvas.height = Math.ceil(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
}

/** Funde la página anterior con la nueva. La nueva va primero en el DOM: pdf-marks.js mide el primer lienzo. */
function swapPage(canvas) {
  const old = previewStage.querySelector(":scope > canvas");
  previewStage.replaceChildren(...(old ? [canvas, old] : [canvas]));
  const fade = (old ?? canvas).animate({ opacity: old ? [1, 0] : [0, 1] }, 200);
  if (old) fade.finished.then(() => old.remove());
}

/** Dibuja la última página pedida. Cada una va en un lienzo nuevo: la anterior sigue a la vista hasta que esta termina. */
async function paintPage(state) {
  if (state.painting) return;
  state.painting = true;
  while (!state.closed && !isPainted(state)) {
    const { page } = state;
    const asForm = isForm(state.item);
    const boxes = asForm ? new Map() : null;
    let form = null;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `${state.item.file.name}, ${t.pageNumber(page)}`);
    try {
      if (state.pdf) await renderPage(state.pdf, page, canvas, asForm ? FORM_PIXELS : PREVIEW_PIXELS, boxes);
      else await paintImage(state.item.meta.source, canvas);
      if (asForm) form = await drawForm(state.pdf, page, { boxes, computed: state.item.meta.form.computed });
      if (!state.closed && page === state.page && asForm === isForm(state.item)) {
        showMarks(null);
        showForm(null);
        previewStage.classList.toggle("is-form", asForm);
        swapPage(canvas);
        Object.assign(state, { shown: page, asForm, form });
      }
    } catch (err) {
      if (!state.closed) {
        console.warn(err); // Al cerrar, el dibujo en curso falla a propósito.
        showNoPreview();
      }
      Object.assign(state, { shown: page, asForm, form: null });
    }
  }
  state.painting = false;
  if (!state.closed) syncMarks();
}

async function drawThumbs(state) {
  if (state.drawing || !state.pdf) return;
  state.drawing = true;
  while (state.near.size && !state.closed) {
    const [node] = state.near;
    state.near.delete(node);
    state.observer.unobserve(node);
    try {
      await renderPage(state.pdf, Number(node.dataset.page), node.querySelector("canvas"));
      node.classList.add("is-drawn");
    } catch (err) {
      if (!state.closed) console.warn(err); // Al cerrar, el dibujo en curso falla a propósito.
    }
  }
  state.drawing = false;
}

function setTurns(node, turns) {
  node.dataset.turns = turns;
  node.style.setProperty("--turns", turns); // Se acumula para que la animación siempre gire hacia la derecha.
}

const thumbRotation = (node) => (Number(node.dataset.turns) % 4) * 90;

/** Páginas de salida en el orden de las miniaturas: el DOM es la fuente de verdad. */
const thumbPages = () => [...pageGrid.children].map((node) => ({ page: Number(node.dataset.page), rotate: thumbRotation(node) }));

function updateThumbButtons() {
  const nodes = [...pageGrid.children];
  nodes.forEach((node, index) => {
    node.querySelector('[data-action="before"]').disabled = index === 0;
    node.querySelector('[data-action="after"]').disabled = index === nodes.length - 1;
    node.querySelector('[data-action="remove"]').disabled = nodes.length === 1; // Un PDF no puede quedar sin páginas.
  });
}

/** Mueve el nodo existente, sin recrearlo, para no volver a dibujar la miniatura. */
function moveThumb(node, reference) {
  if (reference === node) return;
  if (node.isConnected && "moveBefore" in pageGrid) pageGrid.moveBefore(node, reference);
  else pageGrid.insertBefore(node, reference);
}

/** Deja las páginas como en el archivo. */
function resetPages() {
  if (!view) return;
  const nodes = [...pageGrid.children, ...view.removed.values()].sort((a, b) => a.dataset.page - b.dataset.page);
  view.removed.clear();
  for (const node of nodes) {
    setTurns(node, 0);
    moveThumb(node, null);
  }
  updateThumbButtons();
}

function announce(message) {
  const status = $("pageGridStatus");
  clearTimeout(announceTimer);
  status.textContent = "";
  // El lector anuncia primero el botón que recupera el foco; sin esta espera, taparía el mensaje.
  announceTimer = setTimeout(() => (status.textContent = message), 500);
}

function announceMove(node) {
  const nodes = [...pageGrid.children];
  announce(t.pageMoved(node.dataset.page, nodes.indexOf(node) + 1, nodes.length));
}

function thumbAction(button) {
  const node = button.closest("li");
  const page = Number(node.dataset.page);
  const action = button.dataset.action;
  if (action === "show") return showPage(page);
  if (action === "rotate") {
    setTurns(node, Number(node.dataset.turns) + 1);
    return announce(t.pageRotated(page, thumbRotation(node)));
  }
  if (action === "remove") {
    const next = node.nextElementSibling ?? node.previousElementSibling;
    view.removed.set(page, node);
    node.remove();
    updateThumbButtons();
    const again = next.querySelector('[data-action="remove"]');
    (again.disabled ? next.querySelector('[data-action="rotate"]') : again).focus();
    return announce(t.pageRemoved(page, pageGrid.children.length));
  }
  moveThumb(node, action === "before" ? node.previousElementSibling : (node.nextElementSibling?.nextElementSibling ?? null));
  updateThumbButtons();
  node.scrollIntoView({ block: "nearest" });
  // En el borde el botón usado se desactiva: el foco pasa al de la dirección contraria.
  const other = node.querySelector(`[data-action="${action === "before" ? "after" : "before"}"]`);
  (button.disabled ? other : button).focus({ preventScroll: true });
  announceMove(node);
}

function clearDropMark() {
  pageGrid.querySelector("[data-drop]")?.removeAttribute("data-drop");
}

// ==================== CONVERTIR ====================
function settingsFor(name) {
  if (name === "to-images") return { format: imageFormatRadios.find((radio) => radio.checked).value, dpi: Number(dpiSelect.value), pages: imagePagesInput.value };
  if (name === "organize") return { order: orderInput.value, rotate: Number($("pdfRotate").value) };
  if (name === "compress") return { level: $("pdfCompress").value };
  if (name === "number") return { position: $("pdfNumberPosition").value, start: numberStart.valueAsNumber };
  if (name === "ocr") return { output: document.querySelector('input[name="ocrOutput"]:checked').value, language: $("ocrLanguage").value };
  if (name === "protect") return { password: password.value };
  if (name === "unlock") return { password: unlockPassword.value };
  return { ranges: rangesInput.value, join: rangesJoin.checked && !rangesJoin.disabled };
}

/** Páginas de un PDF con miniaturas: como se dejaron o, si no se tocó, como están en el archivo. */
const layoutOf = (item) => item.layout ?? Array.from({ length: item.meta.pages }, (_, index) => ({ page: index + 1, rotate: 0 }));

/** PDF cuyas páginas se pueden girar a la vez desde Organizar. */
const rotatable = () => items.filter((item) => item.status === STATUS.PENDING && hasThumbs(item));

function rotateEveryPdf() {
  const targets = rotatable();
  for (const item of targets) {
    if (item === view.item) for (const node of pageGrid.children) setTurns(node, Number(node.dataset.turns) + 1);
    else item.layout = layoutOf(item).map(({ page, rotate }) => ({ page, rotate: (rotate + 90) % 360 }));
  }
  showToast(t.pdfsRotated(targets.length));
}

/** Lo escrito en un campo de páginas, leído con `read` (parseRanges o pageOrder). */
function pagesFrom(read, text, { meta }) {
  const pages = read(text, meta.pages);
  if (!pages) throw new UserError(t.rangesInvalid(meta.pages));
  return pages;
}

/** Páginas de salida de Organizar: [{ page, rotate }], de las miniaturas o del campo de texto y el giro general. */
function organizePages(item, { order, rotate }) {
  if (editing && view.item === item) return thumbPages();
  if (hasThumbs(item)) return layoutOf(item);
  return pagesFrom(pageOrder, order, item).map((page) => ({ page, rotate }));
}

// Operaciones que devuelven un solo resultado por archivo.
const SINGLE_OUTPUT = { compress: compressPdf, number: numberPages, ocr: readPdf, protect: protectPdf, unlock: unlockPdf };

/** Un texto que va como imagen necesita saber la forma de su página. */
const stampsOf = (item) =>
  marksToStamp(item, async (number) => {
    const pdf = await openWithPdfJs(item.file);
    const { width, height } = (await pdf.getPage(number)).getViewport({ scale: 1 });
    await pdf.loadingTask.destroy();
    return { width, height };
  });

const asPdf = (item, { blob }) => new File([blob], item.file.name, { type: "application/pdf" });

/** El PDF con lo escrito en sus campos, con sus firmas y textos y, al final, con lo tapado ya borrado: así tampoco queda lo escrito debajo de un recuadro. null si no tiene nada puesto. */
async function editedPdf(item, report, file = item.file) {
  let edited = null;
  const notes = new Set();
  const apply = async (edit, settings) => {
    edited = await edit(edited ? asPdf(item, edited) : file, settings, report);
    if (edited.note) notes.add(edited.note);
  };
  if (hasValues(item)) await apply(fillPdf, valuesOf(item));
  if (hasMarks(item)) await apply(stampPdf, { marks: await stampsOf(item) });
  if (ON_PAGE.redact(item)) await apply(redactPdf, { boxes: boxesOf(item) });
  return edited && { ...edited, note: [...notes].join(" · ") };
}

/** El archivo como entra en la conversión. Lo puesto sobre un PDF también va en lo que sale de las demás herramientas. */
async function sourceOf(item, report) {
  // Estas herramientas no conservan las restricciones de un PDF. Con ellas, los campos de letras que su fuente no tiene quedarían sin dibujar.
  const file = item.meta.encrypted && hasValues(item) ? asPdf(item, await unlockPdf(item.file, {})) : (item.meta.source ?? item.file);
  const edited = await editedPdf(item, report, file);
  return edited ? asPdf(item, edited) : file;
}

async function perFile(name, signal) {
  const settings = settingsFor(name);
  return runQueue(
    items,
    async (item) => {
      const report = {
        signal,
        onProgress: (progress, stage) => {
          if (progress === item.progress && stage === item.stage) return;
          item.progress = progress;
          item.stage = stage;
          updateRow(item);
          renderRun();
        },
      };
      let outputs;
      const file = ON_PAGE[name] ? null : await sourceOf(item, report);
      const arranged = name === "organize" && organizePages(item, settings);
      if (arranged && arranged.some(({ rotate }) => rotate)) countStep("use", "rotate");
      // Con solo una parte de las páginas o solo el texto, descargar el resultado no guarda el documento.
      const partial = arranged ? new Set(arranged.map(({ page }) => page)).size < item.meta.pages : ["split", "to-images"].includes(name) || settings.output === "txt";
      if (ON_PAGE[name]) outputs = [await editedPdf(item, report)];
      else if (name === "to-images") outputs = await pdfToImages(file, { ...settings, pages: pagesFrom(pageOrder, settings.pages, item) }, report);
      else if (name === "organize") outputs = [await organizePdf(file, { pages: arranged }, report)];
      else if (SINGLE_OUTPUT[name]) {
        outputs = [await SINGLE_OUTPUT[name](file, settings, report)];
        if (name === "unlock" && item.meta.encrypted) delete outputs[0].note; // «No tenía contraseña»: sí tenía, y se quitó antes de escribir en sus campos.
      }
      else {
        const ranges = pagesFrom(parseRanges, settings.ranges, item);
        outputs = await splitPdf(file, settings.join ? [ranges.flat()] : ranges, report);
        if (settings.join) outputs[0].name = `${baseName(item.file.name)}-${t.pagesSuffix}.pdf`; // "1-5" no diría que son la 1 y la 5
      }
      if (outputs.length === 1) return { ...outputs[0], count: 1, partial };
      const taken = new Set();
      const entries = outputs.map((output) => ({ ...output, name: uniqueName(output.name, taken) }));
      return { name: `${baseName(item.file.name)}.zip`, blob: await zipBlobs(entries), count: outputs.length, partial };
    },
    {
      signal,
      ready: ON_PAGE[name] ?? (() => true), // Uno agregado mientras se guarda no debe salir sin firmar o sin censurar.
      onChange: (item) => {
        if (item.status === STATUS.ERROR) countError("fail", item.error);
        updateRow(item);
        updateState();
      },
    },
  );
}

async function combine(name, signal) {
  const pending = items.filter((item) => item.status === STATUS.PENDING);
  let currentIndex = 0;
  const report = {
    signal,
    onItem: (index) => {
      pending.forEach((item, position) => {
        item.status = position <= index ? STATUS.CONVERTING : STATUS.PENDING;
        item.progress = position < index ? 90 : 0; // El resto es guardar el archivo final
        if (index === pending.length) item.stage = t.saving;
        else item.stage = position < index ? t.waiting : t.processing;
        updateRow(item);
      });
      currentIndex = index;
      updateState();
    },
  };
  try {
    const files = [];
    for (const item of pending) {
      currentIndex = files.length;
      files.push(await sourceOf(item, { signal }));
    }
    const blob = name === "merge" ? await mergePdfs(files, report) : await imagesToPdf(files, { size: $("pdfPageSize").value }, report);
    pending.forEach((item) => Object.assign(item, { status: STATUS.DONE, progress: 100 }));
    combined = { blob, name: name === "merge" ? t.mergedName : t.imagesPdfName, downloaded: false };
  } catch (err) {
    pending.forEach((item) => Object.assign(item, { status: STATUS.PENDING, progress: 0 }));
    if (!signal.aborted) {
      const message = err instanceof UserError ? err.message : t.pdfDamaged;
      countError("fail", message);
      // Solo este archivo queda en error: el usuario puede quitarlo y volver a intentar con los demás. Al guardar, ya no es culpa de ninguno.
      if (pending[currentIndex]) Object.assign(pending[currentIndex], { status: STATUS.ERROR, retryable: false, error: message });
      else showToast(message, "error");
    }
  }
}

/** Lleva a donde se firma: en pantallas angostas queda debajo de la página. Los recuadros y los campos están en la página. */
function goToMarks(item) {
  chosen = item;
  updateState();
  if (currentMode() === "fill") {
    if (!item.meta.form.pages.includes(view.page)) showPage(firstPage(item));
    return goToForm();
  }
  if (currentMode() === "redact") {
    $("pdfEditor").scrollIntoView({ block: "nearest" });
    return $("btnBoxAdd").focus({ preventScroll: true });
  }
  $("signOptions").scrollIntoView({ block: "center" });
  document.querySelector('[data-mark-kind][aria-pressed="true"]').focus({ preventScroll: true });
}

async function start() {
  const unmarked = findUnmarked();
  if (unmarked) return goToMarks(unmarked);
  const hadFocus = document.activeElement === btnConvert;
  converting = new AbortController();
  earlier = new Set(items.filter((item) => item.status === STATUS.DONE));
  const { signal } = converting;
  const name = currentMode();
  countStep("convert");
  if (name === "sign") for (const { kind } of items.flatMap(marksOf)) countStep("use", kind);
  else countStep("use", name);
  updateAllRows();
  updateState();
  if (hadFocus) btnCancel.focus({ preventScroll: true });
  // Sin las opciones la página se acorta: el avance no debe quedar arriba, fuera de la vista.
  $("actions").scrollIntoView({ block: "nearest" });
  if (mode().ordered) {
    await combine(name, signal);
    if (combined) finished(1);
  } else finished(await perFile(name, signal));
  const focusLost = document.activeElement === btnCancel;
  converting = null;
  updateAllRows();
  updateState();
  if (focusLost) {
    if (document.body.dataset.state === "done") btnZip.focus();
    else (btnConvert.disabled && name === "unlock" ? unlockPassword : btnConvert.hidden ? $("filesTitle") : btnConvert).focus();
  }
  if (signal.aborted) {
    showToast(t.cancelled);
    countStep("cancel");
  }
}

function finished(count) {
  countConversions("pdf", count);
  if (count) countStep("done");
}

// ==================== AJUSTES Y EVENTOS ====================
function syncDropText() {
  const dropTitle = $("dropzoneTitle");
  const meta = document.querySelector(".dropzone-meta");
  const copy = t.pdfDrop[shownMode()];
  setText(dropTitle, copy.title);
  setText(meta, `${copy.hint} · ${copy.limit}`);
}

function saveSettings() {
  if (preset) return; // Lo elegido en la página de una tarea no es una preferencia para las demás.
  try {
    localStorage.setItem(STORE, JSON.stringify({ dpi: dpiSelect.value, imageFormat: imageFormatRadios.find((radio) => radio.checked).value }));
  } catch (err) {
    console.warn("No se pudieron guardar las preferencias:", err);
  }
}

function loadSettings() {
  resetControls([...imageFormatRadios, dpiSelect]);
  if (preset) return; // "PDF a JPG" debe abrir con JPG.
  try {
    const stored = JSON.parse(localStorage.getItem(STORE));
    if (!stored) return;
    if ([...dpiSelect.options].some((option) => option.value === stored.dpi)) dpiSelect.value = stored.dpi;
    const radio = imageFormatRadios.find((candidate) => candidate.value === stored.imageFormat);
    if (radio) radio.checked = true;
  } catch (err) {
    console.warn("No se pudieron cargar las preferencias guardadas:", err);
  }
}

/** Los archivos que no sirven para el nuevo modo se apartan, sin perderlos: un PDF no sirve para "imagen a PDF". */
function changeMode() {
  // Las firmas, los recuadros y los campos escritos pasan a la otra herramienta; las páginas movidas o giradas, no.
  const losesPages = changeMode.previous === "organize" && items.some((item) => item.status !== STATUS.DONE && isArranged(item));
  if ((hasUnsaved() && !confirm(t.confirmRestart)) || (losesPages && !confirm(t.confirmEdits))) {
    modeRadios.find((radio) => radio.value === changeMode.previous).checked = true;
    return;
  }
  if (ON_PAGE[changeMode.previous] && mode().kind === "pdf" && items.some(ON_PAGE[changeMode.previous])) showToast(t.marksKept[changeMode.previous]);
  changeMode.previous = currentMode();
  const joined = combined;
  combined = null;
  let newlyParked = 0;
  [...items].forEach((item) => {
    const invalid = validate(item.file);
    if (!invalid && item.meta?.pages !== undefined) {
      if (item.status === STATUS.DONE) reopen(item, joined);
      checkFit(item);
      if (item.status === STATUS.ERROR) countError("reject", item.error);
    } else if (invalid || item.status === STATUS.ERROR) {
      // Uno en error se vuelve a agregar: lo que no servía antes puede servir ahora.
      parked.push(item.file);
      if (invalid) newlyParked++;
      const row = rows.get(item.id);
      items.splice(items.indexOf(item), 1);
      item.reading.abort();
      rows.delete(item.id);
      row.remove();
    } else if (item.status === STATUS.DONE) {
      reopen(item, joined);
    } else if (item.status === STATUS.PENDING && mode().kind === "pdf" && !item.meta?.pages) {
      item.status = STATUS.ANALYZING;
      analysis = analysis.then(() => analyze(item));
    }
  });
  const usable = parked.filter((file) => !validate(file));
  parked = parked.filter((file) => validate(file));
  addFiles(usable, { focus: false });
  syncDropText();
  updateAllRows();
  updateState();
  if (newlyParked) showToast(t.filesParked(newlyParked));
  if (view && isForm(view.item) && !view.item.meta.form.pages.includes(view.page)) showPage(firstPage(view.item));
  // Al elegir firmar, censurar o rellenar, la hoja se mueve encima de las herramientas, o las opciones quedan más abajo en el panel: se lleva la vista ahí.
  if (ON_PAGE[currentMode()]) $(matchMedia("(min-width: 1200px)").matches ? `${currentMode()}Options` : "pdfEditor").scrollIntoView({ block: "nearest" });
}

queueList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  const item = items.find((candidate) => candidate.id === Number(event.target.closest("li")?.dataset.id));
  if (!item) return;
  if (!button) {
    if (viewable(item)) chosen = item;
    return updateState();
  }
  switch (button.dataset.action) {
    case "up":
      moveUp(item);
      break;
    case "play":
      chosen = item;
      updateState();
      break;
    case "download":
      downloads.downloadItem(item);
      break;
    case "retry": {
      const optionsShown = document.body.dataset.state === "queue";
      requeue(item);
      item.retryable = false;
      updateRow(item);
      updateState();
      if (currentMode() === "unlock") unlockPassword.focus();
      else {
        btnConvert.focus({ preventScroll: true });
        // Con otros en espera, convertirlos también sería una sorpresa. Y si las opciones no estaban a la vista, el error puede deberse a una de ellas.
        const { pending, analyzing } = countByStatus(items);
        if (optionsShown && !converting && !btnConvert.disabled && pending + analyzing === 1) start();
      }
      break;
    }
    case "remove": {
      const losesResult = item.status === STATUS.DONE && !(combined ?? item).downloaded;
      if ((!losesResult || confirm(t.confirmRemove)) && (!losesEdits([item]) || confirm(t.confirmEdits))) removeItem(item);
      break;
    }
  }
});

pageGrid.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (button && !button.disabled) thumbAction(button);
});
$("btnPagesRotate").addEventListener("click", () => {
  for (const node of pageGrid.children) setTurns(node, Number(node.dataset.turns) + 1);
  announce(t.pagesRotated);
});
$("btnPdfsRotate").addEventListener("click", rotateEveryPdf);
$("btnPagesReset").addEventListener("click", () => {
  resetPages();
  announce(t.pagesReset);
});
pageGrid.addEventListener("keydown", (event) => {
  const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
  if (!step || !event.target.matches('[data-action="show"]')) return;
  event.preventDefault();
  showPage(view.page + step);
  pageGrid.querySelector("[aria-current]").focus({ preventScroll: true });
});
$("btnPagePrev").addEventListener("click", () => turnPage(-1));
$("btnPageNext").addEventListener("click", () => turnPage(1));
// shortcut: el arrastre nativo no funciona con el dedo en todos los navegadores; en el celular están los botones.
pageGrid.addEventListener("dragstart", (event) => {
  if (!editing) return event.preventDefault();
  dragged = event.target.closest("li");
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", dragged.dataset.page); // Firefox no empieza el arrastre sin datos.
  dragged.classList.add("is-dragging");
});
pageGrid.addEventListener("dragover", (event) => {
  const over = dragged && event.target.closest("li");
  if (!over) return;
  event.preventDefault();
  clearDropMark();
  if (over === dragged) return;
  const box = over.getBoundingClientRect();
  over.dataset.drop = event.clientX < box.left + box.width / 2 ? "before" : "after";
});
pageGrid.addEventListener("drop", (event) => {
  const over = pageGrid.querySelector("[data-drop]");
  if (!dragged || !over) return;
  event.preventDefault();
  moveThumb(dragged, over.dataset.drop === "before" ? over : over.nextElementSibling);
  updateThumbButtons();
  announceMove(dragged);
});
pageGrid.addEventListener("dragend", () => {
  dragged?.classList.remove("is-dragging");
  dragged = null;
  clearDropMark();
});

modeRadios.forEach((radio) => radio.addEventListener("change", changeMode));
imageFormatRadios.forEach((radio) => radio.addEventListener("change", saveSettings));
imageFormatRadios.forEach((radio) => radio.addEventListener("change", updateState));
dpiSelect.addEventListener("change", saveSettings);
for (const [input] of Object.values(PAGE_FIELDS)) input.addEventListener("input", updateState);
[numberStart, password, passwordRepeat].forEach((input) => input.addEventListener("input", updateState));
// Al corregir la contraseña, los que fallaron por ella se pueden volver a intentar.
unlockPassword.addEventListener("input", () => {
  if (converting || currentMode() !== "unlock") return;
  for (const item of items) {
    if (!wrongPassword(item)) continue;
    requeue(item);
    item.retryable = false;
    updateRow(item);
  }
  updateState();
});
btnConvert.addEventListener("click", start);
// Cancelar aparece bajo el cursor al convertir: el segundo clic de un doble clic no debe cancelar.
btnCancel.addEventListener("click", (event) => {
  if (event.detail < 2) converting?.abort();
});
btnZip.addEventListener("click", downloads.downloadAll);
btnAgain.addEventListener("click", () => {
  if (hasUnsaved() && !confirm(t.confirmReconvert)) return;
  const joined = combined;
  combined = null;
  for (const item of items) {
    if (item.status !== STATUS.DONE) continue;
    if (item.downloaded) item.savedPages = JSON.stringify(arrangement(item)); // Ya están en el PDF descargado
    reopen(item, joined);
  }
  updateAllRows();
  updateState();
  goToModes();
});
// Un PDF sin campos se puede completar escribiendo encima.
$("btnFillText").addEventListener("click", () => {
  modeRadios.find((radio) => radio.value === "sign").checked = true;
  changeMode();
  if (currentMode() === "sign") document.querySelector('[data-mark-kind="text"]').click();
});
$("btnNext").addEventListener("click", () => {
  const { blob, name, downloaded } = nextResult();
  if (losesEdits() && !confirm(t.confirmEdits)) return; // Las de un archivo que quedó con error
  const file = new File([blob], name, { type: blob.type });
  if (!downloaded) undelivered.add(file);
  combined = null;
  parked = [];
  [...items].forEach(removeItem);
  downloads.clearLabel();
  addFiles([file], { focus: false });
  if (preset) modesBox.open = true; // Ya, para que su contenido acepte el foco después: mientras se despliega, no lo recibe.
  analysis.then(goToModes); // Antes, las opciones de la página saldrían encima y las empujarían fuera de la vista.
});
/** Lleva a las herramientas, para elegir qué hacer ahora. */
function goToModes() {
  if (preset) modesBox.open = true;
  (modesBox.hidden ? btnConvert : modeRadios.find((radio) => radio.checked)).focus();
}
btnClear.addEventListener("click", () => {
  if ((hasUnsaved() && !confirm(t.confirmRestart)) || (losesEdits() && !confirm(t.confirmEdits))) return;
  combined = null;
  parked = [];
  [...items].forEach(removeItem);
  downloads.clearLabel();
  $("btnBrowse").focus();
});

addEventListener("beforeunload", (event) => {
  if (converting || hasUnsaved() || losesEdits()) event.preventDefault();
});

// ==================== INICIO ====================
loadSettings();
startMarks({ first: task === "text" ? "text" : "sign", changed: updateState });
startFill(updateState);
if (preset) syncDropText(); // En la página general, el texto vale para todas las herramientas.
changeMode.previous = currentMode();
bindFilePicker(addFiles, t.dropHere);
updateState();
