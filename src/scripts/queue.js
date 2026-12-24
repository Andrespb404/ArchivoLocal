// Estado de la cola por lotes. Sin DOM ni audio, para poder probarlo con node --test.
import { t } from "./messages.js";
import { UserError } from "./shared-ui.js";

export const STATUS = {
  ANALYZING: "analyzing",
  PENDING: "pending",
  CONVERTING: "converting",
  DONE: "done",
  ERROR: "error",
};

export function createItem(id, file, rejection = null) {
  return {
    id,
    file,
    status: rejection ? STATUS.ERROR : STATUS.ANALYZING,
    error: rejection,
    retryable: false,
    progress: 0,
    stage: "",
    meta: null,
    result: null,
    downloaded: false,
    originalUrl: null,
  };
}

/**
 * Convierte de a uno los archivos pendientes. Mira la lista en cada vuelta, así que los archivos
 * agregados durante la ejecución también entran. Un fallo no detiene a los demás.
 */
/** Convierte los pendientes uno a uno y devuelve cuántos terminaron bien. */
export async function runQueue(items, convert, { signal, ready = () => true, onChange = () => {} } = {}) {
  let done = 0;
  while (!signal?.aborted) {
    const item = items.find((candidate) => candidate.status === STATUS.PENDING && ready(candidate));
    if (!item) break;

    Object.assign(item, { status: STATUS.CONVERTING, progress: 0, stage: "", error: null });
    onChange(item);
    try {
      const result = await convert(item);
      Object.assign(item, { status: STATUS.DONE, progress: 100, result, downloaded: false });
      done++;
    } catch (err) {
      if (signal?.aborted) {
        Object.assign(item, { status: STATUS.PENDING, progress: 0 });
        onChange(item);
        break;
      }
      // El texto de los demás errores es del navegador: técnico y en inglés.
      const known = err instanceof UserError;
      if (!known) console.error(err);
      const error = known ? err.message : err instanceof RangeError ? t.outOfMemory : t.conversionFailed;
      Object.assign(item, { status: STATUS.ERROR, progress: 0, retryable: true, error });
    }
    onChange(item);
  }
  return done;
}

const REPEAT_MS = 1000;
let lastMove = {}; // { item, under, at }
/**
 * Sube el archivo un puesto y lo devuelve, o null si ya es el primero.
 * Al moverse, bajo el dedo queda el botón de la fila que bajó: otro toque seguido es para el mismo archivo.
 */
export function moveItemUp(items, item, now = performance.now()) {
  const again = item === lastMove.under && now - lastMove.at < REPEAT_MS;
  if (again) ({ item } = lastMove);
  const index = items.indexOf(item);
  if (index < 1) return null;
  const under = again ? lastMove.under : items[index - 1];
  items.splice(index - 1, 2, item, items[index - 1]);
  lastMove = { item, under, at: now };
  return item;
}

/** Devuelve el archivo a pendiente. El resultado anterior queda a cargo de quien llama. */
export function requeue(item) {
  Object.assign(item, { status: STATUS.PENDING, error: null, progress: 0, result: null, downloaded: false });
}

export function countByStatus(items) {
  const counts = Object.fromEntries(Object.values(STATUS).map((status) => [status, 0]));
  for (const item of items) counts[item.status]++;
  return counts;
}

/** Texto del avance del lote, a partir de countByStatus. */
export function conversionLabel(counts) {
  const total = counts[STATUS.DONE] + counts[STATUS.CONVERTING] + counts[STATUS.PENDING];
  if (total <= 1) return t.converting;
  // Al unir PDF, los ya leídos siguen en curso hasta que se guarda el archivo final.
  return t.convertingOf(Math.min(total, counts[STATUS.DONE] + Math.max(1, counts[STATUS.CONVERTING])), total);
}

/** Avance de todo el lote, de 0 a 100. */
export function batchProgress(items) {
  const batch = items.filter(({ status }) => status === STATUS.DONE || status === STATUS.CONVERTING || status === STATUS.PENDING);
  return batch.length ? Math.floor(batch.reduce((sum, item) => sum + item.progress, 0) / batch.length) : 0;
}

/** "Codificando MP3… 43%". Algunas tareas no informan su avance: un 0% fijo parecería un bloqueo. */
export const stageLabel = ({ stage, progress }) => `${stage || t.converting}…${progress ? ` ${progress}%` : ""}`;

/** Cuántos fallaron y por qué, sin repetir motivos: un lector de pantalla no ve las filas. */
export function errorSummary(items) {
  const errors = items.filter((item) => item.status === STATUS.ERROR).map((item) => item.error);
  return errors.length ? `${t.errorCount(errors.length)}: ${[...new Set(errors)].join(" ")}` : "";
}

export const hasUnsavedResults = (items) =>
  items.some((item) => item.status === STATUS.DONE && !item.downloaded);

export function outputName(fileName, ext) {
  const base = fileName.replace(/\.[^/.]+$/, "").replace(/[/\\]/g, "_");
  return `${base} (${t.convertedSuffix}).${ext}`;
}

/** Evita nombres repetidos dentro del ZIP; sin distinguir mayúsculas porque Windows no lo hace. */
export function uniqueName(name, taken) {
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${base} ${n}${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}
