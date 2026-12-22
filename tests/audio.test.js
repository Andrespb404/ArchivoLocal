import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FORMAT_MAP,
  applyFade,
  encodeWAV,
  fadeGain,
  estimateOutputBytes,
  id3HeaderSize,
  targetSampleRate,
  wavData,
  wavHeader,
  getFileFormatLabel,
  isVideoFile,
  validateFile,
} from "../src/scripts/audio.js";

function fakeBuffer(channels) {
  return {
    numberOfChannels: channels.length,
    sampleRate: 44100,
    length: channels[0].length,
    getChannelData: (ch) => Float32Array.from(channels[ch]),
  };
}

test("encodeWAV escribe encabezado correcto y muestras intercaladas y limitadas", async () => {
  const blob = encodeWAV(fakeBuffer([[0, 2], [-1, 0.5]]));
  const view = new DataView(await blob.arrayBuffer());
  const text = (offset, size) => String.fromCharCode(...Array.from({ length: size }, (_, i) => view.getUint8(offset + i)));

  assert.equal(blob.type, "audio/wav");
  assert.equal(view.byteLength, 44 + 2 * 2 * 2);
  assert.equal(text(0, 4), "RIFF");
  assert.equal(text(8, 4), "WAVE");
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44100);
  assert.equal(view.getUint32(40, true), 8);
  assert.equal(view.getInt16(44, true), 0);
  assert.equal(view.getInt16(46, true), -32768);
  assert.equal(view.getInt16(48, true), 32767); // 2 se limita a 1
});

test("targetSampleRate respeta los límites de cada formato", () => {
  const settings = { sampleRate: 96000, keepSampleRate: false };
  assert.equal(targetSampleRate(settings, 44100, FORMAT_MAP.wav), 96000);
  assert.equal(targetSampleRate(settings, 44100, FORMAT_MAP.mp3_320), 48000);
  assert.equal(targetSampleRate(settings, 44100, FORMAT_MAP.ogg), 44100);
  assert.equal(targetSampleRate({ sampleRate: 22050, keepSampleRate: true }, 44100, FORMAT_MAP.wav), 44100);
  assert.equal(targetSampleRate({ sampleRate: 12345, keepSampleRate: false }, 44100, FORMAT_MAP.wav), 44100);
});

test("la estimación de MP3 respeta el bitrate máximo de cada frecuencia", () => {
  const meta = { duration: 10, sampleRate: 44100, channels: 2 };
  const settings = { format: "mp3_320", channels: 2, keepSampleRate: false };
  assert.equal(estimateOutputBytes(meta, { ...settings, sampleRate: 44100 }), 400000);
  assert.equal(estimateOutputBytes(meta, { ...settings, sampleRate: 22050 }), 200000);
  assert.equal(estimateOutputBytes(meta, { ...settings, sampleRate: 8000 }), 80000);
});

test("estimateOutputBytes calcula por bitrate o por PCM", () => {
  const meta = { duration: 10, sampleRate: 44100 };
  const base = { keepSampleRate: true, sampleRate: 44100, channels: 2 };
  assert.equal(estimateOutputBytes(meta, { ...base, format: "mp3_128" }), 160000);
  assert.equal(estimateOutputBytes(meta, { ...base, format: "wav" }), 1764000);
});

test("validateFile rechaza formato y tamaño, sin exigir tipo MIME", () => {
  assert.equal(validateFile({ name: "a.mp3", type: "", size: 10 }), null);
  assert.equal(validateFile({ name: "a.flac", type: "", size: 10 }), null);
  assert.equal(validateFile({ name: "a.bin", type: "audio/flac", size: 10 }), null);
  assert.match(validateFile({ name: "a.txt", type: "text/plain", size: 10 }), /Formato/);
  assert.equal(validateFile({ name: "nota.opus", type: "", size: 10 }), null);
});

test("el audio se lee por partes si el navegador puede, y si no vuelve al límite de 150 MB", () => {
  const wav = { name: "a.wav", type: "audio/wav", size: 151 * 1024 * 1024 };
  assert.equal(validateFile(wav, "audio", true), null);
  assert.match(validateFile(wav, "audio", false), /150 MB/);
  assert.match(validateFile({ ...wav, size: 3 * 1024 ** 3 }, "audio", true), /2 GB/);
});

