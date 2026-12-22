// Descargas de la cola: un resultado, todos en un ZIP o el archivo único de unir. Igual en audio, video y PDF.
import { countError } from "./counter.js";
import { t } from "./messages.js";
import { STATUS, uniqueName } from "./queue.js";
import { $, ZIP_MAX_BYTES, saveFile, showToast, zipBlobs } from "./shared-ui.js";

const LABEL_MS = 2200;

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

  return { label: () => label, clearLabel: () => setLabel(null), downloadItem, downloadAll };
}
