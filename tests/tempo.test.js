import assert from "node:assert/strict";
import { test } from "node:test";
import { bufferBpm, estimateBpm, onsetMeter } from "../src/scripts/bpm.js";
import { stretch, toPcm16 } from "../src/scripts/stretch.js";

const RATE = 48000;

async function run(input, options) {
  const parts = [];
  const read = async (from, frames) => input.subarray(from * options.channels, (from + frames) * options.channels);
  const peak = await stretch({ frames: input.length / options.channels, sampleRate: RATE, ...options }, read, (part) => parts.push(...part));
  return toPcm16(parts, peak);
}

/** Frecuencia de un canal, contando ciclos lejos de los bordes. */
function pitch(samples, channels, channel) {
  let cycles = 0;
  const from = RATE / 5;
  const to = samples.length / channels - RATE / 5;
  for (let i = from; i < to; i++) if (samples[(i - 1) * channels + channel] < 0 && samples[i * channels + channel] >= 0) cycles++;
  return (cycles * RATE) / (to - from);
}

test("velocidad y tono cambian por separado, y cada canal conserva lo suyo", async () => {
  const input = Int16Array.from({ length: RATE * 4 }, (_, i) => 12000 * Math.sin((2 * Math.PI * (i % 2 ? 660 : 440) * (i >> 1)) / RATE));
  for (const [speed, semitones] of [[0.5, 0], [1.25, 0], [1, 12], [2, -5]]) {
    const output = await run(input, { channels: 2, speed, semitones });
    assert.equal(output.length / 2, Math.round((RATE * 2) / speed));
    for (const [channel, hz] of [440, 660].entries()) {
      const expected = hz * 2 ** (semitones / 12);
      const actual = pitch(output, 2, channel);
      assert.ok(Math.abs(actual / expected - 1) < 0.01, `${speed}x ${semitones}: ${actual} Hz en vez de ${expected}`);
    }
  }
});

test("un golpe cae donde corresponde a la nueva velocidad", async () => {
  const input = new Int16Array(RATE * 2);
  for (let i = 0; i < 200; i++) input[RATE + i] = 30000 * Math.sin(i / 3) * Math.exp(-i / 40);
  const output = await run(input, { channels: 1, speed: 0.8, semitones: 0 });
  const loudest = output.reduce((best, value, i) => (Math.abs(value) > Math.abs(output[best]) ? i : best), 0);
  assert.ok(Math.abs(loudest / RATE - 1.25) < 0.005, `${loudest / RATE} s`);
});

test("una canción a tope de volumen no se recorta", async () => {
  // Varias notas sumadas y saturadas, como un máster comercial.
  const input = Int16Array.from({ length: RATE * 3 }, (_, i) => {
    const mix = [110, 277, 415, 831, 1661, 3322].reduce((sum, hz) => sum + Math.sin((2 * Math.PI * hz * i) / RATE + hz), 0);
    return 32767 * Math.tanh(mix);
  });
  const output = await run(input, { channels: 1, speed: 1.1, semitones: 2 });
  const loudest = output.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  assert.ok(loudest > 32700, "usa todo el volumen disponible");
  assert.ok(output.filter((value) => Math.abs(value) > 32700).length < 5, "solo el pico llega al máximo");
});

test("detecta el pulso de una batería y no inventa uno en el ruido", () => {
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const drums = (bpm) => {
    const beat = (60 / bpm) * RATE;
    return Float32Array.from({ length: RATE * 20 }, (_, i) => {
      if (!bpm) return noise() * 0.3;
      const kick = i % beat;
      const snare = (i + beat) % (beat * 2);
      return 0.8 * Math.sin((2 * Math.PI * 90 * kick) / RATE) * Math.exp(-kick / 2000) + 0.4 * noise() * Math.exp(-snare / 1500);
    });
  };
  const measure = (bpm) => {
    const meter = onsetMeter(RATE);
    meter.add(drums(bpm));
    return estimateBpm(meter);
  };
  for (const bpm of [90, 104, 128]) assert.ok(Math.abs(measure(bpm) - bpm) <= 1, `${bpm}: ${measure(bpm)}`);
  assert.equal(measure(0), null);

  // Sin lectura por partes se mide el audio ya decodificado: solo el centro, con los canales mezclados.
  const middle = drums(104);
  const song = new Float32Array(RATE * 120).fill(0);
  song.set(middle, RATE * 40);
  const buffer = { sampleRate: RATE, numberOfChannels: 2, length: song.length, getChannelData: (channel) => (channel ? new Float32Array(song.length) : song) };
  assert.ok(Math.abs(bufferBpm(buffer) - 104) <= 1, `${bufferBpm(buffer)}`);

  // Notas largas sin pulso: su propia vibración no debe pasar por un ritmo.
  const meter = onsetMeter(RATE);
  const changes = [0, 2.3, 6.1, 7.9, 11.4, 13.2, 17];
  meter.add(Float32Array.from({ length: RATE * 20 }, (_, i) => {
    const note = changes.findLastIndex((start) => i >= start * RATE);
    return 0.4 * Math.sin((2 * Math.PI * (210 + note * 23) * i) / RATE);
  }));
  assert.equal(estimateBpm(meter), null);
});
