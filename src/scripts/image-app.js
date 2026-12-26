import heifScript from "libheif-js/libheif-wasm/libheif.js?url";
import heifWasm from "libheif-js/libheif-wasm/libheif.wasm?url";
import { formatBytes } from "./audio.js";
import { countConversions, countError, countStep } from "./counter.js";
import { createDownloads } from "./downloads.js";
import { pngPixels } from "./exif.js";
import { openWith, toolLink } from "./handoff.js";
import { HEAD_BYTES, LABELS, MAX_PIXELS, fitSize, imageAction, isDisplayP3, isResized, needsSize, outputKind, readImage } from "./image.js";
import { t } from "./messages.js";
import { STATUS, batchProgress, conversionLabel, countByStatus, createItem, errorSummary, hasUnsavedResults, outputName, requeue, runQueue, stageLabel } from "./queue.js";
import { imageSettings as settings } from "./settings-image.js";
import { $, UserError, animateRowOut, bindFilePicker, runWorker, setRowButton, setText, showRun, showToast } from "./shared-ui.js";

const { task: TASK, preset: PRESET } = $("optionsSection").dataset; // Lo que promete la página: "compress" o "resize", o un formato. Vacíos en la general
const TYPING_MS = 300;
const UNFOLD_MS = 300; // Lo que tarda en abrirse «Más opciones»: antes, sus campos no aceptan el foco
const PREVIEW = { width: 2000, height: 2000 }; // Más grande no se nota en pantalla

const queueList = $("queueList");
const rowTemplate = $("queueRowTemplate");
const btnConvert = $("btnConvert");
const btnCancel = $("btnCancel");
const btnZip = $("btnZip");
const btnAgain = $("btnAgain");
const btnClear = $("btnClear");
const canvas = $("imageCanvas");
const sourceRadios = [...document.querySelectorAll('input[name="imageSource"]')];
const toPdf = $("imagesToPdf");

const items = [];
const rows = new Map();
const downloads = createDownloads({ items, combined: () => null, updateRow, updateState });
let nextId = 1;
let analysis = Promise.resolve();
let converting = null; // AbortController mientras la cola corre
let earlier = new Set(); // Las que ya estaban listas cuando empezó
let selected = null;
let measuring = null; // AbortController mientras se convierte la imagen a la vista para saber cuánto pesará
let drawn = null; // La imagen que muestra el lienzo
let showNext = false; // La que se ve ya está lista y se agregaron más: pasa a la vista la primera que se lea
let typing = null;
let drawing = 0;

const source = () => sourceRadios.find((radio) => radio.checked).value;
const keyOf = (current) => JSON.stringify(current);
/** Lo que ya se convirtió con estos mismos ajustes: { key, result } o { key, error }. */
const readyFor = (item, current) => (item.ready?.key === keyOf(current) ? item.ready : null);
const dimensions = ({ width, height }) => `${width}×${height}`;

// ==================== CONVERSIÓN ====================
/** Convierte una imagen, o entrega el resultado que ya se calculó al mostrarla. */
function produce(item, current, signal) {
  const ready = readyFor(item, current)?.result;
  if (ready) return ready;
  const { kind, source: file } = item.meta;
  const job = { file, kind, format: current.format, to: outputKind(item.meta, current, settings.canWebp), quality: current.quality, ...fitSize(item.meta, current) };
  // El nombre lleva el idioma: el worker no tiene documento del que leerlo.
  return runWorker(new Worker(new URL("./image-worker.js", import.meta.url), { type: "module", name: t.locale }), job, { signal }, t.conversionFailed);
}

