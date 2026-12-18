import {
  FORMAT_MAP,
  MAX_DURATION_SECONDS,
  MAX_FILE_SIZE,
  channelsLabel,
  convertFile,
  decodeFile,
  estimateOutputBytes,
  formatBytes,
  formatDuration,
  getAudioContext,
  getFileFormatLabel,
  isVideoFile,
  sampleRateLabel,
  validateFile,
} from "./audio.js";
import {
  STATUS,
  conversionLabel,
  countByStatus,
  createItem,
  errorSummary,
  hasUnsavedResults,
  outputName,
  requeue,
  runQueue,
  uniqueName,
} from "./queue.js";
import { t } from "./messages.js";
import { applyTrimPoint, formatTime, trimmedDuration } from "./trim.js";
import { audioSettings } from "./settings-audio.js";
import { videoSettings } from "./settings-video.js";
import { $, UserError, ZIP_MAX_BYTES, animateRowOut, bindFilePicker, saveFile, setRowButton, setText, showToast, zipBlobs } from "./shared-ui.js";

const ZIP_DONE_MS = 2200;
const TOOL = document.querySelector("[data-tool]").dataset.tool;
const settings = TOOL === "video" ? videoSettings : audioSettings;

// Con WebCodecs, audio y video se leen por partes con Mediabunny, sin cargar el archivo completo en memoria.
// Sin WebCodecs queda el camino clásico, que decodifica todo de una vez: por eso tiene límites de tamaño y duración.
const STREAMING = TOOL === "video" || typeof AudioDecoder !== "undefined";
// Si falla, suele ser una pestaña abierta antes de un despliegue: ese archivo ya no existe.
const loadVideoModule = () =>
  import("./video.js").catch((err) => {
    console.error(err);
    throw new UserError(t.reloadNeeded);
  });
/** MP3 y WAV no dependen del navegador; OGG y AAC necesitan su codificador. */
const canStream = (item, current) => {
  const { type } = FORMAT_MAP[current.format];
  return item.streamed && (type === "mp3" || type === "wav" || current.encoders[type]);
};

const queueList = $("queueList");
const rowTemplate = $("queueRowTemplate");
const btnConvert = $("btnConvert");
const btnCancel = $("btnCancel");
const btnZip = $("btnZip");
const btnAgain = $("btnAgain");
const btnClear = $("btnClear");

const audio = $("playerAudio");
const seek = $("playerSeek");
const sourceRadios = [...document.querySelectorAll('input[name="playerSource"]')];

const items = [];
const rows = new Map();
let nextId = 1;
let analysis = Promise.resolve();
let converting = null; // AbortController mientras la cola corre
let selected = null;
let zipLabel = null; // Texto temporal del botón: "Preparando ZIP…" o "Descargado"
let zipLabelTimer = null;
let combined = null; // Audio unido: { blob, url, name, format, sampleRate, channels, downloaded }

const joining = (current = settings.get()) => TOOL === "audio" && current.join;
/** Lo que reproduce "Convertido": el resultado propio o, si la fila entró en el audio unido, ese. */
const outputOf = (item) => item?.result ?? (item?.status === STATUS.DONE ? combined : null);
const hasUnsaved = () => hasUnsavedResults(items.filter((item) => item.result)) || Boolean(combined && !combined.downloaded);

// ==================== FILAS DE LA COLA ====================
function rowMeta(item, current) {
  if (item.status === STATUS.ERROR) return item.error;
  if (item.status === STATUS.ANALYZING) return t.analyzing;
  if (item.status === STATUS.CONVERTING) return `${item.stage || t.converting}… ${item.progress}%`;

  const seconds = trimmedDuration(item.trim, item.meta.duration);
  const duration = formatDuration(seconds);
  const trim = item.trim ? [t.trimmed(formatTime(item.trim.start), formatTime(item.trim.end))] : [];
  if (item.status === STATUS.DONE && item.result) {
    const { format, blob, warnings } = item.result;
    return [`${format} · ${duration} · ${formatBytes(blob.size)} (${t.before(formatBytes(item.file.size))})`, ...trim, ...warnings].join(" · ");
  }
  if (TOOL === "video") return [`${getFileFormatLabel(item.file)} · ${duration} · ${item.meta.width}×${item.meta.height} · ${formatBytes(item.file.size)}`, ...trim].join(" · ");
  const source = `${getFileFormatLabel(item.file)} · ${duration} · ${formatBytes(item.file.size)}`;
  // Al unir, el tamaño estimado por archivo no dice nada del resultado.
  if (item.status === STATUS.DONE || joining(current)) return [source, ...trim].join(" · ");
  return [`${source} → ≈ ${formatBytes(estimateOutputBytes({ ...item.meta, duration: seconds }, current))}`, ...trim].join(" · ");
}

