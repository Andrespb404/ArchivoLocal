// Lectura y conversión de video en el navegador. Se carga solo cuando hace falta, porque Mediabunny es grande.
import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  MatroskaInputFormat,
  Mp3OutputFormat,
  Mp4InputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  Quality,
  StreamTarget,
  WavOutputFormat,
  WebMOutputFormat,
  canEncodeVideo,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from "mediabunny";
import { FORMAT_MAP, applyFade, formatBytes, formatDuration, formatLabel, id3HeaderSize, mp3StreamEncoder, targetSampleRate, wavData, wavHeader } from "./audio.js";
import { BPM_SECONDS, estimateBpm, onsetMeter } from "./bpm.js";
import { PART_SIZE, writeAt } from "./blob-parts.js";
import { MB, MIN_BITS_PER_PIXEL, exceeds, fitVideo, tighten } from "./fit.js";
import { t } from "./messages.js";
import { UserError, runWorker } from "./shared-ui.js";
import { addPeaks } from "./timeline.js";

const QUALITIES = { high: QUALITY_HIGH, medium: QUALITY_MEDIUM, low: QUALITY_LOW };
// Dejar el índice al inicio ayuda al publicar en la web, pero obliga a tener todo el video en memoria: solo vale la pena si es pequeño.
const FAST_START_MAX = 256 * 1024 ** 2;
const CONTAINERS = {
  mp4: { ext: "mp4", mime: "video/mp4", label: "MP4", video: ["avc", "hevc", "vp9", "av1"], audio: ["aac", "opus"], format: (size) => new Mp4OutputFormat({ fastStart: size < FAST_START_MAX ? "in-memory" : false }) },
  webm: { ext: "webm", mime: "video/webm", label: "WebM", video: ["vp9", "vp8", "av1"], audio: ["opus"], format: () => new WebMOutputFormat() },
};

const openInput = (file) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

/**
 * Pista de video sin su transparencia. Ningún resultado la conserva, y Mediabunny la mezcla en un worker de tipo blob, que la CSP bloquea.
 * shortcut: usa un campo interno de Mediabunny 1.x; cambiarlo si la librería permite ignorar la transparencia al leer.
 */
export async function opaqueVideoTrack(input) {
  const track = await input.getPrimaryVideoTrack();
  const info = track?._backing?.internalTrack?.info;
  if (info?.alphaMode) info.alphaMode = false;
  return track;
}

/** Traduce los errores conocidos a un mensaje claro; el detalle técnico queda en la consola. */
function friendlyError(err) {
  if (err instanceof UserError) return err;
  console.error(err);
  if (err instanceof RangeError) return new UserError(t.outOfMemory);
  return new UserError(t.conversionFailed);
}

/** Contenedores de salida que este navegador puede generar. */
export async function availableContainers() {
  const result = {};
  for (const [key, container] of Object.entries(CONTAINERS)) {
    result[key] = Boolean(await getFirstEncodableVideoCodec(container.video));
  }
  return result;
}

/** Frecuencia real del audio. En HE-AAC, el archivo declara la mitad de la que entrega el decodificador. */
async function decodedSampleRate(track) {
  if ((await track.getCodec()) !== "aac") return track.sampleRate;
  try {
    for await (const sample of new AudioSampleSink(track).samples()) {
      sample.close();
      return sample.sampleRate;
    }
  } catch (err) {
    console.warn(err);
  }
  return track.sampleRate;
}

/** Datos del archivo sin convertirlo: duración, tamaño de imagen y pistas. */
export async function probeMedia(file, tool) {
  const input = openInput(file);
  try {
    let videoTrack;
    let audioTrack;
    try {
      videoTrack = await input.getPrimaryVideoTrack();
      audioTrack = await input.getPrimaryAudioTrack();
    } catch (err) {
      console.error(err);
      throw new UserError(t.videoUnreadable);
    }
    if (tool === "video" && !videoTrack) throw new UserError(t.noVideoTrack);
    if (tool === "audio" && !audioTrack) throw new UserError(t.noAudioTrack);
    if (tool === "audio" && !(await audioTrack.canDecode())) throw new UserError(t.unreadable);
    return {
      duration: await input.computeDuration(),
      width: videoTrack?.displayWidth,
      height: videoTrack?.displayHeight,
      sampleRate: tool === "audio" ? await decodedSampleRate(audioTrack) : audioTrack?.sampleRate,
      channels: audioTrack?.numberOfChannels,
    };
  } finally {
    input.dispose();
  }
}

/** Frecuencia real del audio, leída del contenedor: decodeAudioData no la informa. */
export async function sourceSampleRate(file) {
  const input = openInput(file);
  try {
    return (await input.getPrimaryAudioTrack())?.sampleRate;
  } finally {
    input.dispose();
  }
}