/** Convierte la imagen a la vista con los ajustes de ahora: así se ve el peso real y el resultado antes de pulsar nada. */
async function measure() {
  const item = selected;
  const current = settings.get();
  measuring?.abort();
  measuring = null;
  if (converting || item?.status !== STATUS.PENDING || needsSize(current) || readyFor(item, current)) return;
  const { signal } = (measuring = new AbortController());
  const ready = { key: keyOf(current) };
  try {
    ready.result = await produce(item, current, signal);
  } catch (err) {
    if (signal.aborted) return;
    ready.error = err instanceof UserError ? err.message : t.conversionFailed;
  }
  if (signal.aborted || !items.includes(item)) return;
  measuring = null;
  item.ready = ready;
  updateRow(item);
  updateState();
  renderView();
}

/** Dice, antes de convertir, qué va a pasar con la imagen que está a la vista. */
function leadText(current) {
  if (!selected) return "";
  const { meta, file, result, status, error } = selected;
  const about = items.length > 1 ? `${file.name} · ` : "";
  if (status === STATUS.ERROR) return about + error;
  const parts = [];
  if (!result) { // La que ya está lista no cambia con las opciones de ahora
    if (needsSize(current)) return t.imageNoSize;
    const size = fitSize(meta, current);
    if (isResized(meta, current)) parts.push(t.imageSize(size.width, size.height));
    else if (current.width || current.height) parts.push(t.imageNotEnlarged(meta.width, meta.height));
    const wantsWebp = outputKind(meta, current) === "webp" || (PRESET === "webp" && current.format === "auto");
    if (wantsWebp && !settings.canWebp) parts.push(t.imageCannotCreate(LABELS.webp));
  }
  const ready = result ? { result } : readyFor(selected, current);
  if (!ready) parts.push(t.estimating);
  else if (ready.error) parts.push(ready.error);
  else if (ready.result.kept) parts.push(t.imageKept);
  else {
    const { blob, flattened } = ready.result;
    parts.push(t.imageMeasured(formatBytes(file.size), formatBytes(blob.size), Math.round((1 - blob.size / file.size) * 100)));
    if (meta.kind === "heic" && ready.result.kind !== "png" && blob.size > file.size) parts.push(t.heicIsSmaller);
    if (flattened) parts.push(t.imageFlattened);
  }
  return about + parts.join(" ");
}

// ==================== FILAS DE LA COLA ====================
/** Lo que se pierde al convertir y quien la envía debe saber. */
const losses = ({ meta, result }, ready) => [meta?.animated && !(result ?? ready)?.kept && t.imageAnimated, result?.flattened && t.imageFlattened].filter(Boolean);

function rowMeta(item, current) {
  if (item.status === STATUS.ERROR) return item.error;
  if (item.status === STATUS.ANALYZING) return t.analyzing;
  if (item.status === STATUS.CONVERTING) return stageLabel(item);
  const { file, meta, result } = item;
  if (result) {
    const size = formatBytes(result.blob.size);
    return [LABELS[result.kind], dimensions(result), result.kept ? size : `${size} (${t.before(formatBytes(file.size))})`, result.kept && t.imageKept, ...losses(item)].filter(Boolean).join(" · ");
  }
  const ready = readyFor(item, current)?.result;
  const after = [LABELS[ready?.kind ?? outputKind(meta, current, settings.canWebp)], isResized(meta, current) && dimensions(fitSize(meta, current)), ready && formatBytes(ready.blob.size)];
  return [`${LABELS[meta.kind]} · ${dimensions(meta)} · ${formatBytes(file.size)} → ${after.filter(Boolean).join(" · ")}`, ...losses(item, ready)].join(" · ");
}

function createRow(item, order = 0) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  const { name } = item.file;
  row.dataset.id = item.id;
  row.style.setProperty("--i", Math.min(order, 8)); // Entrada escalonada, con tope para lotes grandes
  const nameField = row.querySelector('[data-field="name"]');
  nameField.textContent = name;
  nameField.title = name;
  row.querySelector('[data-field="progress"]').remove(); // Una imagen no informa su avance: un 0 % fijo parecería un bloqueo
  setRowButton(row.querySelector('[data-action="play"]'), t.view, name);
  setRowButton(row.querySelector('[data-action="retry"]'), t.retry, name);
  setRowButton(row.querySelector('[data-action="remove"]'), t.remove, name);
  rows.set(item.id, row);
  queueList.append(row);
  return row;
}

