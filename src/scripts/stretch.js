// Velocidad y tono por separado, con Signalsmith Stretch (WebAssembly).
const BLOCK = 4096;
const TONALITY_HZ = 8000; // Valor de la librería: por encima, los agudos se mueven menos y suenan más naturales
let Processor;
let ready;

/**
 * La librería solo se publica como nodo de Web Audio, que exige tener toda la canción en memoria. Aquí se la registra
 * con un nodo de mentira para usar su motor directo, por partes y fuera de la página.
 */
async function loadEngine() {
  const loaded = new Promise((resolve) => (ready = resolve));
  globalThis.sampleRate ??= 48000;
  globalThis.AudioWorkletProcessor ??= class {
    port = { postMessage: ([type]) => type === "ready" && ready() };
  };
  globalThis.registerProcessor = (_, processor) => (Processor = processor);
  await import("signalsmith-stretch");
  const node = new Processor({ numberOfOutputs: 1, outputChannelCount: [2] });
  await loaded;
  return node.wasmModule;
}

/**
 * Cambia un audio PCM de 16 bits. `read(from, frames)` entrega muestras intercaladas; `write` recibe las nuevas, con
 * decimales y sin recortar. Devuelve el pico: el motor puede pasarse del máximo aunque el original no lo hiciera.
 */
export async function stretch({ frames, channels, sampleRate, speed, semitones }, read, write) {
  const engine = await loadEngine();
  engine._presetDefault(channels, sampleRate);
  engine._reset();
  engine._setTransposeSemitones(semitones, TONALITY_HZ / sampleRate);
  const room = Math.ceil(BLOCK / Math.min(speed, 1)) + 1;
  const pointer = engine._setBuffers(channels, room) / 4;
  const total = Math.round(frames / speed);
  // El motor entrega con retraso: ese principio se descarta, y al final se le da silencio hasta que salga todo.
  let skip = Math.round(engine._outputLatency() + engine._inputLatency() / speed);
  let written = 0;
  let peak = 0;
  for (let from = 0, made = 0; written < total; from += BLOCK) {
    const samples = from < frames ? await read(from, Math.min(BLOCK, frames - from)) : new Int16Array(0);
    const count = Math.round((from + BLOCK) / speed) - made;
    made += count;
    let heap = new Float32Array(engine.HEAP8.buffer);
    for (let channel = 0; channel < channels; channel++) {
      const start = pointer + channel * room;
      for (let i = 0; i < BLOCK; i++) heap[start + i] = (samples[i * channels + channel] ?? 0) / 32768;
    }
    engine._process(BLOCK, count);
    heap = new Float32Array(engine.HEAP8.buffer); // La memoria pudo crecer
    const first = Math.min(skip, count);
    skip -= first;
    const length = Math.min(count - first, total - written);
    if (length <= 0) continue;
    const result = new Float32Array(length * channels);
    for (let channel = 0; channel < channels; channel++) {
      const start = pointer + (channels + channel) * room + first;
      for (let i = 0; i < length; i++) {
        const value = heap[start + i];
        result[i * channels + channel] = value;
        peak = Math.max(peak, Math.abs(value));
      }
    }
    written += length;
    write(result, written / total);
  }
  return peak;
}

/** Pasa a 16 bits. Si el pico se pasa del máximo, baja todo por igual en vez de recortar, que distorsiona. */
export function toPcm16(samples, peak) {
  const gain = 32767 / Math.max(1, peak);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(samples[i] * gain);
  return pcm;
}
