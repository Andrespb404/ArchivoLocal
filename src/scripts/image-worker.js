// Worker de imágenes: una foto grande no congela la página, y cancelar lo termina al instante.
import { encodeImage } from "./image.js";
import { t } from "./messages.js";
import { UserError } from "./shared-ui.js";

self.onmessage = async ({ data }) => {
  try {
    postMessage({ type: "done", result: await encodeImage(data) });
  } catch (err) {
    if (!(err instanceof UserError)) console.error(err);
    postMessage({ type: "error", message: err instanceof UserError ? err.message : err instanceof RangeError ? t.outOfMemory : null });
  }
};
