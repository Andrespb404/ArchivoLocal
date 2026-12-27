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
  formatLabel,
  getAudioContext,
  getFileFormatLabel,
  isVideoFile,
  sampleRateLabel,
  validateFile,
} from "./audio.js";
import {
  STATUS,
  batchProgress,
  conversionLabel,
  countByStatus,
  createItem,
  errorSummary,
  hasUnsavedResults,
  moveItemUp,
  outputName,
  requeue,
  runQueue,
  stageLabel,
} from "./queue.js";
import { bufferBpm } from "./bpm.js";
import { countConversions, countError, countStep } from "./counter.js";
import { createDownloads } from "./downloads.js";
import { toolLink } from "./handoff.js";
import { t } from "./messages.js";
import { applyTrimPoint, dragTrimPoint, formatTime, parseTime, trimmedDuration } from "./trim.js";
import { PEAKS, addPeaks, delayPeaks, drawTimeline, shapePeaks } from "./timeline.js";
import { audioSettings } from "./settings-audio.js";
import { videoSettings } from "./settings-video.js";
import { exceeds } from "./fit.js";
import { actionLabel, compresses, doesTask, shrinks, staysSame, usedFeatures } from "./task.js";
import { $, UserError, animateRowOut, bindFilePicker, setRowButton, setText, showRun, showToast } from "./shared-ui.js";

const FRAMES = 24; // Fotogramas de la línea de tiempo: con más, un video largo tarda demasiado en leerse
const FRAME_PIXELS = 112; // Alto de cada fotograma: el doble de lo que mide en pantalla
const TOOL = document.querySelector("[data-tool]").dataset.tool;
const TASK = $("optionsSection").dataset.task; // Lo que promete la página: "compress", "trim"… Vacío en las demás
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
const canEncode = ({ format, encoders }) => {
  const { type } = FORMAT_MAP[format];
  return type === "mp3" || type === "wav" || encoders[type];
};
const canStream = (item, current) => item.streamed && canEncode(current);

const queueList = $("queueList");
const rowTemplate = $("queueRowTemplate");
const btnConvert = $("btnConvert");
const btnCancel = $("btnCancel");
const btnZip = $("btnZip");
const btnAgain = $("btnAgain");
const btnClear = $("btnClear");

const audio = $("playerAudio");
const seek = $("playerSeek");
const timeline = $("timeline");
const trimHandles = { start: $("trimHandleStart"), end: $("trimHandleEnd") };
const trimInputs = { start: $("trimStart"), end: $("trimEnd") };
const sourceRadios = [...document.querySelectorAll('input[name="playerSource"]')];

const items = [];
const downloads = createDownloads({ items, combined: () => combined, updateRow, updateState });
const rows = new Map();
let nextId = 1;
let analysis = Promise.resolve();
let converting = null; // AbortController mientras la cola corre
let earlier = new Set(); // Los que ya estaban listos cuando empezó
let selected = null;
let reading = null; // AbortController mientras se lee la línea de tiempo
let estimating = null; // AbortController mientras se mide cuánto pesará el video comprimido
const tracks = new WeakMap(); // Por archivo o resultado: { peaks, frames, ready }
const dub = new Audio(); // Hace oír el audio nuevo mientras el video suena en silencio
let dubFile = null;
let combined = null; // Audio unido: { blob, url, name, format, sampleRate, channels, downloaded }

const joining = (current = settings.get()) => TOOL === "audio" && current.join;
/** Lo que reproduce "Convertido": el resultado propio o, si la fila entró en el audio unido, ese. */
const outputOf = (item) => item?.result ?? (item?.status === STATUS.DONE ? combined : null);
const hasUnsaved = () => hasUnsavedResults(items.filter((item) => item.result)) || Boolean(combined && !combined.downloaded);