function updateRow(item, current = settings.get()) {
  const row = rows.get(item.id) ?? createRow(item);
  const busy = item.status === STATUS.CONVERTING;
  const isError = item.status === STATUS.ERROR;
  const isDone = item.status === STATUS.DONE;
  const several = items.length > 1;

  row.classList.toggle("is-busy", busy);
  row.classList.toggle("is-done", isDone);
  row.classList.toggle("is-error", isError);
  row.classList.toggle("is-selected", several && item === selected);
  row.classList.toggle("is-warned", !isError && losses(item, readyFor(item, current)?.result).length > 0);
  const meta = row.querySelector('[data-field="meta"]');
  meta.textContent = rowMeta(item, current);
  const elsewhere = isError && !item.retryable && toolLink(item.file);
  if (elsewhere) meta.append(" ", elsewhere);
  row.querySelector('[data-field="eq"]').hidden = !(busy || item.status === STATUS.ANALYZING);

  const action = (name) => row.querySelector(`[data-action="${name}"]`);
  action("play").hidden = !item.meta || !several;
  action("play").setAttribute("aria-pressed", String(item === selected));
  action("download").hidden = !isDone;
  action("download").classList.toggle("is-saved", item.downloaded);
  setRowButton(action("download"), item.downloaded ? t.downloaded : t.download, item.file.name);
  action("retry").hidden = !(isError && item.retryable);
  action("remove").disabled = busy;
}

function updateAllRows() {
  const current = settings.get();
  items.forEach((item) => updateRow(item, current));
}

// ==================== ESTADO DE LA PÁGINA ====================
/** Lo que entra en esta conversión: las que ya estaban listas no cuentan en el avance, y las que se están abriendo cuentan como pendientes. */
const batch = () => items.filter((item) => !(earlier.has(item) && item.status === STATUS.DONE)).map((item) => (item.status === STATUS.ANALYZING ? { ...item, status: STATUS.PENDING } : item));

function renderRun() {
  if (!converting) return showRun("", 0, document.body.dataset.state === "done" ? $("filesTitle").textContent : "");
  const current = batch();
  showRun(conversionLabel(countByStatus(current)), batchProgress(current));
}

/** Decide qué se muestra: una sola acción principal por estado. */
function updateState() {
  const counts = countByStatus(items);
  const running = Boolean(converting);
  const hasWork = counts.pending + counts.analyzing > 0;
  const current = settings.get();
  let state = "queue";
  if (items.length === 0) state = "empty";
  else if (counts.done > 0 && !hasWork && !running) state = "done";
  document.body.dataset.state = state;

  $("dropzone").hidden = state !== "empty";
  $("trustLine").hidden = state !== "empty";
  $("filesSection").hidden = state === "empty";
  $("optionsSection").hidden = state !== "queue" || running || !items.some((item) => item.meta);
  $("actions").hidden = state === "empty";

  btnConvert.hidden = running || !hasWork;
  btnConvert.disabled = counts.pending === 0;
  const pending = items.filter((item) => item.status === STATUS.PENDING).map((item) => item.meta);
  setText(btnConvert, pending.length ? imageAction(TASK, pending, current, settings.canWebp) : counts.analyzing ? t.analyzing : t.convert);
  btnCancel.hidden = !running;
  btnZip.hidden = counts.done === 0 || running;
  btnZip.classList.toggle("btn-primary", state === "done");
  btnZip.classList.toggle("btn-wide", state === "done");
  setText($("zipLabel"), downloads.label() ?? (counts.done === 1 ? t.download : t.downloadAll));
  btnAgain.hidden = state !== "done";
  downloads.syncShare(state === "done");
  btnClear.hidden = running;

  settings.sync(selected && fitSize(selected.meta, current));
  setText($("taskLead"), leadText(current));
  const usable = items.filter((item) => item.meta);
  toPdf.hidden = !usable.length || !usable.every(({ meta }) => meta.kind === "jpg" || meta.kind === "png");

  $("queueHint").hidden = items.length < 2 || running || state === "done";
  setText($("queueHint"), t.imageSeveralHint);
  setText($("filesTitle"), state !== "done" ? t.files : counts.done === 1 ? t.oneReady : t.manyReady(counts.done));

  const parts = [];
  if (running) parts.push(conversionLabel(countByStatus(batch())));
  else {
    if (counts.analyzing) parts.push(t.analyzingCount(counts.analyzing));
    if (counts.pending) parts.push(t.pendingCount(counts.pending));
    if (counts.done && state !== "done") parts.push(t.readyCount(counts.done));
  }
  if (counts.error) parts.push(errorSummary(items));
  setText($("queueStatus"), parts.join(" · "));
  $("statusEq").hidden = !(running || counts.analyzing);
  renderRun();
}

