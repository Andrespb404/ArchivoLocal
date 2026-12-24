// Pulso aproximado de una canción: mide los golpes por zonas de frecuencia y busca cada cuánto se repiten.
export const BPM_SECONDS = 90; // Se mide el centro del audio
const FRAMES_PER_SECOND = 200;
const MIN_BPM = 60;
const MAX_BPM = 190;
const MIN_RISE = 0.08; // Un tono sostenido también sube y baja un poco: eso no es un golpe
const MIN_SECONDS = 6;
const MIN_CONFIDENCE = 0.2; // Por debajo no hay un pulso claro: una voz o un ambiente no debe mostrar un número

/** Acumula los golpes de un audio que llega por partes. `add` recibe muestras en mono. */
export function onsetMeter(sampleRate) {
  const hop = Math.round(sampleRate / FRAMES_PER_SECOND);
  // Graves, medios y agudos por separado: un bombo no debe taparse con un acorde sostenido.
  const lowPass = [150, 2500].map((hz) => 1 - Math.exp((-2 * Math.PI * hz) / sampleRate));
  // La energía sigue al golpe, no a la onda: un grave de 90 Hz sube y baja más lento que cada medida.
  const smooth = 1 - Math.exp(-1 / (0.03 * FRAMES_PER_SECOND));
  const onsets = [];
  let low = 0;
  let mid = 0;
  let energy = [0, 0, 0];
  let average = [0, 0, 0];
  let previous = null;
  let count = 0;
  return {
    onsets,
    rate: sampleRate / hop,
    add(data) {
      for (const value of data) {
        low += lowPass[0] * (value - low);
        mid += lowPass[1] * (value - mid);
        energy[0] += low * low;
        energy[1] += (mid - low) ** 2;
        energy[2] += (value - mid) ** 2;
        if (++count < hop) continue;
        average = average.map((value, band) => value + smooth * (energy[band] / hop - value));
        const levels = average.map((value) => Math.log1p(value * 1000));
        onsets.push(previous ? levels.reduce((sum, level, band) => sum + Math.max(0, level - previous[band] - MIN_RISE), 0) : 0);
        previous = levels;
        energy = [0, 0, 0];
        count = 0;
      }
    },
  };
}

/** Pulso de un audio ya decodificado (AudioBuffer), medido en su centro. */
export function bufferBpm(buffer) {
  const { sampleRate, numberOfChannels, length } = buffer;
  const mono = new Float32Array(Math.min(length, BPM_SECONDS * sampleRate));
  const from = Math.floor((length - mono.length) / 2);
  for (let channel = 0; channel < numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += data[from + i] / numberOfChannels;
  }
  const meter = onsetMeter(sampleRate);
  meter.add(mono);
  return estimateBpm(meter);
}

/** Pulsos por minuto, o null si no hay un ritmo claro. Puede dar el doble o la mitad, como cualquier detector. */
export function estimateBpm({ onsets, rate }) {
  if (onsets.length < MIN_SECONDS * rate) return null;
  // Solo cuenta lo que sobresale de su alrededor: un pasaje fuerte no debe pesar más que uno suave.
  const reach = Math.round(rate / 2);
  let sum = 0;
  const signal = onsets.map((_, i) => {
    if (i === 0) for (let j = 0; j < reach; j++) sum += onsets[j];
    sum += (onsets[i + reach] ?? 0) - (onsets[i - reach - 1] ?? 0);
    return Math.max(0, onsets[i] - (sum / (2 * reach + 1)) * 1.2);
  });
  const mean = signal.reduce((total, value) => total + value, 0) / signal.length;
  const centered = signal.map((value) => value - mean);

  const maxLag = Math.min(signal.length - 1, Math.ceil((8 * 60 * rate) / MIN_BPM) + 2);
  const similarity = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    for (let i = lag; i < centered.length; i++) similarity[lag] += centered[i] * centered[i - lag];
    similarity[lag] /= centered.length - lag;
  }
  if (!(similarity[0] > 0)) return null;
  // Un golpe no cae siempre en la misma fracción: vale el mejor parecido a un paso de distancia.
  const at = (lag) => {
    const near = Math.round(lag);
    return near >= maxLag ? 0 : Math.max(similarity[near - 1], similarity[near], similarity[near + 1]) / similarity[0];
  };
  const repeats = (bpm, beats) => beats.reduce((total, beat) => total + at((beat * 60 * rate) / bpm), 0) / beats.length;

  let best = { score: 0 };
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.25) {
    // Entre un tempo y su doble, gana el más cercano a 120, que es donde se suele llevar el pulso.
    const preference = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.8) ** 2);
    const score = repeats(bpm, [1, 2, 3, 4]) * preference;
    if (score > best.score) best = { bpm, score };
  }
  if (!best.bpm || repeats(best.bpm, [1, 2, 4]) < MIN_CONFIDENCE) return null;
  // Más pulsos de distancia, más precisión.
  let exact = { score: 0, bpm: best.bpm };
  for (let bpm = best.bpm * 0.98; bpm <= best.bpm * 1.02; bpm += 0.05) {
    const score = [2, 4, 8].reduce((total, beat) => {
      const position = (beat * 60 * rate) / bpm;
      const index = Math.floor(position);
      return index + 1 > maxLag ? total : total + similarity[index] * (1 - position + index) + similarity[index + 1] * (position - index);
    }, 0);
    if (score > exact.score) exact = { score, bpm };
  }
  return Math.round(exact.bpm);
}