// ==================== FILAS DE LA COLA ====================
function rowMeta(item, current) {
  if (item.status === STATUS.ERROR) return item.error;
  if (item.status === STATUS.ANALYZING) return t.analyzing;
  if (item.status === STATUS.CONVERTING) return stageLabel(item);

  const seconds = trimmedDuration(item.trim, item.meta.duration);
  const duration = formatDuration(seconds / (item.result?.speed ?? 1));
  const trim = item.trim ? [t.trimmed(formatTime(item.trim.start), formatTime(item.trim.end))] : [];
  if (item.status === STATUS.DONE && item.result) {
    const { format, blob, warnings } = item.result;
    return [`${format} · ${duration} · ${formatBytes(blob.size)} (${t.before(formatBytes(item.file.size))})`, ...trim, ...warnings].join(" · ");
  }
  if (TOOL === "video") {
    const bytes = item.status === STATUS.PENDING && estimateOf(item, current)?.bytes;
    return [`${getFileFormatLabel(item.file)} · ${duration} · ${item.meta.width}×${item.meta.height} · ${formatBytes(item.file.size)}${bytes ? ` → ≈ ${formatBytes(bytes)}` : ""}`, ...trim].join(" · ");
  }
  const source = `${getFileFormatLabel(item.file)} · ${duration} · ${formatBytes(item.file.size)}`;
  // Al unir, el tamaño estimado por archivo no dice nada del resultado.
  if (item.status === STATUS.DONE || joining(current)) return [source, ...trim].join(" · ");
  return [`${source} → ≈ ${formatBytes(estimateOutputBytes({ ...item.meta, duration: seconds / current.speed }, current))}`, ...trim].join(" · ");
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

/** Con varios archivos, cada uno se recorta por separado: su botón lo abre en el editor. */
const canEdit = (item) => Boolean(item.streamed) && item.status === STATUS.PENDING;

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
  const several = items.length > 1;
  row.classList.toggle("is-selected", several && item === selected);
  row.classList.toggle("is-playing", playing);
  row.classList.toggle("is-warned", isDone && item.result?.warnings.length > 0);
  row.style.setProperty("--p", item.progress / 100);
  const meta = row.querySelector('[data-field="meta"]');
  meta.textContent = rowMeta(item, current);
  const elsewhere = isError && !item.retryable && toolLink(item.file);
  if (elsewhere) meta.append(" ", elsewhere);
  row.querySelector('[data-field="eq"]').hidden = !(busy || playing || item.status === STATUS.ANALYZING);

  const progress = row.querySelector('[data-field="progress"]');
  progress.hidden = !busy;
  progress.value = item.progress;

  const action = (actionName) => row.querySelector(`[data-action="${actionName}"]`);
  // Con un solo archivo, se reproduce desde el editor.
  action("play").hidden = !item.meta || !several;
  let playLabel = TOOL === "video" ? t.watch : t.listen;
  if (canEdit(item)) playLabel = t.trim;
  else if (playing) playLabel = t.pause;
  setRowButton(action("play"), playLabel, name);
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

// ==================== TAREA DE LA PÁGINA ====================
const estimateKey = ({ trim }, { container, quality, height, max, rotate, mute, soundtrack, normalize, fadeIn, fadeOut }) =>
  JSON.stringify([container, quality, height, max, rotate, mute, trim, max && [soundtrack?.file.name, soundtrack?.file.size, Boolean(normalize || fadeIn || fadeOut)]]);
/** Lo que se midió con estos mismos ajustes: { key, bytes, side, error }, sin bytes mientras se mide. */
const estimateOf = (item, current) => (item.estimate?.key === estimateKey(item, current) ? item.estimate : null);

function taskLead(current) {
  const item = selected;
  if (TASK === "bpm") {
    const track = item && tracks.get(item.file);
    if (track?.bpm) return t.bpm(track.bpm);
    if (track?.ready) return t.bpmNone;
    return items.some(({ status }) => status === STATUS.ANALYZING) || item?.status === STATUS.PENDING ? t.bpmReading : "";
  }
  if (TASK === "join") return joining(current) ? t.taskLead.join : t.taskIdle.join;
  if (TASK === "trim" && item && !item.streamed) return t.trimUnreadable;
  if (!item || !doesTask(TASK, [item], current)) return item?.meta && current.max && !exceeds(item.file, current.max) ? t.alreadyFits(current.max) : t.taskIdle[TASK];
  if (TASK === "trim") return t.taskLead.trim(formatTime(item.trim.start), formatTime(item.trim.end));
  if (TASK !== "compress") return t.taskLead[TASK];
  const estimate = estimateOf(item, current);
  if (estimate?.error) return estimate.error;
  if (!estimate || estimate.failed) return t.taskLead.compress;
  if (!estimate.bytes) return t.estimating;
  if (estimate.side) return t.fits(current.max, estimate.side < Math.min(item.meta.width, item.meta.height) && estimate.side);
  const after = formatBytes(estimate.bytes);
  if (!shrinks(estimate.bytes, item.file.size)) return t.notSmaller(after);
  const result = t.estimated(formatBytes(item.file.size), after, Math.round((1 - estimate.bytes / item.file.size) * 100));
  return settings.isLowered() ? `${t.loweredQuality} ${result}` : result;
}

/** Dice, antes de convertir, qué va a pasar con el archivo que está en el editor. */
function renderTask() {
  if (!TASK) return;
  const current = settings.get();
  estimateSize(selected, current);
  setText($("taskLead"), taskLead(current));
}

/** Mide cuánto pesará el video del editor. Si cambian los ajustes o el archivo, empieza de nuevo. */
async function estimateSize(item, current) {
  if (TASK !== "compress") return;
  const wanted = !converting && item?.status === STATUS.PENDING && compresses(item, current);
  if (wanted && estimateOf(item, current)) return;
  estimating?.abort();
  if (!wanted) return;
  estimating = new AbortController();
  const { signal } = estimating;
  const estimate = { key: estimateKey(item, current), bytes: 0 };
  item.estimate = estimate;
  try {
    const { estimateVideoBytes, planVideo } = await loadVideoModule();
    const options = { ...current, trim: item.trim };
    const bytes = exceeds(item.file, current.max) ? Infinity : await estimateVideoBytes(item.file, options, item.meta.duration, signal);
    if (exceeds({ size: bytes }, current.max)) Object.assign(estimate, await planVideo(item.file, options, signal));
    else estimate.bytes = bytes;
  } catch (err) {
    if (!signal.aborted) console.warn(err);
    estimate.failed = true;
    if (current.max && err instanceof UserError) estimate.error = err.message;
  }
  if (signal.aborted) {
    if (item.estimate === estimate) item.estimate = null;
    return;
  }
  // Quien entra a comprimir espera un archivo más liviano: si Media no lo logra, se prueba Baja. Con varios, decide el usuario.
  if (items.length === 1 && !current.max && estimate.bytes && !shrinks(estimate.bytes, item.file.size)) settings.lowerQuality();
  if (rows.has(item.id)) updateRow(item);
  updateState();
}

// ==================== ESTADO DE LA PÁGINA ====================
/** Lo que entra en esta conversión: los que ya estaban listos no cuentan en el avance. */
const batch = () => items.filter((item) => !(earlier.has(item) && item.status === STATUS.DONE));

/** Se llama en cada avance: updateState haría de más. */
function renderRun() {
  if (!converting) return showRun("", 0, document.body.dataset.state === "done" ? $("filesTitle").textContent : "");
  const current = batch();
  const counts = countByStatus(current);
  const percent = batchProgress(current);
  const only = counts.done + counts.converting + counts.pending === 1 && current.find((item) => item.status === STATUS.CONVERTING);
  showRun(only ? only.stage || t.converting : joining() ? t.joining : conversionLabel(counts), percent);
}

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
  // Las opciones salen con el editor: antes, este las empujaría justo cuando se van a tocar.
  $("optionsSection").hidden = state !== "queue" || running || !items.some((item) => item.meta);
  $("actions").hidden = state === "empty";
  $("menuDrop").disabled = $("btnAddMore").hidden = running && join; // Agregar uno ahora anularía el resultado.

  btnConvert.hidden = running || !hasWork;
  const needsTwo = join && counts.pending === 1;
  // Unir ahora dejaría fuera los que se están analizando.
  const waits = counts.analyzing > 0 && (join || counts.pending === 0);
  const pending = items.filter((item) => item.status === STATUS.PENDING);
  // Se avisa antes de pulsar: si no, el usuario se entera cuando ya eligió todo.
  let blocked = "";
  if (join && !running && pending.length > 1) {
    if (!canEncode(settings.get())) blocked = t.joinNeedsFormat;
    else if (pending.filter((item) => item.streamed).length < 2) blocked = t.joinUnreadable;
  }
  const tooLong = pending.length === 1 && estimateOf(pending[0], settings.get())?.error; // Ya lo explica #taskLead
  btnConvert.disabled = counts.pending === 0 || needsTwo || waits || Boolean(blocked || tooLong);
  let convertLabel = t.convert;
  if (waits) convertLabel = t.analyzing;
  else if (needsTwo) convertLabel = t.joinNeedTwo;
  else if (join && counts.pending > 1) convertLabel = t.joinMany(counts.pending, counts.pending + counts.error);
  else if (counts.pending > 0) {
    const current = settings.get();
    const format = TOOL === "video" ? { mp4: "MP4", webm: "WebM" }[current.container] : formatLabel(FORMAT_MAP[current.format]);
    convertLabel = actionLabel(TASK, TOOL, pending, current, format, (item) => estimateOf(item, current)?.bytes);
  }
  setText(btnConvert, convertLabel);
  // En la página de una tarea, que el video sale igual ya lo dice #taskLead.
  const same = !TASK && TOOL === "video" && !running && pending.length > 0 && pending.every((item) => staysSame(item, settings.get()));
  const note = same ? t.staysSame : blocked;
  $("actionNote").hidden = !note;
  setText($("actionNote"), note);

  btnCancel.hidden = !running;
  btnZip.hidden = counts.done === 0 || running;
  btnZip.classList.toggle("btn-primary", state === "done");
  btnZip.classList.toggle("btn-wide", state === "done");
  setText($("zipLabel"), downloads.label() ?? (counts.done === 1 || combined ? t.download : t.downloadAll));
  btnAgain.hidden = state !== "done";
  downloads.syncShare(state === "done");
  btnClear.hidden = running;

  $("queueHint").hidden = items.length < 2 || running || !items.some(canEdit);
  setText($("queueHint"), t.severalHint);

  let title = t.files;
  if (state === "done") title = combined && counts.error ? t.partReady(counts.error) : counts.done === 1 || combined ? t.oneReady : t.manyReady(counts.done);
  setText($("filesTitle"), title);

  const parts = [];
  if (running) {
    parts.push(join ? t.joining : conversionLabel(countByStatus(batch())));
  } else {
    if (counts.analyzing) parts.push(t.analyzingCount(counts.analyzing));
    if (counts.pending) parts.push(t.pendingCount(counts.pending));
    if (counts.done && state !== "done") parts.push(t.readyCount(counts.done));
  }
  if (combined && !running) parts.push(`${combined.name} · ${formatBytes(combined.blob.size)}`);
  if (counts.error) parts.push(errorSummary(items));
  setText($("queueStatus"), parts.join(" · "));
  $("statusEq").hidden = !(running || counts.analyzing);
  renderRun();
  renderTask();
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
      Object.assign(item, { status: STATUS.ERROR, error: t.unreadable }); // Leerlo por partes falló, y entero no cabe
    } else {
      const buffer = await decodeFile(item.file);
      if (buffer.duration > MAX_DURATION_SECONDS) {
        Object.assign(item, { status: STATUS.ERROR, error: t.tooLong });
      } else {
        Object.assign(item, {
          status: STATUS.PENDING,
          meta: { duration: buffer.duration, sampleRate: buffer.sampleRate, channels: buffer.numberOfChannels },
        });
        // El audio ya está en memoria: la forma de onda sale de aquí, sin decodificarlo otra vez.
        const peaks = new Float32Array(PEAKS);
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) addPeaks(peaks, buffer.getChannelData(channel), 0, buffer.sampleRate, buffer.duration);
        const bpm = TOOL === "audio" ? bufferBpm(buffer) : null;
        tracks.set(item.file, { peaks, ready: true, bpm });
        if (TASK === "bpm" && bpm) countStep("bpm");
      }
    }
  } catch (err) {
    console.error(err);
    Object.assign(item, { status: STATUS.ERROR, error: err instanceof UserError ? err.message : t.unreadable });
  }
  if (item.status === STATUS.ERROR) countError("reject", item.error);
  if (!items.includes(item)) return;
  updateRow(item);
  updateState();
  ensureSelected();
}