// ==================== VISTA PREVIA ====================
async function renderView() {
  const item = selected;
  $("imageView").hidden = !item;
  if (!item) return void (drawn = null);
  const current = settings.get();
  const ready = readyFor(item, current);
  const output = item.result ?? ready?.result;
  // Mientras se calcula, queda lo anterior: volver a la original por un instante parecería un error.
  if (source() === "converted" && !output && !ready && drawn === item && !needsSize(current)) return;
  const version = source() === "converted" && output ? "converted" : "original";
  const shown = version === "converted" ? output : { ...item.meta, blob: item.file };
  drawn = item;
  const turn = ++drawing;
  const bitmap = await createImageBitmap(version === "converted" ? shown.blob : item.meta.source).catch(console.warn);
  if (!bitmap) return;
  if (turn === drawing) {
    const { width, height } = fitSize(bitmap, PREVIEW);
    Object.assign(canvas, { width, height });
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    canvas.setAttribute("aria-label", t.imageShown[version](item.file.name));
    setText($("imageName"), item.file.name);
    setText($("imageMeta"), `${LABELS[shown.kind]} · ${dimensions(shown)} · ${formatBytes(shown.blob.size)}`);
  }
  bitmap.close();
}

function selectItem(item) {
  const previous = selected;
  selected = item;
  showNext = false;
  if (previous && rows.has(previous.id)) updateRow(previous);
  if (item) updateRow(item);
  updateState();
  renderView();
  measure();
}

/** Siempre hay una imagen a la vista, si alguna se pudo leer. */
function ensureSelected() {
  const next = selected ? null : items.find((item) => item.meta);
  if (next) selectItem(next);
}

function applySettings() {
  settings.save();
  if (settings.sizeInputs.some((input) => input.getAttribute("aria-invalid"))) settings.invalidSize(needsSize(settings.get())); // El aviso se quita al corregirlo
  // El error pudo deberse a una opción: al cambiarla, se vuelve a intentar.
  if (!converting) for (const item of items) if (item.status === STATUS.ERROR && item.retryable) requeueFailed(item);
  updateAllRows();
  updateState();
  renderView();
  measure();
}

// ==================== AGREGAR Y ANALIZAR ====================
/** La foto HEIC en un formato que este navegador lee. Se hace una vez: cada cambio de opciones parte de esta copia. */
function openHeic(file, head, signal) {
  if (typeof OffscreenCanvas === "undefined") throw new UserError(t.imageCannotCreate(LABELS.jpg)); // Safari anterior a 16.4
  const texts = { notLoaded: t.heicNotLoaded, reloadNeeded: t.reloadNeeded, tooLarge: t.imageTooLarge, outOfMemory: t.outOfMemory };
  const job = { file, script: heifScript, wasm: heifWasm, displayP3: isDisplayP3(head), maxPixels: MAX_PIXELS, texts };
  return runWorker(new Worker(new URL("./heic-worker.js", import.meta.url)), job, { signal }, t.imageUnreadable);
}