function createRow(item, order = 0) {
  const row = rowTemplate.content.firstElementChild.cloneNode(true);
  const { name } = item.file;
  row.dataset.id = item.id;
  row.style.setProperty("--i", Math.min(order, 8)); // Entrada escalonada, con tope para lotes grandes
  const nameField = row.querySelector('[data-field="name"]');
  nameField.textContent = name;
  nameField.title = name;
  row.querySelector('[data-field="progress"]').setAttribute("aria-label", t.progressOf(name));
  setRowButton(row.querySelector('[data-action="retry"]'), t.retry, name);
  setRowButton(row.querySelector('[data-action="remove"]'), t.remove, name);
  setRowButton(row.querySelector('[data-action="up"]'), t.moveUp, name);
  rows.set(item.id, row);
  queueList.append(row);
  return row;
}

/** Un PDF en audio o video no es un error del archivo: lleva a la herramienta que lo admite. */
function pdfToolLink() {
  const link = document.createElement("a");
  link.href = document.querySelector('a[href$="/pdf.html"]').href;
  link.textContent = t.openPdfTool;
  return link;
}

function updateRow(item, current = settings.get()) {
  const row = rows.get(item.id) ?? createRow(item);
  const { name } = item.file;
  const busy = item.status === STATUS.CONVERTING;
  const isError = item.status === STATUS.ERROR;
  const isDone = item.status === STATUS.DONE;
  const playing = item === selected && !audio.paused;

  row.classList.toggle("is-busy", busy);
  row.classList.toggle("is-done", isDone);
  row.classList.toggle("is-error", isError);
  row.classList.toggle("is-selected", item === selected);
  row.classList.toggle("is-playing", playing);
  row.classList.toggle("is-warned", isDone && item.result?.warnings.length > 0);
  row.style.setProperty("--p", item.progress / 100);
  const meta = row.querySelector('[data-field="meta"]');
  meta.textContent = rowMeta(item, current);
  if (isError && /\.pdf$/i.test(name)) meta.append(" ", pdfToolLink());
  row.querySelector('[data-field="eq"]').hidden = !(busy || playing || item.status === STATUS.ANALYZING);

  const progress = row.querySelector('[data-field="progress"]');
  progress.hidden = !busy;
  progress.value = item.progress;

  const action = (actionName) => row.querySelector(`[data-action="${actionName}"]`);
  action("play").hidden = !item.meta;
  setRowButton(action("play"), playing ? t.pause : TOOL === "video" ? t.watch : t.listen, name);
  action("download").hidden = !(isDone && item.result);
  action("download").classList.toggle("is-saved", item.downloaded);
  setRowButton(action("download"), item.downloaded ? t.downloaded : t.download, name);
  action("retry").hidden = !(isError && item.retryable);
  action("up").hidden = !joining(current) || items.indexOf(item) === 0 || Boolean(converting) || Boolean(combined);
  // Unir toma la lista al empezar: quitar un archivo a mitad no lo sacaría del resultado.
  action("remove").disabled = busy || (Boolean(converting) && joining(current));
}

function updateAllRows() {
  const current = settings.get();
  items.forEach((item) => updateRow(item, current));
}