/** Pulso aproximado, medido en el centro del audio: el inicio y el final suelen no tener ritmo. */
export async function readBpm(blob, signal) {
  const input = openInput(blob);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return null;
    const from = Math.max(0, ((await input.computeDuration()) - BPM_SECONDS) / 2);
    let meter;
    let lastPause = performance.now();
    for await (const sample of new AudioSampleSink(track).samples(from, from + BPM_SECONDS)) {
      if (signal.aborted) return void sample.close();
      meter ??= onsetMeter(sample.sampleRate); // En HE-AAC, la pista declara la mitad de lo que entrega
      const mono = new Float32Array(sample.numberOfFrames);
      const plane = new Float32Array(sample.numberOfFrames);
      for (let planeIndex = 0; planeIndex < sample.numberOfChannels; planeIndex++) {
        sample.copyTo(plane, { planeIndex, format: "f32-planar" });
        for (let i = 0; i < mono.length; i++) mono[i] += plane[i] / sample.numberOfChannels;
      }
      sample.close();
      meter.add(mono);
      if (performance.now() - lastPause > REDRAW_MS) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastPause = performance.now();
      }
    }
    return meter ? estimateBpm(meter) : null;
  } finally {
    input.dispose();
  }
}

const FULL_READ_SECONDS = 10 * 60;
const REDRAW_MS = 100;

/** Llena `peaks` con la forma de onda, o solo con sus primeros `span` segundos. `onUpdate` avisa cada tanto, para dibujarla mientras se lee. */
export async function readPeaks(blob, peaks, onUpdate, signal, span) {
  const input = openInput(blob);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return;
    const duration = span ?? (await input.computeDuration());
    const sink = new AudioSampleSink(track);
    // shortcut: en audios largos se lee un instante de cada tramo, así que un golpe breve puede no verse; leer completo si hace falta precisión.
    const samples = duration > FULL_READ_SECONDS ? sink.samplesAtTimestamps(Array.from(peaks, (_, i) => ((i + 0.5) / peaks.length) * duration)) : sink.samples(0, span);
    let lastUpdate = performance.now();
    for await (const sample of samples) {
      if (signal.aborted) return void sample?.close();
      if (!sample) continue;
      const data = new Float32Array(sample.numberOfFrames);
      for (let plane = 0; plane < sample.numberOfChannels; plane++) {
        sample.copyTo(data, { planeIndex: plane, format: "f32-planar" });
        addPeaks(peaks, data, sample.timestamp, sample.sampleRate, duration);
      }
      sample.close();
      if (performance.now() - lastUpdate > REDRAW_MS) {
        onUpdate();
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastUpdate = performance.now();
      }
    }
  } finally {
    input.dispose();
  }
}

/** Llena `frames` con fotogramas repartidos por todo el video, de `height` píxeles de alto. */
export async function readFrames(blob, frames, height, onUpdate, signal) {
  const input = openInput(blob);
  try {
    const track = await opaqueVideoTrack(input);
    if (!(await track.canDecode())) return;
    const duration = await input.computeDuration();
    const times = frames.map((_, i) => ((i + 0.5) / frames.length) * duration);
    let index = 0;
    for await (const frame of new CanvasSink(track, { height }).canvasesAtTimestamps(times)) {
      if (signal.aborted) return;
      frames[index++] = frame?.canvas ?? null;
      onUpdate();
    }
  } finally {
    input.dispose();
  }
}

/**
 * Ejecuta una conversión con progreso y cancelación, y devuelve el archivo generado.
 * `soundtrack` ({ input, trim }) pone el audio de otro archivo en lugar del propio; `audio` se aplica a ese.
 */