async function readMeta(file, signal) {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  const { kind, animated } = readImage(head);
  if (!kind) throw new UserError(t.imageFormats);
  // Un PNG de pocos KB puede abrirse en gigabytes: se mide antes.
  if (kind === "png" && pngPixels(head) > MAX_PIXELS) throw new UserError(t.imageTooLarge);
  const source = kind === "heic" ? await openHeic(file, head, signal) : file;
  const bitmap = await createImageBitmap(source).catch((err) => {
    console.warn(err);
    throw new UserError(t.imageUnreadable);
  });
  const { width, height } = bitmap;
  bitmap.close();
  if (width * height > MAX_PIXELS) throw new UserError(t.imageTooLarge);
  return { kind, animated, width, height, source };
}

async function analyze(item) {
  if (!items.includes(item)) return;
  try {
    Object.assign(item, { meta: await readMeta(item.file, item.reading.signal), status: STATUS.PENDING });
  } catch (err) {
    if (!items.includes(item)) return; // La quitaron mientras se abría
    console.warn(err);
    Object.assign(item, { status: STATUS.ERROR, error: err instanceof UserError ? err.message : t.imageUnreadable });
    countError("reject", item.error);
  }
  if (!items.includes(item)) return;
  updateRow(item);
  updateState();
  if (item.meta && (!selected || showNext)) selectItem(item);
}

function addFiles(files) {
  const wasEmpty = items.length === 0;
  showNext = Boolean(selected?.result);
  [...files].forEach((file, order) => {
    const item = Object.assign(createItem(nextId++, file), { reading: new AbortController() });
    items.push(item);
    createRow(item, order);
    item.opened = analysis = analysis.then(() => analyze(item)); // Una a la vez: abrir varias fotos grandes en paralelo puede agotar la memoria
  });
  updateAllRows();
  updateState();
  // El botón que abrió el selector ya no está visible: el foco no debe perderse.
  if (wasEmpty && items.length) $("filesTitle").focus();
}

function removeItem(item) {
  const row = rows.get(item.id);
  const hadFocus = row.contains(document.activeElement);
  items.splice(items.indexOf(item), 1);
  item.reading.abort();
  rows.delete(item.id);
  animateRowOut(row);
  if (item === selected) selectItem(null);
  updateAllRows();
  updateState();
  if (hadFocus) (items.length ? $("filesTitle") : $("btnBrowse")).focus();
}

// ==================== CONVERTIR ====================
async function startConversion() {
  const wrong = settings.invalidSize(needsSize(settings.get()));
  if (wrong) {
    const more = wrong.closest("details:not([open])");
    if (more) more.open = true;
    return void setTimeout(() => wrong.focus(), more ? UNFOLD_MS : 0);
  }
  clearTimeout(typing);
  measuring?.abort();
  converting = new AbortController();
  earlier = new Set(items.filter((item) => item.status === STATUS.DONE));
  const { signal } = converting;
  const current = settings.get();
  countStep("convert");
  if (items.some((item) => item.status === STATUS.PENDING && isResized(item.meta, current))) countStep("use", "resize");
  updateState();
  btnCancel.focus({ preventScroll: true });
  // Sin las opciones la página se acorta: el avance no debe quedar arriba, fuera de la vista.
  $("actions").scrollIntoView({ block: "nearest" });

  const convertPending = () => runQueue(
    items,
    async (item) => {
      const result = await produce(item, current, signal);
      return { ...result, name: outputName(item.file.name, result.kind) };
    },
    {
      signal,
      onChange: (item) => {
        if (item.status === STATUS.ERROR) countError("fail", item.error);
        updateRow(item);
        updateState();
        if (item === selected && item.result) renderView();
      },
    },
  );
  let done = 0;
  let opening;
  const cancelled = new Promise((resolve) => signal.addEventListener("abort", resolve));
  do {
    // Abrir una foto HEIC tarda más que convertirla: sin esperar, la cola terminaría con las demás a medio abrir.
    await Promise.race([opening?.opened, cancelled]);
    done += await convertPending();
    opening = items.find(({ status }) => status === STATUS.ANALYZING);
  } while (opening && !signal.aborted);
  countConversions("image", done);
  if (done) countStep("done");

  const focusLost = document.activeElement === btnCancel;
  converting = null;
  updateAllRows();
  updateState();
  renderView();
  measure();
  if (focusLost) (document.body.dataset.state === "done" ? btnZip : btnConvert.hidden ? $("filesTitle") : btnConvert).focus();
  if (signal.aborted) {
    showToast(t.cancelled);
    countStep("cancel");
  }
}