// ==================== ESTADO DE LA PÁGINA ====================
/** Decide qué se muestra: una sola acción principal por estado. */
function updateState() {
  const counts = countByStatus(items);
  const running = Boolean(converting);
  const hasWork = counts.pending + counts.analyzing > 0;
  const join = joining();

  let state = "queue";
  if (items.length === 0) state = "empty";
  else if (counts.done > 0 && !hasWork && !running) state = "done";
  document.body.dataset.state = state;

  $("dropzone").hidden = state !== "empty";
  $("trustLine").hidden = state !== "empty";
  $("filesSection").hidden = state === "empty";
  $("optionsSection").hidden = state !== "queue" || running;
  $("actions").hidden = state === "empty";
  $("btnAddMore").hidden = running && join;

  btnConvert.hidden = running || state === "done";
  const needsTwo = join && counts.pending === 1;
  btnConvert.disabled = counts.pending === 0 || needsTwo;
  let convertLabel = t.convert;
  if (needsTwo) convertLabel = t.joinNeedTwo;
  else if (counts.pending > 1) convertLabel = join ? t.joinMany(counts.pending) : t.convertMany(counts.pending);
  else if (counts.pending === 1) convertLabel = t.convertOne;
  else if (counts.analyzing > 0) convertLabel = t.analyzing;
  setText(btnConvert, convertLabel);

  btnCancel.hidden = !running;
  btnZip.hidden = counts.done === 0 || running;
  btnZip.classList.toggle("btn-primary", state === "done");
  btnZip.classList.toggle("btn-wide", state === "done");
  setText($("zipLabel"), zipLabel ?? (counts.done === 1 || combined ? t.download : t.downloadAll));
  btnAgain.hidden = state !== "done";
  btnClear.hidden = running;

  let title = t.files;
  if (state === "done") title = counts.done === 1 || combined ? t.oneReady : t.manyReady(counts.done);
  setText($("filesTitle"), title);

  const parts = [];
  if (running) {
    parts.push(join ? t.joining : conversionLabel(counts));
  } else {
    if (counts.analyzing) parts.push(t.analyzingCount(counts.analyzing));
    if (counts.pending) parts.push(t.pendingCount(counts.pending));
    if (counts.done && state !== "done") parts.push(t.readyCount(counts.done));
  }
  if (combined && !running) parts.push(`${combined.name} · ${formatBytes(combined.blob.size)}`);
  if (counts.error) parts.push(errorSummary(items));
  setText($("queueStatus"), parts.join(" · "));
  $("statusEq").hidden = !(running || counts.analyzing);
}

// ==================== AGREGAR Y ANALIZAR ====================
async function analyze(item) {
  if (!items.includes(item)) return;
  try {
    let meta = null;
    if (STREAMING) {
      const { probeMedia } = await loadVideoModule();
      meta = await probeMedia(item.file, TOOL).catch((err) => {
        // Un audio que Mediabunny no lea todavía puede servir por el camino clásico; un video, no.
        if (TOOL === "video" || isVideoFile(item.file)) throw err;
        console.warn(err);
        return null;
      });
    }
    if (meta) {
      Object.assign(item, { status: STATUS.PENDING, meta, streamed: true });
    } else if (item.file.size > MAX_FILE_SIZE) {
      Object.assign(item, { status: STATUS.ERROR, error: t.tooLarge });
    } else {
      const buffer = await decodeFile(item.file);
      if (buffer.duration > MAX_DURATION_SECONDS) {
        Object.assign(item, { status: STATUS.ERROR, error: t.tooLong });
      } else {
        Object.assign(item, {
          status: STATUS.PENDING,
          meta: { duration: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels },
        });
      }
    }
  } catch (err) {
    console.error(err);
    Object.assign(item, { status: STATUS.ERROR, error: err instanceof UserError ? err.message : t.unreadable });
  }
  if (!items.includes(item)) return;
  updateRow(item);
  updateState();
}

function addFiles(files) {
  const wasEmpty = items.length === 0;
  dropCombined();
  [...files].forEach((file, order) => {
    const rejection = validateFile(file, TOOL);
    const item = createItem(nextId++, file, rejection);
    items.push(item);
    createRow(item, order);
    updateRow(item);
    // Uno a la vez: decodificar en paralelo varios archivos grandes puede agotar la memoria.
    if (!rejection) analysis = analysis.then(() => analyze(item));
  });
  updateState();
  // El botón que abrió el selector ya no está visible: el foco no debe perderse.
  if (wasEmpty && items.length) $("filesTitle").focus();
}