async function runConversion({ format, soundtrack, ...options }, mime, { onProgress, signal, start = 0 }, stage) {
  const parts = [];
  const target = new StreamTarget(new WritableStream({ write: ({ data, position }) => writeAt(parts, data, position) }), { chunked: true, chunkSize: PART_SIZE });
  const output = new Output({ format, target });
  const base = { tracks: "primary", showWarnings: false, output };
  // De las etiquetas sin nombre propio (raw) solo pasan estas: ahí va también el lugar donde se grabó.
  // Se borran del mismo objeto: con uno nuevo, Mediabunny las escribiría aunque el formato sea otro.
  const tags = options.tags ?? ((known) => {
    for (const key of Object.keys(known.raw ?? {})) if (!/^(©wrt|cprt|composer|copyright)$/i.test(key)) delete known.raw[key];
    return known;
  });
  const conversion = await Conversion.init({ ...base, ...options, ...(!soundtrack && { tags }), ...(soundtrack && { audio: { discard: true }, composable: true }) });
  const conversions = [conversion];
  if (soundtrack) conversions.push(await Conversion.init({ ...base, ...soundtrack, video: { discard: true }, audio: options.audio, composable: true }));
  const discarded = conversions.flatMap(({ discardedTracks }) => discardedTracks);
  // Mediabunny da por válida una conversión sin imagen si conserva el audio: sin este control se entregaría un "video" vacío.
  const lostVideo = discarded.some(({ track, reason }) => track.isVideoTrack() && reason !== "discarded_by_user");
  if (!conversion.isValid || lostVideo) {
    console.warn(discarded);
    throw new UserError(t.cannotConvertVideo);
  }
  conversion.onProgress = (progress) => onProgress(Math.round(start + progress * (99 - start)), stage);
  const cancel = () => conversions.forEach((each) => each.state === "canceled" || each.cancel());
  signal?.throwIfAborted(); // Cancelar durante la preparación: el evento ya pasó y no llegaría a la conversión.
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    // Cuando dos conversiones comparten el archivo, empezarlo y cerrarlo no le toca a ninguna de ellas.
    if (soundtrack) {
      const { raw: _raw, creationTime: _creationTime, ...tags } = await options.input.getMetadataTags();
      output.setMetadataTags(tags);
      await output.start();
    }
    // Avanzan a la par: si la imagen se adelantara, esperaría en memoria a que llegue su audio.
    for (let until = 1; soundtrack && conversions.some(({ state }) => state !== "done"); until++) {
      await Promise.all(conversions.map((each) => each.execute({ until })));
    }
    await (soundtrack ? output.finalize() : conversion.execute());
  } catch (err) {
    cancel();
    if (soundtrack) await output.cancel();
    throw err;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
  return { blob: new Blob(parts, { type: mime }), discarded };
}

/**
 * Bits por segundo de la imagen dentro del recorte: la media del video entero engaña si una parte tiene más movimiento, y obliga a leerlo todo.
 * No baja de un mínimo: el navegador comprime peor que muchos programas y agrega fotogramas completos.
 */
export async function trimBitrate(track, { start, end }, signal, perPixel = MIN_BITS_PER_PIXEL) {
  const sink = new EncodedPacketSink(track);
  const options = { metadataOnly: true };
  const key = (await sink.getKeyPacket(start, options)) ?? undefined;
  // El fragmento necesita su propio fotograma completo: en una pantalla quieta, casi todo el peso es ese.
  let bytes = key?.timestamp < start ? key.byteLength : 0;
  let frames = 0;
  let from = Infinity;
  let until = 0;
  for await (const { timestamp, duration, byteLength } of sink.packets(key, undefined, options)) {
    signal?.throwIfAborted();
    if (timestamp > end + 1) break; // No vienen en orden: uno posterior al corte puede llegar antes que los últimos del fragmento.
    if (timestamp < start || timestamp >= end) continue;
    bytes += byteLength;
    frames++;
    from = Math.min(from, timestamp);
    until = Math.max(until, timestamp + duration);
  }
  const least = perPixel * frames * track.codedWidth * track.codedHeight;
  return until > from ? Math.max(bytes * 8, least) / (until - from) : 0;
}

const even = (value) => Math.max(2, Math.round(value / 2) * 2);
const MAX_RETRIES = 2; // Cada intento por no pasar del tamaño máximo tarda lo mismo que convertir.

/** Cómo dejar el video en `settings.max` MB: { bitrate, audio, resound, side, bytes }. Falla si no cabe ni con la menor resolución. */
export async function planVideo(file, settings, signal) {
  const input = openInput(file);
  const soundInput = settings.soundtrack && !settings.mute ? openInput(settings.soundtrack.file) : null;
  try {
    const { video, audio } = CONTAINERS[settings.container] ?? CONTAINERS.mp4;
    const track = await opaqueVideoTrack(input);
    const bestVideo = await getFirstEncodableVideoCodec(video);
    if (!bestVideo || !(await track.canDecode())) throw new UserError(t.cannotConvertVideo);
    const sound = settings.mute ? null : await (soundInput ?? input).getPrimaryAudioTrack();
    const bestAudio = await getFirstEncodableAudioCodec(audio);
    const recodesSound = sound && bestAudio && (await sound.canDecode());
    const kept = recodesSound || audio.includes(await sound?.getCodec()); // Si no se puede leer ni copiar, el resultado va sin sonido.
    const rate = kept ? (await sound.computePacketStats(300)).averageBitrate : 0;
    const seconds = settings.trim ? settings.trim.end - settings.trim.start : await input.computeDuration();
    // Leer un archivo entero para medirlo tardaría: sin recorte, basta con su peso. H.264 necesita más que HEVC, VP9 o AV1.
    const source = (settings.trim && (await trimBitrate(track, settings.trim, signal, 0))) || (file.size * 8) / seconds;
    const plan = fitVideo({
      max: settings.max,
      seconds,
      width: track.displayWidth,
      height: track.displayHeight,
      fps: (await track.computePacketStats(120)).averagePacketRate || 30,
      source: source * (bestVideo === "avc" && (await track.getCodec()) !== "avc" ? 1.5 : 1),
      sound: rate,
      copiesSound: !recodesSound || ((await sound.getCodec()) === audio[0] && !settings.normalize && !settings.fadeIn && !settings.fadeOut),
      sounds: !recodesSound ? [] : bestAudio === "aac" ? [128_000, 96_000] : [128_000, 96_000, 64_000], // Los navegadores no codifican AAC por debajo de 96
      limit: settings.height || undefined,
    });
    if (!plan.side) throw new UserError(t.maxTooSmall(settings.max, plan.longest >= 1 && formatDuration(plan.longest)));
    return plan;
  } finally {
    input.dispose();
    soundInput?.dispose();
  }
}

