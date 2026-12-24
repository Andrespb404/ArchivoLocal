import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_FORMATS, AudioSample, BufferSource, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource, EncodedPacket,
  EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, VideoSample, WebMOutputFormat, registerDecoder, registerEncoder,
} from "mediabunny";
import { t } from "../src/scripts/messages.js";
import { convertVideo, extractAudio } from "../src/scripts/video.js";

// Node no trae códecs, como un navegador antiguo. Los de mentira se registran paso a paso, y no se pueden quitar: el orden de las pruebas importa.
const AVC_FRAME = Uint8Array.of(0, 0, 0, 3, 0x65, 0x88, 1);
const VIDEO = {
  avc: { codec: "avc1.42c01e", codedWidth: 16, codedHeight: 16, description: Buffer.from("0142c01effe100166742c01ed91ec044000003000400000300c83c58b92001000568cb83cb20", "hex") },
  vp9: { codec: "vp09.00.10.08", codedWidth: 16, codedHeight: 16 },
  av1: { codec: "av01.0.00M.08", codedWidth: 16, codedHeight: 16 },
};
const AUDIO = {
  aac: { codec: "mp4a.40.2", numberOfChannels: 2, sampleRate: 48000, description: Uint8Array.of(0x11, 0x90) },
  opus: { codec: "opus", numberOfChannels: 2, sampleRate: 48000 },
  mp3: { codec: "mp3", numberOfChannels: 2, sampleRate: 48000 },
};
const idle = (Base) => class extends Base { init() {} flush() {} close() {} };

async function clip(format, video, audio) {
  const output = new Output({ format, target: new BufferTarget() });
  const picture = new EncodedVideoPacketSource(video);
  const sound = audio && new EncodedAudioPacketSource(audio);
  output.addVideoTrack(picture);
  if (sound) output.addAudioTrack(sound);
  output.setMetadataTags({ title: "Playa", raw: { "©xyz": "+27.59-109.92/", "©wrt": "Bach" } });
  await output.start();
  for (let i = 0; i < 25; i++) {
    await picture.add(new EncodedPacket(AVC_FRAME, i ? "delta" : "key", i * 0.04, 0.04), { decoderConfig: VIDEO[video] });
    await sound?.add(new EncodedPacket(Uint8Array.of(0xfc, i), "key", i * 0.04, 0.04), { decoderConfig: AUDIO[audio] });
  }
  await output.finalize();
  return new Blob([output.target.buffer]);
}
const mp4 = (video, audio) => clip(new Mp4OutputFormat(), video, audio);
const webm = (video, audio) => clip(new WebMOutputFormat(), video, audio);

/** Códecs del resultado en MP4, y los avisos. */
async function codecs(file, quality = "same", settings = {}) {
  const warnings = [];
  const { blob } = await convertVideo(await file, { container: "mp4", quality, height: 0, ...settings }, { onWarning: (message) => warnings.push(message) });
  const tracks = await new Input({ source: new BufferSource(await blob.arrayBuffer()), formats: ALL_FORMATS }).getTracks();
  return [...tracks.map(({ codec }) => codec), ...warnings];
}

test("sin codificadores, lo que cabe en el MP4 se copia y lo demás se avisa", async () => {
  assert.deepEqual(await codecs(webm("vp9", "opus")), ["vp9", "opus"]);
  assert.deepEqual(await codecs(mp4("avc")), ["avc"]);
  assert.deepEqual(await codecs(mp4("avc"), "same", { trim: { start: 0, end: 0.6 } }), ["avc"]);
  assert.deepEqual(await codecs(mp4("avc"), "same", { trim: { start: 0.4, end: 0.6 } }), ["avc", t.cutKept]);
  await assert.rejects(codecs(mp4("avc", "aac"), "medium"), { message: t.cannotConvertVideo });
});

test("sin codificador de audio, como en iOS 18, comprimir conserva el sonido", async () => {
  registerDecoder(class extends idle(CustomVideoDecoder) {
    static supports = (codec) => codec !== "av1";
    decode({ timestamp, duration }) {
      this.onSample(new VideoSample(new Uint8Array(16 * 16 * 4), { format: "RGBA", codedWidth: 16, codedHeight: 16, timestamp, duration }));
    }
  });
  registerEncoder(class extends idle(CustomVideoEncoder) {
    static supports = (codec) => codec === "avc";
    encode({ timestamp, duration }) {
      this.onPacket(new EncodedPacket(AVC_FRAME, "key", timestamp, duration), { decoderConfig: VIDEO.avc });
    }
  });
  assert.deepEqual(await codecs(mp4("avc", "aac"), "medium"), ["avc", "aac"]);
  assert.deepEqual(await codecs(mp4("avc"), "medium"), ["avc"]);
  assert.deepEqual(await codecs(webm("vp9", "opus")), ["avc", "opus"]);
  // Lo que el navegador no puede leer para recodificarlo se copia, y un efecto que no se aplicó se avisa.
  assert.deepEqual(await codecs(webm("av1", "opus")), ["av1", "opus"]);
  for (const sound of ["aac", "mp3"]) assert.deepEqual(await codecs(mp4("avc", sound), "medium", { fadeIn: 1 }), ["avc", sound, t.soundUnchanged]);
});

test("al recortar con calidad Igual, lo que se quitó del inicio no queda en el archivo", async () => {
  const { blob } = await convertVideo(await mp4("avc", "aac"), { container: "mp4", quality: "same", height: 0, trim: { start: 0.4, end: 0.8 } });
  const track = await new Input({ source: new BufferSource(await blob.arrayBuffer()), formats: ALL_FORMATS }).getPrimaryVideoTrack();
  assert.equal((await track.computePacketStats()).packetCount, 10);
});

test("el lugar donde se grabó no pasa al resultado; el título y el compositor sí", async () => {
  const source = await mp4("avc", "aac");
  const place = "+27.59";
  assert.ok((await source.text()).includes(place));
  for (const { blob } of [await convertVideo(source, { container: "mp4", quality: "same", height: 0 }), await extractAudio(source, { format: "aac", channels: 2, keepSampleRate: true })]) {
    const text = await blob.text();
    assert.ok(text.includes("Playa") && text.includes("Bach") && !text.includes(place));
  }
});

test("de WebM a MP4 se recodifica a H.264 y AAC; un MP4 con VP9 se copia", async () => {
  registerDecoder(class extends idle(CustomAudioDecoder) {
    static supports = (codec) => codec in AUDIO;
    decode({ timestamp }) {
      this.onSample(new AudioSample({ data: new Float32Array(3840), format: "f32-planar", numberOfChannels: 2, sampleRate: 48000, timestamp }));
    }
  });
  registerEncoder(class extends idle(CustomAudioEncoder) {
    static supports = (codec) => codec === "aac";
    encode({ timestamp, duration }) {
      this.onPacket(new EncodedPacket(new Uint8Array(9), "key", timestamp, duration), { decoderConfig: AUDIO.aac });
    }
  });
  assert.deepEqual(await codecs(webm("vp9", "opus")), ["avc", "aac"]);
  assert.deepEqual(await codecs(mp4("vp9", "opus")), ["vp9", "opus"]);
});