function releaseUrls(item) {
  if (item.originalUrl) URL.revokeObjectURL(item.originalUrl);
  if (item.result?.url) URL.revokeObjectURL(item.result.url);
  item.originalUrl = null;
}

function removeItem(item) {
  const row = rows.get(item.id);
  const hadFocus = row.contains(document.activeElement);
  items.splice(items.indexOf(item), 1);
  rows.delete(item.id);
  animateRowOut(row);
  if (item === selected) selectItem(null);
  releaseUrls(item);
  dropCombined();
  updateAllRows();
  updateState();
  if (hadFocus) (items.length ? $("filesTitle") : $("btnBrowse")).focus();
}

// ==================== CONVERTIR ====================
async function startConversion() {
  const hadFocus = document.activeElement === btnConvert;
  converting = new AbortController();
  const { signal } = converting;
  const current = settings.get();
  updateState();
  if (hadFocus) btnCancel.focus();
  // Debe pedirse durante el clic; sin await porque solo OGG y AAC necesitan el contexto en marcha.
  if (TOOL === "audio") getAudioContext().resume().catch(console.warn);

  if (joining(current)) {
    await joinPending(current, signal);
    // Si llegó un archivo durante la unión (arrastrándolo), el resultado no lo incluye: no debe ofrecerse como completo.
    if (items.some((item) => item.status === STATUS.PENDING || item.status === STATUS.ANALYZING)) dropCombined();
  } else await runQueue(
    items,
    async (item) => {
      // Además del aviso pasajero, quedan en la fila: cambian lo que el usuario se lleva.
      const warnings = [];
      const warn = (message) => {
        warnings.push(message);
        showToast(message, "warning");
      };
      const report = {
        signal,
        onWarning: warn,
        onProgress: (progress, stage) => {
          item.progress = progress;
          item.stage = stage;
          updateRow(item);
        },
      };
      let result;
      const options = item.trim ? { ...current, trim: item.trim } : current;
      if (TOOL === "video") result = await (await loadVideoModule()).convertVideo(item.file, options, report);
      else if (canStream(item, current)) result = await (await loadVideoModule()).extractAudio(item.file, options, report);
      else {
        // Solo el camino que lee por partes sabe recortar: convertir el archivo entero no sería lo que se pidió.
        if (item.trim) throw new UserError(t.trimNeedsFormat);
        // El camino clásico carga todo en memoria: un archivo que solo cabía leyéndolo por partes no puede usarlo.
        if (item.file.size > MAX_FILE_SIZE) throw new UserError(t.tooLarge);
        if (item.meta.duration > MAX_DURATION_SECONDS) throw new UserError(t.tooLong);
        result = await convertFile(item.file, current, report);
      }
      // Con margen: cambiar de contenedor sin recodificar puede sumar unos pocos KB, y eso no merece un aviso.
      if (TOOL === "video" && result.blob.size > item.file.size * 1.05) warn(t.largerResult);
      return { ...result, warnings, url: URL.createObjectURL(result.blob), name: outputName(item.file.name, result.ext) };
    },
    {
      signal,
      onChange: (item) => {
        updateRow(item);
        updateState();
        if (item === selected) renderPlayer();
      },
    },
  );

  const focusLost = document.activeElement === btnCancel;
  converting = null;
  updateAllRows();
  updateState();
  if (focusLost) (document.body.dataset.state === "done" ? btnZip : btnConvert).focus();
  if (signal.aborted) showToast(t.cancelled);
}