export async function convertVideo(file, settings, { onProgress = () => {}, onWarning = () => {}, signal } = {}) {
  const input = openInput(file);
  const soundInput = settings.soundtrack && !settings.mute ? openInput(settings.soundtrack.file) : null;
  try {
    const container = CONTAINERS[settings.container] ?? CONTAINERS.mp4;
    const plan = settings.plan ?? (exceeds(file, settings.max) ? await planVideo(file, settings, signal) : null);
    const track = await opaqueVideoTrack(input);
    // Mediabunny gira antes de redimensionar: el tamaño final se calcula sobre la imagen ya girada.
    const rotate = settings.rotate || 0;
    const turned = rotate % 180 !== 0;
    const sourceWidth = turned ? track.displayHeight : track.displayWidth;
    const sourceHeight = turned ? track.displayWidth : track.displayHeight;
    const shortSide = Math.min(sourceWidth, sourceHeight); // "1080p" de un video vertical es 1080 de ancho
    const side = plan?.side ?? settings.height;
    const scale = side && side < shortSide ? side / shortSide : 1;

    // "Igual" con un códec que el contenedor admite: se copia sin recodificar, y sin pérdida.
    // Salvo de WebM o MKV a MP4: VP9, AV1 y Opus caben en un MP4, pero muchos equipos no los abren ahí. Si el navegador no puede recodificarlos, se copian igual.
    const strict = container.ext === "mp4" && (await input.getFormat()) instanceof MatroskaInputFormat;
    const bestVideo = await getFirstEncodableVideoCodec(container.video);
    const videoCodec = await track.getCodec();
    const recodes = async () => (await track.canDecode()) && canEncodeVideo(bestVideo, { width: even(sourceWidth), height: even(sourceHeight) });
    const keeps = !strict || !bestVideo || ["avc", "hevc", bestVideo].includes(videoCodec) || !(await recodes());
    const copies = !plan && scale === 1 && !QUALITIES[settings.quality] && container.video.includes(videoCodec) && keeps;
    // Copiar empieza en un fotograma completo, anterior al corte: lo que el usuario quitó quedaría dentro del archivo.
    const cutsStart = copies && settings.trim?.start > (await track.getFirstTimestamp());
    const copy = copies && !(cutsStart && bestVideo && (await recodes()));
    if (!copy && !bestVideo) throw new UserError(t.cannotConvertVideo);
    const audioTracks = settings.mute || soundInput ? [] : await input.getAudioTracks();
    const sound = settings.mute ? null : await (soundInput ?? input).getPrimaryAudioTrack();
    const soundCodec = await sound?.getCodec();
    const bestAudio = await getFirstEncodableAudioCodec(container.audio);
    // El preferido del formato se copia siempre, aunque la imagen se recodifique: no todos los navegadores saben codificar AAC.
    const copyAudio = !plan?.resound && container.audio.includes(soundCodec) && (!bestAudio || soundCodec === container.audio[0] || (copy && !strict) || !(await sound.canDecode()));
    if (soundInput && !sound) throw new UserError(t.noAudioTrack);
    let total = settings.trim ? settings.trim.end - settings.trim.start : await input.computeDuration();
    let soundTrim = settings.trim;
    if (soundInput) {
      // El audio nuevo empieza con la imagen, ya recortada, y no la alarga. Un .ts no suele empezar en cero.
      if (!settings.trim) total = (await track.computeDuration()) - Math.max(0, await track.getFirstTimestamp());
      const from = Math.max(0, await soundInput.getFirstTimestamp());
      soundTrim = { start: from, end: Math.min(await sound.computeDuration(), from + total) };
    }
    const video = copy ? {} : { codec: bestVideo, forceTranscode: true };
    const trim = settings.trim ? { trim: settings.trim } : {};
    const soundQuality = plan?.resound ? { quality: new Quality({ bitrate: plan.resound }) } : {};
    let audio = {};
    let start = 0;
    let soundUnchanged = false;
    if (settings.mute) audio = { discard: true };
    else if (!copyAudio && bestAudio) audio = { codec: bestAudio, ...soundQuality, ...(plan?.resound && { forceTranscode: true }) };
    if (sound && (settings.normalize || settings.fadeIn > 0 || settings.fadeOut > 0)) {
      if (bestAudio && (await sound.canDecode())) {
        // Los fundidos terminan donde acaba el sonido, que puede durar menos que la imagen.
        const from = soundTrim?.start ?? Math.max(0, await input.getFirstTimestamp([track, sound]));
        const span = { start: from, end: Math.max(from, Math.min(soundTrim?.end ?? Infinity, await sound.computeDuration())) };
        const duration = span.end - span.start;
        const gain = settings.normalize ? await findPeak(sound, { onProgress, signal, trim: span }) : 1;
        if (settings.normalize) start = 30;
        if (gain !== 1 || settings.fadeIn > 0 || settings.fadeOut > 0) {
          const fade = { fadeIn: settings.fadeIn, fadeOut: settings.fadeOut, duration };
          audio = { codec: bestAudio, ...soundQuality, forceTranscode: true, process: (sample) => applyGain(sample, gain, fade) };
        }
      } else soundUnchanged = true;
    }
    // Al recodificar se giran los píxeles: los programas que ignoran la indicación de giro también lo ven derecho.
    if (rotate) Object.assign(video, { rotate, allowTransformationMetadata: copy });

    // Nunca agranda, y deja ambos lados en números pares, que es lo que exigen los codificadores.
    const width = copy ? sourceWidth : even(sourceWidth * scale);
    const height = copy ? sourceHeight : even(sourceHeight * scale);
    if (width !== sourceWidth || height !== sourceHeight) Object.assign(video, { width, height, fit: "fill" });
    if (plan) video.quality = new Quality({ bitrate: plan.bitrate });
    else if (QUALITIES[settings.quality]) video.quality = QUALITIES[settings.quality];
    else if (cutsStart && !copy) {
      // Se recodifica solo para quitar el inicio: con la tasa que elige Mediabunny, el fragmento podía pesar más que el video entero.
      const bitrate = await trimBitrate(track, settings.trim, signal);
      // Con la misma tasa se ve casi igual que con la más alta (SSIM medido). H.264 necesita más que HEVC, VP9 o AV1.
      const quality = bitrate > 0 && new Quality({ bitrate: Math.ceil(bitrate * (bestVideo === "avc" && videoCodec !== "avc" ? 1.5 : 1)) });
      if (quality && (await canEncodeVideo(bestVideo, { width, height, quality }))) video.quality = quality;
    }

    const format = container.format(file.size);
    const soundtrack = soundInput && { input: soundInput, trim: soundTrim };
    const { blob, discarded } = await runConversion({ input, format, video, audio, soundtrack, ...trim }, container.mime, { onProgress, signal, start }, plan?.retries ? t.adjustingSize : t.converting);
    if (settings.max && blob.size > settings.max * MB) {
      if ((plan?.retries ?? 0) < MAX_RETRIES && bestVideo) {
        const next = plan ? tighten(plan, { max: settings.max, seconds: total, bytes: blob.size }) : { ...(await planVideo(file, settings, signal)), retries: 1 };
        return await convertVideo(file, { ...settings, plan: next }, { onProgress, onWarning, signal });
      }
      onWarning(t.overMax(settings.max, formatBytes(blob.size)));
    }
    if (discarded.some(({ track: lost, reason }) => lost.isAudioTrack() && reason !== "discarded_by_user")) onWarning(t.audioDropped);
    else {
      if (soundUnchanged) onWarning(t.soundUnchanged);
      if (soundInput && total - (soundTrim.end - soundTrim.start) > 0.5) onWarning(t.soundtrackShort);
    }
    if (audioTracks.length > 1) onWarning(t.extraTracksDropped);
    if (copy && cutsStart) onWarning(t.cutKept);
    // Pasar un MOV a MP4 suele ser para que abra en otro equipo, y copiado sigue en el códec del iPhone.
    if (copy && videoCodec === "hevc" && container.ext === "mp4" && bestVideo === "avc" && !((await input.getFormat()) instanceof Mp4InputFormat) && (await track.canDecode())) onWarning(t.stillHevc);
    return { blob, ext: container.ext, format: container.label, width, height };
  } catch (err) {
    if (signal?.aborted) throw err;
    throw friendlyError(err);
  } finally {
    input.dispose();
    soundInput?.dispose();
  }
}