/** Antes de rehacer un resultado que nadie descargó, se pregunta. */
const keepsCombined = () => Boolean(combined && !combined.downloaded) && !confirm(t.confirmReconvert);

function addFiles(files) {
  const wasEmpty = items.length === 0;
  if (converting && joining()) return showToast(t.joinBusy, "warning"); // Se puede soltar uno aunque el botón no esté.
  if (keepsCombined()) return;
  dropCombined();
  settings.restoreQuality?.();
  [...files].forEach((file, order) => {
    const rejection = validateFile(file, TOOL);
    const item = createItem(nextId++, file, rejection);
    items.push(item);
    createRow(item, order);
    updateRow(item);
    // Uno a la vez: decodificar en paralelo varios archivos grandes puede agotar la memoria.
    if (rejection) countError("reject", rejection);
    else analysis = analysis.then(() => analyze(item));
  });
  updateAllRows();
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
  if (item.status === STATUS.DONE && !item.result) dropCombined(); // Solo si era parte de la unión
  updateAllRows();
  updateState();
  if (hadFocus) (items.length ? $("filesTitle") : $("btnBrowse")).focus();
}

// ==================== CONVERTIR ====================
async function startConversion() {
  btnConvert.focus({ preventScroll: true }); // Al salir del campo se aplica el tiempo que se estaba escribiendo.
  // Un tiempo mal escrito no se aplicó: convertir así daría el archivo entero.
  const unread = Object.values(trimInputs).find((input) => input.getAttribute("aria-invalid") === "true");
  if (unread) return unread.focus();
  converting = new AbortController();
  earlier = new Set(items.filter((item) => item.status === STATUS.DONE));
  const { signal } = converting;
  reading?.abort(); // Leer la línea de tiempo le quitaría velocidad a la conversión
  timeline.classList.remove("is-reading");
  const current = settings.get();
  countStep("convert");
  for (const feature of usedFeatures(items.filter((item) => item.status === STATUS.PENDING), current)) countStep("use", feature);
  updateState();
  btnCancel.focus({ preventScroll: true });
  // Sin las opciones la página se acorta: el avance no debe quedar arriba, fuera de la vista.
  $("actions").scrollIntoView({ block: "nearest" });
  // Debe pedirse durante el clic; sin await porque solo OGG y AAC necesitan el contexto en marcha.
  if (TOOL === "audio") getAudioContext().resume().catch(console.warn);

  if (joining(current)) {
    await joinPending(current, signal);
    if (combined) finished(1);
  } else finished(await runQueue(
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
          if (progress === item.progress && stage === item.stage) return;
          item.progress = progress;
          item.stage = stage;
          updateRow(item);
          renderRun();
        },
      };
      let result;
      if (item.trim) countStep("use", "trim"); // Se puede recortar un archivo mientras espera su turno
      const options = item.trim ? { ...current, trim: item.trim } : current;
      if (TOOL === "video") result = await (await loadVideoModule()).convertVideo(item.file, options, report);
      else if (canStream(item, current)) result = await (await loadVideoModule()).extractAudio(item.file, options, report);
      else {
        // Solo el camino que lee por partes sabe recortar: convertir el archivo entero no sería lo que se pidió.
        if (item.trim) throw new UserError(t.trimNeedsFormat);
        if (current.speed !== 1 || current.semitones !== 0) throw new UserError(item.streamed ? t.tempoUnavailable : t.tempoUnreadable);
        // El camino clásico carga todo en memoria: un archivo que solo cabía leyéndolo por partes no puede usarlo.
        if (item.file.size > MAX_FILE_SIZE || item.meta.duration > MAX_DURATION_SECONDS) throw new UserError(t.largeNeedsFormat);
        result = await convertFile(item.file, current, report);
      }
      // Con margen: cambiar de contenedor sin recodificar puede sumar unos pocos KB, y eso no merece un aviso.
      if (TOOL === "video" && !current.soundtrack && result.blob.size > item.file.size * 1.05) warn(t.largerResult);
      else if (TASK === "compress" && !current.max && !current.soundtrack && !shrinks(result.blob.size, item.file.size)) warn(t.sameSize);
      return { ...result, warnings, speed: current.speed ?? 1, silent: current.mute || !(item.meta.channels || current.soundtrack), url: URL.createObjectURL(result.blob), name: outputName(item.file.name, result.ext) };
    },
    {
      signal,
      onChange: (item) => {
        if (item.status === STATUS.ERROR) countError("fail", item.error);
        updateRow(item);
        updateState();
        if (item === selected) showResult();
      },
    },
  ));

  const focusLost = document.activeElement === btnCancel;
  converting = null;
  updateAllRows();
  updateState();
  if (combined) showResult();
  else renderPlayer();
  readTimeline();
  if (focusLost) (document.body.dataset.state === "done" ? btnZip : btnConvert.hidden ? $("filesTitle") : btnConvert).focus();
  if (signal.aborted) {
    showToast(t.cancelled);
    countStep("cancel");
  }
}