test("los videos se validan según la herramienta", () => {
  const mp4 = { name: "a.mp4", type: "video/mp4", size: 500 * 1024 * 1024 };
  const huge = { name: "a.mov", type: "", size: 3 * 1024 ** 3 };
  const avi = { name: "a.avi", type: "video/x-msvideo", size: 10 };
  const mp3 = { name: "a.mp3", type: "audio/mpeg", size: 10 };

  assert.equal(isVideoFile(mp4), true);
  assert.equal(isVideoFile(mp3), false);
  assert.equal(isVideoFile(avi), false);

  // En la herramienta de video.
  assert.equal(validateFile(mp4, "video"), null);
  assert.match(validateFile(huge, "video"), /2 GB/);
  assert.match(validateFile(mp3, "video"), /video/);
  assert.match(validateFile(avi, "video"), /video/);

  // En la de audio: se lee por partes si el navegador puede, y si no vuelve al límite de 150 MB.
  assert.equal(validateFile(mp4, "audio", true), null);
  assert.match(validateFile(mp4, "audio", false), /150 MB/);
  assert.match(validateFile(avi, "audio", true), /Formato/);
});

test("mide la cabecera ID3 de un MP3", () => {
  assert.equal(id3HeaderSize(Uint8Array.of(0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0x02, 0x01)), 10 + 257);
  assert.equal(id3HeaderSize(Uint8Array.of(0xff, 0xfb, 0x90, 0, 0, 0, 0, 0, 0, 0)), 0);
  assert.equal(id3HeaderSize(Uint8Array.of(0x49, 0x44, 0x33)), 0);
});

test("un video no se etiqueta como AAC", () => {
  assert.equal(getFileFormatLabel({ name: "a.mp4", type: "video/mp4" }), "MP4");
  assert.equal(getFileFormatLabel({ name: "a.m4a", type: "audio/mp4" }), "AAC");
  assert.equal(getFileFormatLabel({ name: "sin-extension", type: "" }), "Desconocido");
});

test("fadeGain: sube al inicio, baja al final y no toca el centro", () => {
  assert.equal(fadeGain(0, 10, 2, 2), 0);
  assert.equal(fadeGain(1, 10, 2, 2), 0.5);
  assert.equal(fadeGain(5, 10, 2, 2), 1);
  assert.equal(fadeGain(9, 10, 2, 2), 0.5);
  assert.equal(fadeGain(10, 10, 2, 2), 0);
  assert.equal(fadeGain(0, 10, 0, 0), 1);
  assert.equal(fadeGain(12, 10, 0, 2), 0); // Después del final no queda negativo
});

test("fadeGain: un fundido más largo que medio audio se limita a la mitad", () => {
  assert.equal(fadeGain(1, 4, 5, 5), 0.5);
  assert.equal(fadeGain(2, 4, 5, 5), 1);
  assert.equal(fadeGain(3, 4, 5, 5), 0.5);
});

test("applyFade: aplica el fundido por partes y un canal repetido una sola vez", () => {
  const rate = 10;
  const left = new Float32Array(20).fill(1); // 2 s a 10 Hz
  applyFade([left, left], 0, rate, { fadeIn: 1, fadeOut: 0, duration: 2 });
  assert.equal(left[0], 0);
  assert.equal(left[5], 0.5);
  assert.equal(left[15], 1);
  const tail = new Float32Array(10).fill(1); // Segunda mitad de un audio de 2 s
  applyFade([tail], 1, rate, { fadeIn: 0, fadeOut: 1, duration: 2 });
  assert.equal(tail[0], 1);
  assert.ok(Math.abs(tail[5] - 0.5) < 1e-6);
  assert.ok(tail[9] < 0.15);
});

test("wavData encuentra el audio de un WAV propio y salta bloques previos", async () => {
  const pcm = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const plain = new Blob([wavHeader(pcm.length, 2, 48000), pcm]);
  assert.deepEqual(await wavData(plain), { channels: 2, sampleRate: 48000, bits: 16, offset: 44, length: 8 });

  // RIFF + fmt + LIST de 5 bytes (con relleno a par) + data
  const header = new Uint8Array(wavHeader(pcm.length, 1, 44100));
  const list = new Uint8Array([..."LIST"].map((c) => c.charCodeAt(0)).concat([5, 0, 0, 0, 1, 2, 3, 4, 5, 0]));
  const withList = new Blob([header.subarray(0, 36), list, header.subarray(36), pcm]);
  const found = await wavData(withList);
  assert.deepEqual(found, { channels: 1, sampleRate: 44100, bits: 16, offset: 44 + list.length, length: 8 });
  const bytes = new Uint8Array(await withList.slice(found.offset, found.offset + found.length).arrayBuffer());
  assert.deepEqual([...bytes], [...pcm]);
});

test("wavData mide un RF64 de más de 4 GB, cuyo tamaño no cabe en 32 bits", async () => {
  const header = new Uint8Array(wavHeader(0, 2, 48000));
  header.set([0x52, 0x46, 0x36, 0x34]); // "RF64"
  new DataView(header.buffer).setUint32(40, 0xffffffff, true);
  const huge = { size: 44 + 4.8e9, slice: () => new Blob([header]) };
  assert.equal((await wavData(huge)).length, 4.8e9);
});

test("wavData rechaza lo que no es WAV", async () => {
  await assert.rejects(wavData(new Blob([new Uint8Array(64)])));
});