const SAMPLE_SECONDS = 2; // Lo mismo que separa dos fotogramas completos: cada trozo trae uno, como el resultado
/** Peso aproximado del resultado. Depende de lo que se ve, así que se mide: convierte tres trozos y calcula el total. */
export async function estimateVideoBytes(file, settings, duration, signal) {
  const { start, end } = settings.trim ?? { start: 0, end: duration };
  const span = Math.min(SAMPLE_SECONDS, (end - start) / 3);
  let bytes = 0;
  for (const place of [0.1, 0.5, 0.9]) {
    const from = start + place * (end - start - span);
    const sample = { ...settings, max: 0, soundtrack: null, normalize: false, fadeIn: 0, fadeOut: 0, trim: { start: from, end: from + span } };
    bytes += (await convertVideo(file, sample, { signal })).blob.size;
  }
  return (bytes / (3 * span)) * (end - start);
}

/**
 * Cuánto subir el volumen para normalizar un fragmento, sin cargar el archivo en memoria.
 * En mono se mide la mezcla de los dos lados, que es lo que se va a guardar.
 * shortcut: de un 5.1 se mide cada canal y no la mezcla, que puede quedar más alta; mezclar aquí si alguien lo nota.
 */
async function findPeak(track, { onProgress, signal, trim, channels }) {
  let peak = 0;
  for await (const sample of new AudioSampleSink(track).samples(trim.start, trim.end)) {
    const planes = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
      const data = new Float32Array(sample.numberOfFrames);
      sample.copyTo(data, { planeIndex, format: "f32-planar" });
      return data;
    });
    if (channels === 1 && planes.length === 2) {
      const [left, right] = planes;
      for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i] + right[i]) / 2);
    } else for (const data of planes) for (const value of data) peak = Math.max(peak, Math.abs(value));
    onProgress(Math.max(0, Math.round(((sample.timestamp - trim.start) / (trim.end - trim.start)) * 30)), t.normalizing);
    sample.close();
    signal?.throwIfAborted();
  }
  return peak > 0 && peak < 1 ? 1 / peak : 1;
}

