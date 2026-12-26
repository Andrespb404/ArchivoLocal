import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL_FORMATS, BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Output, WebMOutputFormat } from "mediabunny";
import { convertVideo, opaqueVideoTrack, trimBitrate } from "../src/scripts/video.js";

test("un WebM transparente se lee sin su transparencia", async () => {
  const source = new EncodedVideoPacketSource("vp8");
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  output.addVideoTrack(source, { canBeTransparent: true });
  await output.start();
  const packet = new EncodedPacket(Uint8Array.of(1, 2, 3), "key", 0, 0.04, 0, undefined, { alpha: Uint8Array.of(4, 5) });
  await source.add(packet, { decoderConfig: { codec: "vp8", codedWidth: 16, codedHeight: 16 } });
  await output.finalize();

  const open = () => new Input({ source: new BufferSource(output.target.buffer), formats: ALL_FORMATS });
  const firstPacket = async (track) => new EncodedPacketSink(track).getFirstPacket();
  assert.ok((await firstPacket(await open().getPrimaryVideoTrack())).sideData.alpha);
  const opaque = await firstPacket(await opaqueVideoTrack(open()));
  assert.equal(opaque.sideData.alpha, undefined);
  assert.deepEqual([...opaque.data], [1, 2, 3]);
});

/** WebM con paquetes inventados: sirven para copiarlos, no para verlos ni oírlos. */
async function webm(source, config, packets, seconds, from = 0) {
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  if (source instanceof EncodedVideoPacketSource) output.addVideoTrack(source);
  else output.addAudioTrack(source);
  await output.start();
  for (let i = 0; i < packets; i++) await source.add(new EncodedPacket(Uint8Array.of(0xfc, i), "key", from + i * seconds, seconds), { decoderConfig: config });
  await output.finalize();
  return new Blob([output.target.buffer]);
}

test("el audio nuevo reemplaza al del video, desde el inicio y sin alargarlo", async () => {
  const video = await webm(new EncodedVideoPacketSource("vp8"), { codec: "vp8", codedWidth: 16, codedHeight: 16 }, 50, 0.04);
  const sound = (packets, from) => webm(new EncodedAudioPacketSource("opus"), { codec: "opus", numberOfChannels: 2, sampleRate: 48000 }, packets, 0.02, from);
  const convert = async (file, picture = video) => {
    const warnings = [];
    const { blob } = await convertVideo(picture, { container: "webm", quality: "same", height: 0, soundtrack: { file } }, { onWarning: (message) => warnings.push(message) });
    const input = new Input({ source: new BufferSource(await blob.arrayBuffer()), formats: ALL_FORMATS });
    const [track] = await input.getAudioTracks();
    return { seconds: await track.computeDuration(), total: await input.computeDuration(), first: (await new EncodedPacketSink(track).getFirstPacket()).timestamp, warnings: warnings.length };
  };
  const long = await convert(await sound(500));
  assert.ok(Math.abs(long.seconds - 2) < 0.05 && Math.abs(long.total - 2) < 0.05, JSON.stringify(long));
  assert.deepEqual([long.first, long.warnings], [0, 0]);
  // Un .ts suele empezar después de cero: ni el video ni el audio deben arrastrar ese hueco.
  const lateVideo = await webm(new EncodedVideoPacketSource("vp8"), { codec: "vp8", codedWidth: 16, codedHeight: 16 }, 50, 0.04, 1.4);
  const late = await convert(await sound(500, 1.4), lateVideo);
  assert.ok(Math.abs(late.seconds - 2) < 0.05 && Math.abs(late.total - 2) < 0.05 && late.first < 0.03, JSON.stringify(late));
  const short = await convert(await sound(50));
  assert.ok(Math.abs(short.seconds - 1) < 0.05 && Math.abs(short.total - 2) < 0.05, JSON.stringify(short));
  assert.equal(short.warnings, 1);
});

test("la tasa del recorte es la de ese fragmento, no la del video entero", async () => {
  const source = new EncodedVideoPacketSource("vp8");
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  output.addVideoTrack(source);
  await output.start();
  // Cinco segundos muy comprimidos, cinco con poco movimiento y diez con mucho, con un fotograma completo cada cinco.
  for (let i = 0; i < 200; i++) await source.add(new EncodedPacket(new Uint8Array(i < 50 ? 5 : i < 100 ? 30 : 1000), i % 50 ? "delta" : "key", i / 10, 0.1), { decoderConfig: { codec: "vp8", codedWidth: 64, codedHeight: 64 } });
  await output.finalize();
  const track = await new Input({ source: new BufferSource(output.target.buffer), formats: ALL_FORMATS }).getPrimaryVideoTrack();
  const rate = async (start, end) => Math.round((await trimBitrate(track, { start, end })) / 800);
  // El que empieza entre dos fotogramas completos cuenta también el anterior, que es el que tendrá que volver a crear.
  assert.deepEqual([await rate(0, 5), await rate(5, 10), await rate(10, 20), await rate(15, 60), await rate(12, 14), await rate(30, 40)], [0, 3, 100, 100, 105, 0]);
  await assert.rejects(trimBitrate(track, { start: 2, end: 8 }, AbortSignal.abort()), { name: "AbortError" });
});
