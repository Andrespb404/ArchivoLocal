import assert from "node:assert/strict";
import { test } from "node:test";
import { bestReading, confidenceOf, linesOf, turnPixels, withoutWritten } from "../src/scripts/ocr-text.js";

/** Una imagen de 2 × 3 con un número distinto en cada píxel. */
const image = { data: new Uint8ClampedArray(new Uint32Array([1, 2, 3, 4, 5, 6]).buffer), width: 2, height: 3 };
const pixels = ({ data, width, height }) => ({ width, height, pixels: [...new Uint32Array(data.buffer)] });

test("los píxeles giran en sentido horario", () => {
  assert.deepEqual(pixels(turnPixels(image, 0)), { width: 2, height: 3, pixels: [1, 2, 3, 4, 5, 6] });
  assert.deepEqual(pixels(turnPixels(image, 90)), { width: 3, height: 2, pixels: [5, 3, 1, 6, 4, 2] });
  assert.deepEqual(pixels(turnPixels(image, 180)), { width: 2, height: 3, pixels: [6, 5, 4, 3, 2, 1] });
  assert.deepEqual(pixels(turnPixels(image, 270)), { width: 3, height: 2, pixels: [2, 4, 6, 1, 3, 5] });
});

const word = (text, confidence, flags = 0) => ({ text, confidence, flags, rect: { left: 10, top: 20, right: 30, bottom: 30 } });

test("las palabras se agrupan en líneas, sin las manchas leídas como letras", () => {
  const lines = linesOf([word("Hola", 0.9, 1), word("mundo", 0.8, 2), word("|~", 0.1, 3), word(" ", 0.9, 1), word("fin", 0.7, 2)], { width: 100, height: 200 });
  assert.deepEqual(lines.map((line) => line.map(({ text }) => text)), [["Hola", "mundo"], ["fin"]]);
  assert.deepEqual(lines[0][0], { text: "Hola", confidence: 0.9, x: 0.1, y: 0.1, width: 0.2, height: 0.05 });
  assert.ok(Math.abs(confidenceOf(lines) - (0.9 * 4 + 0.8 * 5 + 0.7 * 3) / 12) < 1e-9);
  assert.equal(confidenceOf([]), 0);
});

test("la página se lee derecha aunque el lector proponga otro giro", () => {
  /** Un lector que ve la página así: derecha con el giro `upright`, al revés con el contrario y de lado con los otros dos. */
  const run = (upright, guess, words = 5) => {
    const tried = [];
    const reading = bestReading(guess, (turn) => {
      tried.push(turn);
      const sideways = (turn - upright) % 180 !== 0;
      const box = { text: "palabra", confidence: turn === upright || sideways ? 0.95 : 0.5, width: sideways ? 0.01 : 0.2, height: sideways ? 0.2 : 0.01 };
      return { turn, lines: words ? [Array(words).fill(box)] : [], width: 100, height: 100 };
    });
    return { turn: reading.turn, tried };
  };
  for (const upright of [0, 90, 180, 270]) for (const guess of [0, 90, 180, 270]) assert.equal(run(upright, guess).turn, upright, `${upright} con ${guess}`);
  assert.deepEqual(run(90, 90).tried, [90]);
  assert.deepEqual(run(0, 270).tried, [270, 0]);
  assert.deepEqual(run(0, 0, 0).tried, [0]); // Sin letras no hay qué enderezar.
  assert.deepEqual(run(0, 90, 0).tried, [90, 0]);
});

test("lo que ya estaba escrito en el PDF no se repite", () => {
  const lines = [[{ text: "Folio", x: 0.1, y: 0.9, width: 0.1, height: 0.02 }, { text: "sello", x: 0.5, y: 0.9, width: 0.1, height: 0.02 }]];
  assert.deepEqual(withoutWritten(lines, [{ x: 0.09, y: 0.89, width: 0.2, height: 0.04 }]).flat().map(({ text }) => text), ["sello"]);
  assert.deepEqual(withoutWritten(lines, [{ x: 0, y: 0.8, width: 1, height: 0.2 }]), []);
});