/** Une los pendientes en un solo audio, en el orden de la lista. Si un archivo falla, solo esa fila queda en error. */
async function joinPending(current, signal) {
  const { type } = FORMAT_MAP[current.format];
  if (!(type === "mp3" || type === "wav" || current.encoders[type])) return showToast(t.joinNeedsFormat, "error");
  // Sin lectura por partes (navegadores sin WebCodecs) no se puede unir: esas filas quedan en error y se pueden quitar.
  for (const item of items) {
    if (item.status === STATUS.PENDING && !item.streamed) Object.assign(item, { status: STATUS.ERROR, retryable: false, error: t.joinUnreadable });
  }
  const pending = items.filter((item) => item.status === STATUS.PENDING);
  if (pending.length < 2) return;

  let index = 0;
  const show = (progress, stage) => {
    const finishing = index === pending.length;
    pending.forEach((item, position) => {
      const active = finishing || position === index;
      Object.assign(item, {
        status: STATUS.CONVERTING,
        progress: active ? progress : position < index ? 100 : 0,
        stage: active ? stage : position < index ? t.ready : t.waiting,
      });
      updateRow(item);
    });
    updateState();
  };
  try {
    const { joinAudio } = await loadVideoModule();
    const parts = pending.map((item) => ({ file: item.file, trim: item.trim, sampleRate: item.meta.sampleRate }));
    const result = await joinAudio(parts, current, {
      signal,
      onItem: (next) => {
        index = next;
        show(0, t.reading);
      },
      onProgress: show,
    });
    pending.forEach((item) => Object.assign(item, { status: STATUS.DONE, progress: 100, downloaded: false }));
    combined = { ...result, name: `${t.joinedName}.${result.ext}`, url: URL.createObjectURL(result.blob), downloaded: false };
  } catch (err) {
    pending.forEach((item) => Object.assign(item, { status: STATUS.PENDING, progress: 0 }));
    if (signal.aborted) return;
    const message = err instanceof UserError ? err.message : t.conversionFailed;
    if (index < pending.length) Object.assign(pending[index], { status: STATUS.ERROR, retryable: true, error: message });
    else showToast(message, "error");
  }
}

/** Cambiar la lista invalida el audio unido: sus archivos vuelven a estar pendientes. */
function dropCombined() {
  if (!combined) return;
  URL.revokeObjectURL(combined.url);
  combined = null;
  for (const item of items) if (item.status === STATUS.DONE && !item.result) requeue(item);
  if (selected) renderPlayer();
}

function moveUp(item) {
  const index = items.indexOf(item);
  if (index < 1) return;
  items.splice(index - 1, 0, items.splice(index, 1)[0]);
  rows.get(item.id).after(rows.get(items[index].id));
  dropCombined();
  updateAllRows();
  updateState();
  // Al llegar arriba, "Mover arriba" se oculta y el foco no debe perderse.
  const row = rows.get(item.id);
  const up = row.querySelector('[data-action="up"]');
  (up.hidden ? row.querySelector('[data-action="remove"]') : up).focus({ preventScroll: true });
}

function convertAgain() {
  if (hasUnsaved() && !confirm(t.confirmReconvert)) return;
  dropCombined();
  for (const item of items) {
    if (item.status !== STATUS.DONE) continue;
    URL.revokeObjectURL(item.result.url);
    requeue(item);
  }
  updateAllRows();
  updateState();
  if (selected) renderPlayer();
  $("formatTitle").focus();
}

// ==================== DESCARGAS ====================
function downloadItem(item) {
  saveFile(item.result.blob, item.result.name);
  item.downloaded = true;
  updateRow(item);
}

function setZipLabel(text, clearAfter = 0) {
  clearTimeout(zipLabelTimer);
  zipLabel = text;
  updateState();
  if (clearAfter) zipLabelTimer = setTimeout(() => setZipLabel(null), clearAfter);
}

async function downloadAll() {
  if (combined) {
    saveFile(combined.blob, combined.name);
    combined.downloaded = true;
    return setZipLabel(t.downloaded, ZIP_DONE_MS);
  }
  const done = items.filter((item) => item.status === STATUS.DONE && item.result);
  if (done.length === 1) {
    downloadItem(done[0]);
    return setZipLabel(t.downloaded, ZIP_DONE_MS);
  }

  const total = done.reduce((sum, item) => sum + item.result.blob.size, 0);
  if (total >= ZIP_MAX_BYTES) return showToast(t.zipTooLarge, "error");

  btnZip.disabled = true;
  $("zipEq").hidden = false;
  setZipLabel(t.zipPreparing);
  try {
    const taken = new Set();
    const zip = await zipBlobs(done.map((item) => ({ name: uniqueName(item.result.name, taken), blob: item.result.blob })));
    saveFile(zip, "AudioLocal.zip");
    done.forEach((item) => (item.downloaded = true));
    updateAllRows();
    setZipLabel(t.downloaded, ZIP_DONE_MS);
  } catch (err) {
    console.error(err);
    setZipLabel(null);
    showToast(t.zipFailed, "error");
  } finally {
    btnZip.disabled = false;
    $("zipEq").hidden = true;
  }
}

