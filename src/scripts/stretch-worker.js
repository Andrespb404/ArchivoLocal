// Worker de velocidad y tono: el cálculo no congela la página, y cancelar lo termina al instante.
import { stretch, toPcm16 } from "./stretch.js";

const CHUNK = 1 << 18; // Muestras que se leen o se juntan cada vez

// Si el motor no arranca, su error llega aquí y no a la función que lo espera.
self.addEventListener("unhandledrejection", () => postMessage({ type: "error" }));

self.onmessage = async ({ data: { pcm, ...options } }) => {
  try {
    const { channels } = options;
    const bytes = channels * 2;
    let loaded = { from: 0, samples: new Int16Array(0) };
    const read = async (from, frames) => {
      const end = loaded.from + loaded.samples.length / channels;
      if (from < loaded.from || from + frames > end) loaded = { from, samples: new Int16Array(await pcm.slice(from * bytes, (from + Math.max(frames, CHUNK)) * bytes).arrayBuffer()) };
      return loaded.samples.subarray((from - loaded.from) * channels, (from - loaded.from + frames) * channels);
    };
    const parts = [];
    let waiting = [];
    let samples = 0;
    let shown = -1;
    const show = (progress) => {
      const value = Math.floor(progress * 100);
      if (value > shown) postMessage({ type: "progress", value: (shown = value) });
    };
    const keep = () => {
      parts.push(new Blob(waiting)); // El navegador puede pasar a disco lo que ya está en un Blob
      waiting = [];
      samples = 0;
    };
    const peak = await stretch({ ...options, frames: pcm.size / bytes }, read, (result, progress) => {
      waiting.push(result);
      samples += result.length;
      if (samples >= CHUNK * channels) keep();
      show(progress * 0.8);
    });
    keep();
    // De a una parte: el volumen final solo se sabe al terminar.
    for (const [index, part] of parts.entries()) {
      parts[index] = new Blob([toPcm16(new Float32Array(await part.arrayBuffer()), peak)]);
      show(0.8 + (0.2 * (index + 1)) / parts.length);
    }
    postMessage({ type: "done", result: new Blob(parts) });
  } catch (err) {
    console.error(err);
    postMessage({ type: "error" });
  }
};
