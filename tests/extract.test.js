import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CustomAudioDecoder,
  EncodedAudioPacketSource,
  EncodedPacket,
  MkvOutputFormat,
  Mp4OutputFormat,
  Output,
  registerDecoder,
} from "mediabunny";
import { wavData } from "../src/scripts/audio.js";
import { extractAudio, joinAudio, probeMedia } from "../src/scripts/video.js";

const RATE = 48000;
const WAV = { format: "wav", channels: 2, keepSampleRate: true, normalize: false, fadeIn: 0, fadeOut: 0 };

/** MKV con audio sin comprimir, que empieza en `from` segundos. `value(canal, segundo)` da cada muestra. */
async function mkv(seconds, value, from = 0) {
  const source = new AudioSampleSource({ codec: "pcm-s16" });
  const output = new Output({ format: new MkvOutputFormat(), target: new BufferTarget() });
  output.addAudioTrack(source);
  await output.start();
  for (let block = 0; block < seconds * 10; block++) {
    const at = block / 10;
    const frames = RATE / 10;
    const data = Float32Array.from({ length: frames * 2 }, (_, i) => value(i < frames ? 0 : 1, at + (i % frames) / RATE));
    const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: RATE, timestamp: from + at });
    await source.add(sample);
    sample.close();
  }
  await output.finalize();
  return new File([output.target.buffer], "audio.mkv");
}

/** Volumen máximo de un WAV entre dos instantes. */
async function wav(blob) {
  const info = await wavData(blob);
  const samples = new Int16Array(await blob.slice(info.offset, info.offset + info.length).arrayBuffer());
  const at = (time) => Math.round(time * info.sampleRate) * info.channels;
  const peak = (start, end) => samples.subarray(at(start), at(end)).reduce((max, value) => Math.max(max, Math.abs(value) / 32767), 0);
  return { ...info, seconds: samples.length / info.channels / info.sampleRate, peak };
}

test("los fundidos caen en el inicio y el final aunque el archivo no empiece en cero", async () => {
  const file = await mkv(4, () => 0.5, 1.4);
  const { blob } = await extractAudio(file, { ...WAV, fadeIn: 1, fadeOut: 1 });
  const result = await wav(blob);
  assert.ok(Math.abs(result.seconds - 4) < 0.01, `${result.seconds} s`);
  assert.ok(result.peak(0, 0.05) < 0.03 && result.peak(3.95, 4) < 0.03, "empieza y termina en silencio");
  assert.ok(Math.abs(result.peak(2.9, 3) - 0.5) < 0.01, "el fundido de salida no empieza antes");
});

test("normalizar a mono mide la mezcla y llega al volumen máximo", async () => {
  const file = await mkv(1, (channel, time) => (channel ? 0 : 0.5 * Math.sin(2 * Math.PI * 440 * time)));
  const { blob } = await extractAudio(file, { ...WAV, channels: 1, normalize: true });
  const result = await wav(blob);
  assert.equal(result.channels, 1);
  assert.ok(result.peak(0, 1) > 0.98, `pico ${result.peak(0, 1)}`);
});

test("unir respeta el orden y el recorte de cada parte", async () => {
  const quiet = await mkv(2, () => 0.2);
  const loud = await mkv(1, () => 0.8);
  const parts = [{ file: loud, sampleRate: RATE }, { file: quiet, sampleRate: RATE, trim: { start: 0.5, end: 1 } }];
  const result = await wav((await joinAudio(parts, WAV)).blob);
  assert.ok(Math.abs(result.seconds - 1.5) < 0.01, `${result.seconds} s`);
  assert.ok(Math.abs(result.peak(0.1, 0.9) - 0.8) < 0.01 && Math.abs(result.peak(1.1, 1.4) - 0.2) < 0.01);
});

test("un WAV que no cabe en 4 GB se rechaza antes de empezar", async () => {
  const file = await mkv(1, () => 0.1);
  await assert.rejects(extractAudio(file, { ...WAV, trim: { start: 0, end: 7 * 3600 } }), /demasiado largo/);
});

// Como HE-AAC: el decodificador entrega el doble de la frecuencia que declara el archivo.
class DoubleRateDecoder extends CustomAudioDecoder {
  static supports = (codec) => codec === "aac";
  init() {}
  flush() {}
  close() {}
  decode({ timestamp }) {
    const data = Float32Array.from({ length: 2048 * 2 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * (i % 2048)) / RATE));
    this.onSample(new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: this.config.sampleRate * 2, timestamp }));
  }
}
registerDecoder(DoubleRateDecoder);

test("un HE-AAC conserva su duración, solo o unido, también a la frecuencia que declara", async () => {
  const source = new EncodedAudioPacketSource("aac");
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  output.addAudioTrack(source);
  await output.start();
  const declared = 22050;
  const step = 1024 / declared;
  const decoderConfig = { codec: "mp4a.40.2", sampleRate: declared, numberOfChannels: 2, description: Uint8Array.of(0x13, 0x90) };
  for (let i = 0; i < 48; i++) await source.add(new EncodedPacket(new Uint8Array(8), "key", i * step, step), { decoderConfig });
  await output.finalize();
  const file = new File([output.target.buffer], "he.m4a");

  const { sampleRate } = await probeMedia(file, "audio");
  assert.equal(sampleRate, declared * 2);
  const alone = await wav((await extractAudio(file, WAV)).blob);
  assert.deepEqual([alone.sampleRate, Math.round(alone.seconds * 10)], [declared * 2, 22]);
  for (const settings of [WAV, { ...WAV, keepSampleRate: false, sampleRate: declared }]) {
    const joined = await wav((await joinAudio([{ file, sampleRate }, { file, sampleRate }], settings)).blob);
    assert.equal(joined.sampleRate, settings.sampleRate ?? declared * 2);
    assert.ok(Math.abs(joined.seconds - 4.46) < 0.1, `${joined.seconds} s`);
  }
});