function finished(count) {
  countConversions(TOOL, count);
  if (count) countStep("done");
}

/** Une los pendientes en un solo audio, en el orden de la lista. Si un archivo falla, solo esa fila queda en error. */
async function joinPending(current, signal) {
  // Sin lectura por partes (navegadores sin WebCodecs) no se puede unir: esas filas quedan en error y se pueden quitar.
  for (const item of items) {
    if (item.status !== STATUS.PENDING || item.streamed) continue;
    Object.assign(item, { status: STATUS.ERROR, retryable: false, error: t.joinUnreadable });
    countError("fail", t.joinUnreadable);
  }
  const pending = items.filter((item) => item.status === STATUS.PENDING);
  if (pending.length < 2) return;

  let index = 0;
  let shown = null;
  const show = (progress, stage) => {
    const key = `${index}|${progress}|${stage}`;
    if (key === shown) return;
    shown = key;
    const finishing = index === pending.length;
    pending.forEach((item, position) => {
      const active = finishing || position === index;
      Object.assign(item, {
        status: STATUS.CONVERTING,
        // Leer es la primera mitad y codificar todo junto, la segunda.
        progress: Math.round((finishing ? 100 + progress : active ? progress : position < index ? 100 : 0) / 2),
        stage: active ? stage : t.waiting,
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
    combined = { ...result, speed: current.speed, name: `${t.joinedName}.${result.ext}`, url: URL.createObjectURL(result.blob), downloaded: false };
  } catch (err) {
    pending.forEach((item) => Object.assign(item, { status: STATUS.PENDING, progress: 0 }));
    if (signal.aborted) return;
    const message = err instanceof UserError ? err.message : t.conversionFailed;
    countError("fail", message);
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

function moveUp(touched) {
  const item = moveItemUp(items, touched);
  if (!item) return;
  rows.get(item.id).after(rows.get(items[items.indexOf(item) + 1].id));
  dropCombined();
  updateAllRows();
  updateState();
  // Al llegar arriba, "Mover arriba" se oculta y el foco no debe perderse.
  const row = rows.get(item.id);
  const up = row.querySelector('[data-action="up"]');
  (up.hidden ? row.querySelector('[data-action="remove"]') : up).focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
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

// ==================== REPRODUCTOR ====================
const source = () => sourceRadios.find((radio) => radio.checked).value;

/** "≈ 120 BPM", y a cuánto queda si el original va a cambiar de velocidad. */
function renderBpm() {
  // El del resultado se calcula del original: medirlo otra vez podría dar el doble o la mitad y contradecirlo.
  const own = source() === "converted" ? selected.result : null;
  const original = own && tracks.get(selected.file)?.bpm;
  const bpm = original ? Math.round(original * own.speed) : tracks.get(playingBlob())?.bpm;
  $("playerBpm").hidden = !bpm;
  if (!bpm) return;
  const { speed } = settings.get();
  $("playerBpm").textContent = `${t.bpm(bpm)}${source() === "original" && speed !== 1 ? ` → ${Math.round(bpm * speed)}` : ""}`;
}

function playerMetaText(item) {
  if (source() === "converted" && outputOf(item)) {
    const { format, sampleRate, channels, blob, width, height } = outputOf(item);
    if (TOOL === "video") return `${format} · ${width}×${height} · ${formatBytes(blob.size)}`;
    return `${format} · ${sampleRateLabel(sampleRate)} · ${channelsLabel(channels)} · ${formatBytes(blob.size)}`;
  }
  if (TOOL === "video") return `${getFileFormatLabel(item.file)} · ${item.meta.width}×${item.meta.height} · ${formatBytes(item.file.size)}`;
  return `${getFileFormatLabel(item.file)} · ${channelsLabel(item.meta.channels)} · ${formatBytes(item.file.size)}`;
}

/** Duración de lo que está a la vista. La del resultado la da el navegador al abrirlo. */
const playerLength = () => (source() === "original" ? selected.meta.duration : audio.duration || trimmedDuration(selected.trim, selected.meta.duration));

/** Siempre hay un archivo en el editor, si alguno se pudo leer. */
function ensureSelected() {
  const next = selected ? null : items.find((item) => item.meta);
  if (next) selectItem(next);
}

/** Al terminar, el editor muestra el resultado, salvo que se esté escuchando el original. */
function showResult() {
  if (outputOf(selected) && source() === "original" && audio.paused) selectItem(selected);
  else renderPlayer();
}

/** El audio que reemplazará al del video, mientras se ve el original. */
const soundtrackFile = () => (selected && source() === "original" && settings.get().soundtrack?.file) || null;

/** Su forma de onda, a la escala del video que está en el editor. */
function soundtrackPeaks() {
  const file = soundtrackFile();
  if (!file) return null;
  const { duration } = selected.meta;
  if (tracks.get(file)?.duration !== duration) tracks.set(file, { duration, peaks: new Float32Array(PEAKS), ready: false });
  return tracks.get(file);
}

/** Mantiene el audio nuevo en el mismo instante que el video. */
function syncDub() {
  const file = soundtrackFile();
  if (file !== dubFile) {
    URL.revokeObjectURL(dub.src);
    if (file) dub.src = URL.createObjectURL(file);
    else dub.removeAttribute("src");
    dubFile = file;
  }
  const time = audio.currentTime - (selected?.trim?.start ?? 0);
  const over = time >= dub.duration || (dub.ended && time > dub.duration - 0.25);
  // Mientras el video busca o carga, el audio lo espera.
  if (!file || audio.paused || audio.seeking || audio.readyState < 3 || dub.error || time < 0 || over) return dub.pause();
  if (Math.abs(dub.currentTime - time) > 0.2) dub.currentTime = time;
  // Safari solo deja sonar desde un clic: en pausa, el próximo inicia los dos.
  if (dub.paused) dub.play().catch((err) => err.name === "NotAllowedError" && audio.pause());
}

function paintTimeline() {
  const { width, height } = outputOf(selected) && source() === "converted" ? outputOf(selected) : selected.meta;
  const track = { ...tracks.get(playingBlob()) };
  const duration = playerLength();
  const extra = soundtrackPeaks();
  if (extra) track.peaks = delayPeaks(extra.peaks, (selected.trim?.start ?? 0) / duration);
  // El resultado ya trae el volumen y los fundidos: solo el original necesita imitarlos.
  if (source() === "original" && track.peaks) {
    const current = settings.get();
    const trim = selected.trim ?? { start: 0, end: duration };
    const end = Math.min(trim.end, trim.start + (current.soundtrack?.duration ?? Infinity)); // El fundido cae donde acaba el audio nuevo
    // Los fundidos se miden en el resultado: a otra velocidad ocupan más o menos del original.
    const { speed = 1 } = current;
    const fades = { fadeIn: current.fadeIn * speed, fadeOut: current.fadeOut * speed };
    track.peaks = shapePeaks(track.peaks, { ...current, ...fades, duration, trim: { ...trim, end } });
  }
  drawTimeline($("timelineCanvas"), { ...track, duration, aspect: width / height, muted: source() === "original" && settings.get().mute });
}

const playingBlob = () => (source() === "converted" ? outputOf(selected).blob : selected.file);

/** Lee fotogramas y forma de onda de lo que está en el editor. Sin ellos, todo lo demás funciona igual. */
async function readTimeline() {
  reading?.abort();
  timeline.classList.remove("is-reading");
  if (!selected) return;
  const blob = playingBlob();
  // El camino clásico no recorta: el resultado tiene la misma forma de onda que el original.
  if (!selected.streamed) tracks.set(blob, tracks.get(selected.file));
  if (!tracks.has(blob)) tracks.set(blob, { peaks: new Float32Array(PEAKS), frames: TOOL === "video" ? Array.from({ length: FRAMES }) : null, ready: false });
  const track = tracks.get(blob);
  paintTimeline();
  const extraFile = soundtrackFile(); // Puede quitarse mientras se lee
  const extra = soundtrackPeaks();
  if ((track.ready && (!extra || extra.ready)) || converting) return;

  reading = new AbortController();
  const { signal } = reading;
  const repaint = () => signal.aborted || paintTimeline();
  try {
    timeline.classList.toggle("is-reading", !track.ready);
    const media = await loadVideoModule();
    if (extra && !extra.ready) {
      // Si falla, queda sin onda, pero el video sí debe leerse.
      await media.readPeaks(extraFile, extra.peaks, repaint, signal, extra.duration).catch(console.warn);
      if (signal.aborted) return;
      extra.ready = true;
      repaint();
    }
    if (track.ready) return;
    if (track.frames) await media.readFrames(blob, track.frames, FRAME_PIXELS, repaint, signal);
    if (!signal.aborted) await media.readPeaks(blob, track.peaks, repaint, signal);
    if (!signal.aborted) timeline.classList.remove("is-reading"); // Los BPM tardan más, pero la onda ya está
    if (TOOL === "audio" && !signal.aborted) track.bpm = await media.readBpm(blob, signal);
  } catch (err) {
    console.warn(err);
  }
  if (signal.aborted) return;
  timeline.classList.remove("is-reading");
  track.ready = true;
  paintTimeline();
  if (TOOL === "audio") renderBpm();
  if (TASK === "bpm" && track.bpm) countStep("bpm");
  renderTask();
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
  const original = source() === "original";
  const canTrim = Boolean(item.streamed && original);
  $("playerTrim").hidden = !canTrim;
  timeline.classList.toggle("can-trim", canTrim);
  const busy = item.status === STATUS.CONVERTING;
  for (const control of [$("btnTrimStart"), $("btnTrimEnd"), $("btnTrimClear"), ...Object.values(trimHandles), ...Object.values(trimInputs)]) control.disabled = busy;
  for (const handle of Object.values(trimHandles)) handle.hidden = !canTrim;
  renderTrim(original ? item.trim : null);

  // Al cargar otro archivo, el navegador vuelve a la velocidad por defecto: por eso se fijan las dos.
  if (TOOL === "audio") {
    audio.defaultPlaybackRate = audio.playbackRate = original ? settings.get().speed : 1;
    renderBpm();
  }

  if (TOOL === "video") {
    // El resultado ya sale girado y sin sonido: solo el original necesita imitarlo.
    const { rotate, mute, soundtrack } = settings.get();
    audio.muted = original && Boolean(mute || soundtrack);
    audio.dataset.turn = original ? rotate : 0;
    timeline.classList.toggle("is-silent", original ? !(item.meta.channels || soundtrack) : item.result.silent);
    syncDub();
  }
  paintTimeline();
}

/** Al control que se arrastra no se le cambia el valor: Safari ya no avisaría con "change" al soltarlo. */
function renderTrim(trim, dragging = null) {
  const { duration } = selected.meta;
  const { start, end } = trim ?? { start: 0, end: duration };
  timeline.style.setProperty("--from", start / duration);
  timeline.style.setProperty("--to", end / duration);
  for (const [which, time] of Object.entries({ start, end })) {
    const handle = trimHandles[which];
    handle.max = seekSteps(duration);
    if (which !== dragging) handle.value = (time / duration) * handle.max;
    handle.setAttribute("aria-valuetext", formatTime(time));
    const input = trimInputs[which];
    if (input === document.activeElement) continue; // No se borra lo que se está escribiendo.
    input.value = formatTime(time);
    input.removeAttribute("aria-invalid");
  }
  timeline.classList.toggle("is-trimmed", Boolean(trim));
  $("btnTrimClear").hidden = !trim;
  setText($("trimStatus"), trim ? t.trimmed(formatTime(start), formatTime(end)) : "");
}

/** Pasos de los controles: décimas de segundo, o más finos si el archivo es corto. */
const seekSteps = (duration) => Math.max(500, Math.round(duration * 10));

const draggedTrim = (which) => {
  const handle = trimHandles[which];
  const { duration } = selected.meta;
  return dragTrimPoint(selected.trim, which, (handle.value / handle.max) * duration, duration);
};

/** Aplica un recorte, o lo quita con null. Un resultado ya hecho deja de valer. */
function setTrim(trim) {
  const item = selected;
  if (item.status === STATUS.CONVERTING) return renderPlayer();
  if (JSON.stringify(trim) === JSON.stringify(item.trim ?? null)) return renderPlayer();
  if (item.result) {
    if (!item.downloaded && !confirm(t.confirmReconvert)) return renderPlayer();
    URL.revokeObjectURL(item.result.url);
    requeue(item);
  } else if (combined && item.status === STATUS.DONE) {
    if (keepsCombined()) return renderPlayer();
    dropCombined();
  }
  item.trim = trim;
  updateRow(item);
  updateState();
  renderPlayer();
}

/** Al salir del campo o pulsar Enter. Si no se entiende, lo escrito se queda para poder corregirlo. */
function typeTrim(which) {
  const input = trimInputs[which];
  const { duration } = selected.meta;
  const time = parseTime(input.value);
  input.setAttribute("aria-invalid", String(time === null));
  if (time === null) return setText($("trimStatus"), t.trimInvalid);
  setTrim(applyTrimPoint(selected.trim, which, time, duration));
  // Pudo ajustarse, o el usuario no quiso reemplazar el resultado. La reproducción no se mueve: al salir del campo se puede estar pulsando "Fin aquí".
  input.value = formatTime((selected.trim ?? { start: 0, end: duration })[which]);
}

function markTrim(which) {
  setTrim(applyTrimPoint(selected.trim, which, audio.currentTime, selected.meta.duration));
}

function loadAudio(time = 0, resume = false) {
  const item = selected;
  $("playerNote").hidden = true;
  $("btnPlay").disabled = false;
  if (!item) {
    reading?.abort();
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
  readTimeline();
  // Una sola función a la vez: la de un archivo que no llegó a cargar no debe reproducir el siguiente.
  audio.onloadedmetadata = () => {
    // Sin posición pedida no se toca: el usuario pudo buscar mientras cargaba.
    if (time) audio.currentTime = Math.min(time, audio.duration || 0);
    if (resume) audio.play().catch(() => {});
  };
}

function selectItem(item, { play = false } = {}) {
  const previous = selected;
  selected = item;
  sourceRadios[outputOf(item) ? 1 : 0].checked = true;
  $("player").hidden = !item; // Antes de dibujar: oculto, el lienzo no tiene tamaño
  loadAudio(source() === "original" ? item?.trim?.start : 0, play);
  renderPlayer();
  syncPosition();
  if (previous && rows.has(previous.id)) updateRow(previous);
  if (item) updateRow(item);
  renderTask();
}

/** El recorte que limita la reproducción: en el original se oye lo mismo que se va a convertir. */
const playedTrim = () => (source() === "original" && selected?.trim) || null;

function togglePlay() {
  if (audio.paused) {
    const trim = playedTrim();
    if (trim && (audio.currentTime < trim.start || audio.currentTime >= trim.end - 0.05)) audio.currentTime = trim.start;
    audio.play().catch((err) => {
      console.error(err);
      showToast(t.cannotPlay, "error");
    });
    if (soundtrackFile()) dub.play().catch(() => {}); // Dentro del clic: Safari no deja sonar otro audio más tarde
    syncDub();
  } else {
    audio.pause();
  }
}

function syncPlayState() {
  const paused = audio.paused;
  $("iconPlay").toggleAttribute("hidden", !paused);
  $("iconPause").toggleAttribute("hidden", paused);
  $("btnPlay").setAttribute("aria-label", paused ? t.play : t.pause);
  syncDub();
  if (selected) updateRow(selected);
  if (!paused) requestAnimationFrame(followPlayback);
}

// ==================== EVENTOS ====================
bindFilePicker(addFiles, t.dropHere);

settings.controls.forEach((element) => {
  element.addEventListener("change", () => {
    settings.sync();
    settings.save();
    updateAllRows();
    updateState();
    renderPlayer();
    if (soundtrackPeaks()?.ready === false) readTimeline();
  });
});

queueList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  const item = items.find((candidate) => candidate.id === Number(event.target.closest("li")?.dataset.id));
  if (!item) return;
  if (!button) {
    if (item !== selected && item.meta && !event.target.closest("a")) selectItem(item);
    return;
  }

  switch (button.dataset.action) {
    case "up":
      moveUp(item);
      break;
    case "play":
      if (canEdit(item)) {
        if (item !== selected) selectItem(item);
        $("player").scrollIntoView({ block: "nearest" });
        trimHandles.start.focus({ preventScroll: true });
      } else if (item === selected) togglePlay();
      else selectItem(item, { play: true });
      break;
    case "download":
      downloads.downloadItem(item);
      break;
    case "retry": {
      const optionsShown = document.body.dataset.state === "queue";
      if (converting && joining()) return showToast(t.joinBusy, "warning"); // Quedaría fuera de la unión en curso.
      if (joining() && keepsCombined()) return;
      if (joining()) dropCombined();
      requeue(item);
      item.retryable = false;
      updateRow(item);
      updateState();
      btnConvert.focus({ preventScroll: true });
      // Con otros en espera, convertirlos también sería una sorpresa. Y si las opciones no estaban a la vista, el error puede deberse a una de ellas.
      const { pending, analyzing } = countByStatus(items);
      if (optionsShown && !converting && !btnConvert.disabled && (joining() || pending + analyzing === 1)) startConversion();
      break;
    }
    case "remove": {
      const losesResult = item.result ? hasUnsavedResults([item]) : Boolean(combined && item.status === STATUS.DONE && !combined.downloaded);
      if (!losesResult || confirm(t.confirmRemove)) {
        removeItem(item);
        ensureSelected();
      }
      break;
    }
  }
});

// Sin esto, el campo de tiempo perdería el foco al pulsar: el recorte cambia los textos, el botón se mueve y el clic se pierde.
btnConvert.addEventListener("mousedown", (event) => event.preventDefault());
btnConvert.addEventListener("click", startConversion);
// Cancelar aparece bajo el cursor al convertir: el segundo clic de un doble clic no debe cancelar.
btnCancel.addEventListener("click", (event) => {
  if (event.detail < 2) converting?.abort();
});
btnZip.addEventListener("click", downloads.downloadAll);
btnAgain.addEventListener("click", convertAgain);
btnClear.addEventListener("click", () => {
  if (hasUnsaved() && !confirm(t.confirmRestart)) return;
  [...items].forEach(removeItem);
  downloads.clearLabel();
  $("btnBrowse").focus();
});

$("btnPlay").addEventListener("click", togglePlay);
$("btnTrimStart").addEventListener("click", () => markTrim("start"));
$("btnTrimEnd").addEventListener("click", () => markTrim("end"));
$("btnTrimClear").addEventListener("click", () => {
  setTrim(null);
  $("btnTrimStart").focus(); // "Quitar recorte" se oculta al usarlo
});
for (const [which, input] of Object.entries(trimInputs)) {
  input.addEventListener("change", () => typeTrim(which));
  input.addEventListener("input", () => {
    if (input.getAttribute("aria-invalid") !== "true") return;
    input.removeAttribute("aria-invalid"); // El error se quita al empezar a corregirlo.
    renderTrim(selected.trim);
  });
}
for (const [which, handle] of Object.entries(trimHandles)) {
  // Mientras se arrastra solo se muestra; se aplica al soltar, porque puede pedir confirmación.
  handle.addEventListener("input", () => {
    const trim = draggedTrim(which);
    audio.pause();
    renderTrim(trim, which);
    audio.currentTime = which === "start" ? (trim?.start ?? 0) : (trim?.end ?? selected.meta.duration);
    syncPosition();
  });
  handle.addEventListener("change", () => setTrim(draggedTrim(which)));
}

sourceRadios.forEach((radio) => {
  radio.addEventListener("change", () => {
    // El mismo instante cae antes en el resultado, si se recortó el inicio.
    const cut = selected.result ? (selected.trim?.start ?? 0) : 0;
    const speed = outputOf(selected)?.speed ?? 1;
    const time = source() === "original" ? audio.currentTime * speed + cut : (audio.currentTime - cut) / speed;
    loadAudio(Math.max(0, time), !audio.paused);
    renderPlayer();
  });
});

function syncPosition() {
  if (!selected) return;
  const length = playerLength();
  const time = Math.min(audio.currentTime, length);
  timeline.style.setProperty("--at", time / length);
  seek.max = seekSteps(length);
  seek.value = (time / length) * seek.max;
  // Con décimas mientras suena, un lector de pantalla no pararía de hablar.
  seek.setAttribute("aria-valuetext", audio.paused ? formatTime(time) : formatDuration(time));
  setText($("playerCurrent"), formatTime(time));
  setText($("playerTotal"), formatDuration(length));
  syncDub();
}

/** timeupdate llega cuatro veces por segundo: el cursor necesita seguir cada cuadro. */
function followPlayback() {
  syncPosition();
  if (!audio.paused) requestAnimationFrame(followPlayback);
}

seek.addEventListener("input", () => {
  audio.currentTime = (seek.value / seek.max) * playerLength();
  syncPosition();
});

// Con el mouse o el dedo se busca en toda la línea de tiempo; los extremos del recorte se arrastran aparte.
function seekTo(event) {
  const { left, width } = timeline.getBoundingClientRect();
  audio.currentTime = Math.min(Math.max((event.clientX - left) / width, 0), 1) * playerLength();
  syncPosition();
}
let timeBefore = null;
timeline.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || event.target.type === "range") return;
  timeBefore = audio.currentTime;
  timeline.setPointerCapture(event.pointerId);
  seekTo(event);
});
timeline.addEventListener("pointermove", (event) => {
  if (timeline.hasPointerCapture(event.pointerId)) seekTo(event);
});
timeline.addEventListener("pointerup", () => (timeBefore = null));
// El dedo no buscaba: estaba desplazando la página. Sobre un tirador no hay posición que devolver.
timeline.addEventListener("pointercancel", () => {
  if (timeBefore === null) return;
  audio.currentTime = timeBefore;
  timeBefore = null;
  syncPosition();
});
new ResizeObserver(() => selected && paintTimeline()).observe(timeline);
addEventListener("themechange", () => selected && paintTimeline());

audio.addEventListener("loadedmetadata", () => {
  if (!selected) return;
  paintTimeline();
  syncPosition();
});
audio.addEventListener("timeupdate", () => {
  const trim = playedTrim();
  if (trim && !audio.paused && audio.currentTime >= trim.end) {
    audio.pause();
    audio.currentTime = trim.end;
  }
  syncPosition();
});
// Cambiar de archivo detiene el sonido sin avisar con "pause": por eso también "emptied".
["play", "pause", "ended", "emptied"].forEach((name) => audio.addEventListener(name, syncPlayState));
audio.addEventListener("error", () => {
  if (!audio.getAttribute("src")) return;
  $("playerNote").hidden = false;
  $("btnPlay").disabled = true;
});

dub.addEventListener("error", () => dub.getAttribute("src") && showToast(t.cannotPreviewSound, "warning"));

addEventListener("beforeunload", (event) => {
  if (converting || hasUnsaved()) event.preventDefault();
});

// ==================== INICIO ====================
settings.load();
settings.prepare().catch(console.warn).finally(() => {
  settings.sync();
  updateAllRows();
  updateState();
});
settings.sync();
updateState();