// ==================== REPRODUCTOR ====================
const source = () => sourceRadios.find((radio) => radio.checked).value;

function playerMetaText(item) {
  if (source() === "converted" && outputOf(item)) {
    const { format, sampleRate, channels, blob, width, height } = outputOf(item);
    if (TOOL === "video") return `${format} · ${width}×${height} · ${formatBytes(blob.size)}`;
    return `${format} · ${sampleRateLabel(sampleRate)} · ${channelsLabel(channels)} · ${formatBytes(blob.size)}`;
  }
  if (TOOL === "video") return `${getFileFormatLabel(item.file)} · ${item.meta.width}×${item.meta.height} · ${formatBytes(item.file.size)}`;
  return `${getFileFormatLabel(item.file)} · ${channelsLabel(item.meta.channels)} · ${formatBytes(item.file.size)}`;
}

/** Actualiza textos y controles sin interrumpir lo que esté sonando. */
function renderPlayer() {
  const item = selected;
  $("player").hidden = !item;
  if (!item) return;

  if (!outputOf(item) && source() === "converted") {
    sourceRadios[0].checked = true;
    loadAudio();
  }
  $("playerCompare").hidden = !outputOf(item);
  $("playerName").textContent = item.file.name;
  $("playerName").title = item.file.name;
  $("playerMeta").textContent = playerMetaText(item);

  // Se recorta sobre el original; el camino clásico no sabe recortar.
  $("playerTrim").hidden = !item.streamed || source() !== "original";
  const busy = item.status === STATUS.CONVERTING;
  for (const id of ["btnTrimStart", "btnTrimEnd", "btnTrimClear"]) $(id).disabled = busy;
  $("btnTrimClear").hidden = !item.trim;
  setText($("trimStatus"), item.trim ? t.trimmed(formatTime(item.trim.start), formatTime(item.trim.end)) : "");
}

/** Marca el inicio o el fin del recorte en la posición actual, o lo quita. Un resultado ya hecho deja de valer. */
function setTrim(which) {
  const item = selected;
  if (!item || item.status === STATUS.CONVERTING) return;
  const trim = which === "clear" ? null : applyTrimPoint(item.trim, which, audio.currentTime, item.meta.duration);
  if (JSON.stringify(trim) === JSON.stringify(item.trim ?? null)) return;
  if (item.result) {
    if (!item.downloaded && !confirm(t.confirmReconvert)) return;
    URL.revokeObjectURL(item.result.url);
    requeue(item);
  } else if (combined && item.status === STATUS.DONE) {
    if (!combined.downloaded && !confirm(t.confirmReconvert)) return;
    dropCombined();
  }
  item.trim = trim;
  updateRow(item);
  updateState();
  renderPlayer();
}

function loadAudio(time = 0, resume = false) {
  const item = selected;
  if (!item) {
    audio.removeAttribute("src");
    audio.load();
    return;
  }
  if (source() === "converted" && outputOf(item)) {
    audio.src = outputOf(item).url;
  } else {
    item.originalUrl ??= URL.createObjectURL(item.file);
    audio.src = item.originalUrl;
  }
  audio.addEventListener(
    "loadedmetadata",
    () => {
      audio.currentTime = Math.min(time, audio.duration || 0);
      if (resume) audio.play().catch(() => {});
    },
    { once: true },
  );
}

function selectItem(item, { play = false } = {}) {
  const previous = selected;
  selected = item;
  sourceRadios[outputOf(item) ? 1 : 0].checked = true;
  seek.value = 0;
  seek.style.setProperty("--pos", "0%");
  $("playerCurrent").textContent = "0:00";
  loadAudio(0, play);
  renderPlayer();
  if (previous && rows.has(previous.id)) updateRow(previous);
  if (item) updateRow(item);
}

