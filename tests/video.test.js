import assert from "node:assert/strict";
import { test } from "node:test";
import { ALL_FORMATS, BufferSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Output, WebMOutputFormat } from "mediabunny";
import { opaqueVideoTrack } from "../src/scripts/video.js";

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
