// Descargas de la cola: un resultado, todos en un ZIP o el archivo único de unir. Igual en audio, video y PDF.
import { countError, countStep } from "./counter.js";
import { t } from "./messages.js";
import { STATUS, uniqueName } from "./queue.js";
import { $, ZIP_MAX_BYTES, saveFile, showToast, zipBlobs } from "./shared-ui.js";

const LABEL_MS = 2200;
const SHARE_MAX_BYTES = 50 * 1024 ** 2; // Con más, muchas apps rechazan el archivo o la hoja de compartir falla.
const SHARE_MAX_FILES = 10; // Límite de Chrome

/** `combined()` devuelve el archivo único, si lo hay. `label()` es el texto temporal del botón: "Preparando ZIP…" o "Descargado". */
export function createDownloads({ items, combined, updateRow, updateState }) {
  let label = null;
  let timer = null;

  function setLabel(text, clearAfter = 0) {
    clearTimeout(timer);
    label = text;
    updateState();
    if (clearAfter) timer = setTimeout(() => setLabel(null), clearAfter);
  }

  function downloadItem(item) {
    saveFile(item.result.blob, item.result.name);
    item.downloaded = true;
    updateRow(item);
  }

  async function downloadAll() {
    const single = combined();
    if (single) {
      saveFile(single.blob, single.name);
      single.downloaded = true;
      return setLabel(t.downloaded, LABEL_MS);
    }
    const done = items.filter((item) => item.status === STATUS.DONE && item.result);
    if (done.length === 1) {
      downloadItem(done[0]);
      return setLabel(t.downloaded, LABEL_MS);
    }
    if (done.reduce((sum, item) => sum + item.result.blob.size, 0) >= ZIP_MAX_BYTES) {
      countError("fail", t.zipTooLarge);
      return showToast(t.zipTooLarge, "error");
    }

    $("btnZip").disabled = true;
    $("zipEq").hidden = false;
    setLabel(t.zipPreparing);
    try {
      const taken = new Set();
      saveFile(await zipBlobs(done.map((item) => ({ name: uniqueName(item.result.name, taken), blob: item.result.blob }))), "ArchivoLocal.zip");
      for (const item of done) {
        item.downloaded = true;
        if (items.includes(item)) updateRow(item);
      }
      setLabel(t.downloaded, LABEL_MS);
    } catch (err) {
      console.error(err);
      setLabel(null);
      showToast(t.zipFailed, "error");
      countError("fail", t.zipFailed);
    } finally {
      $("btnZip").disabled = false;
      $("zipEq").hidden = true;
    }
  }

  /** Los resultados que se pueden pasar a otra app, como File. Solo en pantallas táctiles: en una computadora se descarga y se adjunta. */
  function shareable() {
    if (!navigator.canShare || !matchMedia("(pointer: coarse)").matches) return [];
    const single = combined();
    const results = single ? [single] : items.filter((item) => item.status === STATUS.DONE && item.result).map((item) => item.result);
    // Chrome en Android rechaza los ZIP y más de diez archivos, pero canShare no lo dice.
    if (results.length > SHARE_MAX_FILES || results.some(({ name }) => name.endsWith(".zip"))) return [];
    if (results.reduce((sum, { blob }) => sum + blob.size, 0) > SHARE_MAX_BYTES) return [];
    const taken = new Set();
    const files = results.map(({ blob, name }) => {
      const type = blob.type.split(";")[0];
      return new File([blob], uniqueName(name, taken), { type: type === "audio/mp4" ? "audio/x-m4a" : type }); // El único nombre de M4A que Chrome acepta en Android.
    });
    return files.length && navigator.canShare({ files }) ? files : [];
  }

  const btnShare = $("btnShare");
  btnShare.addEventListener("click", async () => {
    btnShare.disabled = true;
    try {
      // Sin nada que esperar antes: el navegador exige que salga directo del toque.
      await navigator.share({ files: shareable() });
      countStep("share");
    } catch (err) {
      if (err.name === "AbortError") return; // La persona cerró la hoja de compartir.
      console.warn(err);
      showToast(t.shareFailed, "error");
      countError("fail", t.shareFailed);
    } finally {
      btnShare.disabled = false;
    }
  });
  const syncShare = (done) => (btnShare.hidden = !done || !shareable().length);

  return { syncShare, label: () => label, clearLabel: () => setLabel(null), downloadItem, downloadAll };
}