/** Volumen y fundidos. Dentro de `process`, Mediabunny ya cuenta el tiempo desde el inicio del recorte. */
function applyGain(sample, gain, fade) {
  const frames = sample.numberOfFrames;
  const data = new Float32Array(frames * sample.numberOfChannels);
  const planes = [];
  for (let plane = 0; plane < sample.numberOfChannels; plane++) {
    const channel = new Float32Array(data.buffer, plane * frames * 4, frames);
    sample.copyTo(channel, { planeIndex: plane, format: "f32-planar" });
    if (gain !== 1) for (let i = 0; i < frames; i++) channel[i] *= gain;
    planes.push(channel);
  }
  applyFade(planes, sample.timestamp, sample.sampleRate, fade);
  return new AudioSample({
    data,
    format: "f32-planar",
    numberOfChannels: sample.numberOfChannels,
    sampleRate: sample.sampleRate,
    timestamp: sample.timestamp,
  });
}

/** MP3 por partes con lamejs: el audio nunca se carga completo en memoria. */
async function encodeTrackToMp3(track, { channels, bitrate, gain, fade, duration, start, onProgress, signal, trim }) {
  let encoder = null; // Con la frecuencia que entrega el decodificador, que no siempre es la que declara el archivo
  const { start: from, end: to } = trim;
  let lastPause = performance.now();
  for await (const sample of new AudioSampleSink(track).samples(from, to)) {
    // Los fragmentos del archivo no coinciden con el recorte: se descarta lo que cae fuera, muestra a muestra.
    const first = Math.max(0, Math.round((from - sample.timestamp) * sample.sampleRate));
    const last = Math.min(sample.numberOfFrames, Math.round((to - sample.timestamp) * sample.sampleRate));
    if (last <= first) {
      sample.close();
      continue;
    }
    const planes = [];
    for (let plane = 0; plane < Math.min(sample.numberOfChannels, 2); plane++) {
      const data = new Float32Array(sample.numberOfFrames);
      sample.copyTo(data, { planeIndex: plane, format: "f32-planar" });
      planes.push(data.subarray(first, last));
    }
    applyFade(planes, sample.timestamp + first / sample.sampleRate - from, sample.sampleRate, fade);
    let left = planes[0];
    let right = planes[1] ?? left;
    if (channels === 1 && planes[1]) {
      left = left.map((value, i) => (value + right[i]) / 2);
      right = left;
    }
    encoder ??= mp3StreamEncoder(channels, sample.sampleRate, bitrate);
    encoder.push(left, right, gain);
    onProgress(Math.min(99, Math.round(start + ((sample.timestamp - from) / duration) * (99 - start))), t.encoding("MP3"));
    sample.close();
    signal?.throwIfAborted();
    // Cede el control cada 50 ms para mantener la interfaz fluida. Hacerlo en cada fragmento sumaba minutos de espera en audios largos.
    if (performance.now() - lastPause > 50) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastPause = performance.now();
    }
  }
  return (encoder ?? mp3StreamEncoder(channels, track.sampleRate, bitrate)).finish();
}