function togglePlay() {
  if (audio.paused) {
    audio.play().catch((err) => {
      console.error(err);
      showToast(t.cannotPlay, "error");
    });
  } else {
    audio.pause();
  }
}

function syncPlayState() {
  const paused = audio.paused;
  $("iconPlay").toggleAttribute("hidden", !paused);
  $("iconPause").toggleAttribute("hidden", paused);
  $("btnPlay").setAttribute("aria-label", paused ? t.play : t.pause);
  if (selected) updateRow(selected);
}

// ==================== EVENTOS ====================
bindFilePicker(addFiles, t.dropHere);

settings.controls.forEach((element) => {
  element.addEventListener("change", () => {
    settings.sync();
    settings.save();
    updateAllRows();
    updateState();
  });
});

queueList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const item = items.find((candidate) => candidate.id === Number(button.closest("li").dataset.id));
  if (!item) return;

  switch (button.dataset.action) {
    case "up":
      moveUp(item);
      break;
    case "play":
      if (item === selected) togglePlay();
      else selectItem(item, { play: true });
      break;
    case "download":
      downloadItem(item);
      break;
    case "retry":
      requeue(item);
      item.retryable = false;
      updateRow(item);
      updateState();
      break;
    case "remove": {
      const losesResult = item.result ? hasUnsavedResults([item]) : Boolean(combined && item.status === STATUS.DONE && !combined.downloaded);
      if (!losesResult || confirm(t.confirmRemove)) removeItem(item);
      break;
    }
  }
});

btnConvert.addEventListener("click", startConversion);
// Cancelar aparece bajo el cursor al convertir: el segundo clic de un doble clic no debe cancelar.
btnCancel.addEventListener("click", (event) => {
  if (event.detail < 2) converting?.abort();
});
btnZip.addEventListener("click", downloadAll);
btnAgain.addEventListener("click", convertAgain);
btnClear.addEventListener("click", () => {
  if (hasUnsaved() && !confirm(t.confirmRestart)) return;
  [...items].forEach(removeItem);
  setZipLabel(null);
  $("btnBrowse").focus();
});

$("btnPlay").addEventListener("click", togglePlay);
$("btnTrimStart").addEventListener("click", () => setTrim("start"));
$("btnTrimEnd").addEventListener("click", () => setTrim("end"));
$("btnTrimClear").addEventListener("click", () => setTrim("clear"));
$("btnPlayerClose").addEventListener("click", () => {
  const row = selected && rows.get(selected.id);
  selectItem(null);
  row?.querySelector('[data-action="play"]').focus();
});

sourceRadios.forEach((radio) => {
  radio.addEventListener("change", () => {
    loadAudio(audio.currentTime, !audio.paused);
    renderPlayer();
  });
});

function syncSeekFill() {
  const position = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
  seek.style.setProperty("--pos", `${position}%`);
}

seek.addEventListener("input", () => {
  audio.currentTime = Number(seek.value);
  syncSeekFill();
});
audio.addEventListener("loadedmetadata", () => {
  seek.max = audio.duration || 0;
  $("playerTotal").textContent = formatDuration(audio.duration || 0);
});
audio.addEventListener("timeupdate", () => {
  seek.value = audio.currentTime;
  syncSeekFill();
  const current = formatDuration(audio.currentTime);
  $("playerCurrent").textContent = current;
  seek.setAttribute("aria-valuetext", current);
});
["play", "pause", "ended"].forEach((name) => audio.addEventListener(name, syncPlayState));
audio.addEventListener("error", () => {
  if (audio.getAttribute("src")) showToast(t.browserCannotPlay, "warning");
});

addEventListener("beforeunload", (event) => {
  if (converting || hasUnsaved()) event.preventDefault();
});

// ==================== INICIO ====================
settings.load();
settings.prepare().catch(console.warn).finally(() => {
  settings.sync();
  updateAllRows();
});
settings.sync();
updateState();