function requeueFailed(item) {
  requeue(item);
  Object.assign(item, { retryable: false, ready: null });
}

function convertAgain() {
  if (hasUnsavedResults(items) && !confirm(t.confirmReconvert)) return;
  for (const item of items) if (item.status === STATUS.DONE) requeue(item);
  applySettings();
  $("formatTitle").focus();
}

// ==================== EVENTOS ====================
bindFilePicker(addFiles, t.dropHere);

for (const radio of settings.radios) radio.addEventListener("change", applySettings);
for (const input of settings.sizeInputs) {
  input.addEventListener("input", () => {
    clearTimeout(typing);
    typing = setTimeout(applySettings, TYPING_MS);
  });
  input.addEventListener("change", () => settings.invalidSize());
}
for (const radio of sourceRadios) radio.addEventListener("change", renderView);

toPdf.addEventListener("click", async (event) => {
  event.preventDefault();
  // Sin conexión, el service worker mostraría la portada, y esta traería las imágenes de vuelta aquí.
  if (!navigator.onLine && !(await caches.match(toPdf.pathname))) return showToast(t.toolNotSaved, "warning");
  openWith(items.filter((item) => item.meta).map((item) => item.file), toPdf.pathname);
});

queueList.addEventListener("click", (event) => {
  const item = items.find((candidate) => candidate.id === Number(event.target.closest("li")?.dataset.id));
  if (!item) return;
  switch (event.target.closest("[data-action]")?.dataset.action) {
    case "download":
      downloads.downloadItem(item);
      break;
    case "retry": {
      const optionsShown = document.body.dataset.state === "queue";
      requeueFailed(item);
      updateRow(item);
      updateState();
      btnConvert.focus({ preventScroll: true });
      // Con otras en espera, convertirlas también sería una sorpresa. Y si las opciones no estaban a la vista, el error puede deberse a una de ellas.
      const { pending, analyzing } = countByStatus(items);
      if (optionsShown && !converting && pending + analyzing === 1) startConversion();
      else measure();
      break;
    }
    case "remove":
      if (hasUnsavedResults([item]) && !confirm(t.confirmRemove)) break;
      removeItem(item);
      ensureSelected();
      break;
    default:
      if (item !== selected && item.meta && !event.target.closest("a")) selectItem(item);
  }
});

// Sin esto, el campo perdería el foco al pulsar: un aviso nuevo mueve el botón y el clic se pierde.
btnConvert.addEventListener("mousedown", (event) => event.preventDefault());
btnConvert.addEventListener("click", startConversion);
// Cancelar aparece bajo el cursor al convertir: el segundo clic de un doble clic no debe cancelar.
btnCancel.addEventListener("click", (event) => {
  if (event.detail < 2) converting?.abort();
});
btnZip.addEventListener("click", downloads.downloadAll);
btnAgain.addEventListener("click", convertAgain);
btnClear.addEventListener("click", () => {
  if (hasUnsavedResults(items) && !confirm(t.confirmRestart)) return;
  [...items].forEach(removeItem);
  downloads.clearLabel();
  $("btnBrowse").focus();
});

addEventListener("beforeunload", (event) => {
  if (converting || hasUnsavedResults(items)) event.preventDefault();
});

// ==================== INICIO ====================
settings.load();
settings.prepare().catch(console.warn).finally(applySettings);
updateState();