/**
 * lamejs entrega el MP3 sin etiquetas. Mediabunny escribe un MP3 mínimo con las del original, y de ahí solo se toma
 * la cabecera ID3 para anteponerla: reescribir el archivo entero congelaba la página varios segundos en audios largos.
 * Si algo falla, queda el MP3 tal cual.
 */
async function tagMp3(blob, tags) {
  if (Object.keys(tags).length === 0) return blob;
  const untagged = openInput(blob);
  try {
    const packet = await new EncodedPacketSink(await untagged.getPrimaryAudioTrack()).getFirstPacket();
    const source = new EncodedAudioPacketSource("mp3");
    const output = new Output({ format: new Mp3OutputFormat({ xingHeader: false }), target: new BufferTarget() });
    output.addAudioTrack(source);
    output.setMetadataTags(tags);
    await output.start();
    await source.add(packet);
    await output.finalize();
    const bytes = new Uint8Array(output.target.buffer);
    return new Blob([bytes.subarray(0, id3HeaderSize(bytes)), blob], { type: blob.type });
  } catch (err) {
    console.warn("El MP3 queda sin etiquetas:", err);
    return blob;
  } finally {
    untagged.dispose();
  }
}

/** Convierte el audio de un archivo de audio o de video, leyéndolo por partes. */
export async function extractAudio(file, settings, { onProgress = () => {}, signal } = {}) {
  const input = openInput(file);
  let pcmInput = null;
  try {
    const formatInfo = FORMAT_MAP[settings.format] ?? FORMAT_MAP.mp3_256;
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new UserError(t.noAudioTrack);
    if (changesTempo(settings)) {
      // `raw` son etiquetas en el formato de origen: no valen en el de salida.
      const { raw: _raw, ...tags } = await input.getMetadataTags();
      if (tags.beatsPerMinute) tags.beatsPerMinute = Math.max(1, Math.round(tags.beatsPerMinute * settings.speed));
      return await joinAudio([{ file, trim: settings.trim, sampleRate: await decodedSampleRate(track) }], { ...settings, tags }, { onProgress, signal });
    }
    const { trim } = settings;
    // Un .ts o un .mkv no siempre empieza en cero: los fundidos se cuentan desde donde empieza el audio.
    const span = trim ?? { start: Math.max(0, await track.getFirstTimestamp()), end: await track.computeDuration() };
    const duration = span.end - span.start;
    const trimOption = trim ? { trim } : {};
    const report = { onProgress, signal };
    const fade = { fadeIn: settings.fadeIn, fadeOut: settings.fadeOut, duration };

    const sourceRate = await decodedSampleRate(track);
    const rate = targetSampleRate(settings, sourceRate, formatInfo);
    const channels = settings.channels;
    if (formatInfo.type === "wav" && duration * rate * channels * 2 > WAV_MAX_DATA) throw new UserError(t.joinTooLong);
    onProgress(2, t.extracting);
    const gain = settings.normalize ? await findPeak(track, { onProgress, signal, trim: span, channels }) : 1;
    const start = settings.normalize ? 30 : 0;
    // Opus siempre trabaja a 48 kHz.
    const result = { ext: formatInfo.ext, format: formatLabel(formatInfo), sampleRate: formatInfo.type === "ogg" ? 48000 : rate, channels };

    if (formatInfo.type === "mp3") {
      // Con otra frecuencia o con más de dos canales (5.1), primero pasa a WAV: lamejs solo recibe el audio
      // ya en su frecuencia final, y tomar dos canales de un 5.1 dejaría fuera la voz, que va en el central.
      let source = track;
      if (rate !== sourceRate || track.numberOfChannels > 2) {
        const { blob } = await runConversion(
          { input, format: new WavOutputFormat({ large: true }), video: { discard: true }, audio: { sampleRate: rate, numberOfChannels: channels }, ...trimOption },
          "audio/wav",
          { onProgress: (progress, stage) => onProgress(Math.round(progress / 2), stage), signal, start },
          t.resampling,
        );
        pcmInput = openInput(blob);
        source = await pcmInput.getPrimaryAudioTrack();
      }
      const mp3 = await encodeTrackToMp3(source, {
        channels, bitrate: formatInfo.bitrate, gain, fade, duration, onProgress, signal,
        start: Math.max(start, source === track ? 0 : 50),
        // Sin recorte se lee hasta el final: la duración puede no contar el último paquete. El WAV intermedio ya sale recortado.
        trim: source === track ? (trim ?? { start: span.start, end: Infinity }) : { start: 0, end: Infinity },
      });
      // `raw` son etiquetas en el formato de origen (por ejemplo, de FLAC): no valen para ID3.
      const { raw: _raw, ...tags } = settings.tags ?? (await input.getMetadataTags());
      return { ...result, blob: await tagMp3(mp3, tags) };
    }

    const audio = { numberOfChannels: channels };
    if (gain !== 1 || fade.fadeIn > 0 || fade.fadeOut > 0) {
      audio.forceTranscode = true;
      audio.process = (sample) => applyGain(sample, gain, fade);
    }
    let format;
    let mime;
    if (formatInfo.type === "wav") {
      format = new WavOutputFormat();
      mime = "audio/wav";
      audio.sampleRate = rate;
    } else if (formatInfo.type === "ogg") {
      format = new OggOutputFormat();
      mime = "audio/ogg";
      audio.codec = "opus";
    } else {
      format = new Mp4OutputFormat({ fastStart: "in-memory" });
      mime = "audio/mp4";
      audio.codec = "aac";
    }
    const { blob } = await runConversion({ input, format, video: { discard: true }, audio, tags: settings.tags, ...trimOption }, mime, { ...report, start }, t.extracting);
    return { ...result, blob };
  } catch (err) {
    if (signal?.aborted) throw err;
    throw friendlyError(err);
  } finally {
    input.dispose();
    pcmInput?.dispose();
  }
}

/** Velocidad o tono distintos de los originales. */
export const changesTempo = ({ speed = 1, semitones = 0 }) => speed !== 1 || semitones !== 0;

const WAV_MAX_DATA = 0xffffffff - 36; // Un WAV normal guarda su tamaño en 32 bits: unas 6 horas en estéreo a 48 kHz

/**
 * Une varios audios en uno, en el orden dado. Cada parte, con su recorte, pasa a WAV de 16 bits con la misma frecuencia
 * y canales; se juntan sin copiar los datos, y el WAV unido se convierte como cualquier archivo (formato, normalizar, fundidos).
 * `onItem(i)` avisa qué parte se procesa; `onItem(parts.length)`, que empieza la conversión final.
 */
export async function joinAudio(parts, settings, { onItem = () => {}, onProgress = () => {}, signal } = {}) {
  const formatInfo = FORMAT_MAP[settings.format] ?? FORMAT_MAP.mp3_256;
  const rate = targetSampleRate(settings, Math.max(...parts.map((part) => part.sampleRate || 48000)), formatInfo);
  const channels = settings.channels;
  const alone = parts.length === 1; // Un solo archivo que cambia de velocidad o tono: el progreso no debe reiniciarse
  const span = (from, to) => (value, stage) => onProgress(Math.round(from + ((to - from) * value) / 100), stage);
  const pieces = [];
  for (const [index, part] of parts.entries()) {
    onItem(index);
    const input = openInput(part.file);
    try {
      const toWav = (source, trim) =>
        runConversion(
          { input: source, format: new WavOutputFormat({ large: true }), video: { discard: true }, audio: { codec: "pcm-s16", sampleRate: rate, numberOfChannels: channels }, tags: {}, ...trim },
          "audio/wav",
          { onProgress: alone ? span(0, 30) : onProgress, signal },
          t.extracting,
        );
      let { blob } = await toWav(input, part.trim && { trim: part.trim });
      let piece = await wavData(blob);
      if (piece.sampleRate !== rate) {
        // Un HE-AAC que declara justo la frecuencia pedida sale al doble, sin remuestrear: el WAV ya declara la verdadera.
        const wav = openInput(blob);
        ({ blob } = await toWav(wav).finally(() => wav.dispose()));
        piece = await wavData(blob);
      }
      if (piece.bits !== 16 || piece.channels !== channels || piece.sampleRate !== rate) throw new Error(`WAV inesperado: ${JSON.stringify(piece)}`);
      pieces.push(blob.slice(piece.offset, piece.offset + piece.length));
    } catch (err) {
      if (signal?.aborted) throw err;
      throw friendlyError(err);
    } finally {
      input.dispose();
    }
  }
  onItem(parts.length);
  let pcm = new Blob(pieces);
  const change = changesTempo(settings);
  if (pcm.size / (change ? settings.speed : 1) > WAV_MAX_DATA) throw new UserError(t.joinTooLong);
  if (change) {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("./stretch-worker.js", import.meta.url), { type: "module" });
    const { speed, semitones } = settings;
    const show = span(alone ? 30 : 0, 65);
    pcm = await runWorker(worker, { pcm, channels, sampleRate: rate, speed, semitones }, { onProgress: (value) => show(value, t.stretching), signal });
  }
  const joined = new Blob([wavHeader(pcm.size, channels, rate), pcm], { type: "audio/wav" });
  const last = { onProgress: change ? span(65, 100) : onProgress, signal };
  return extractAudio(joined, { ...settings, speed: 1, semitones: 0, trim: null, keepSampleRate: true }, last);
}
