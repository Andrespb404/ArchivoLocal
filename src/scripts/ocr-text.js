// Lo leído en una página escaneada. Sin DOM: lo usan la página, el worker y las pruebas.
// Las cajas van en fracciones de la página ya derecha: x, y (esquina de arriba a la izquierda), width y height.

const MIN_CONFIDENCE = 0.3; // Por debajo casi todo son manchas, rayas o dibujos leídos como letras.
const GOOD_READING = 0.7; // Un texto derecho y legible da más de 0,8; el mismo texto de lado o al revés, menos de 0,6.
const START_OF_LINE = 1; // layoutFlags.StartOfLine de tesseract-wasm

/** Gira los píxeles RGBA en sentido horario. */
export function turnPixels({ data, width, height }, turn) {
  if (!turn) return { data, width, height };
  const from = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const to = new Uint32Array(from.length);
  const [newWidth, newHeight] = turn === 180 ? [width, height] : [height, width];
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at++) {
      if (turn === 90) to[x * newWidth + (height - 1 - y)] = from[at];
      else if (turn === 180) to[from.length - 1 - at] = from[at];
      else to[(width - 1 - x) * newWidth + y] = from[at];
    }
  }
  return { data: new Uint8ClampedArray(to.buffer), width: newWidth, height: newHeight };
}

/** Las palabras del lector, agrupadas en líneas y sin las que no parecen texto. */
export function linesOf(words, { width, height }) {
  const lines = [];
  for (const { text, rect, confidence, flags } of words) {
    if (flags & START_OF_LINE || !lines.length) lines.push([]);
    if (!text.trim() || confidence < MIN_CONFIDENCE) continue;
    lines.at(-1).push({ text: text.trim(), confidence, x: rect.left / width, y: rect.top / height, width: (rect.right - rect.left) / width, height: (rect.bottom - rect.top) / height });
  }
  return lines.filter((line) => line.length);
}

/** Qué tan seguro está el lector, de 0 a 1. Pesa por letras: una palabra larga bien leída dice más que un signo suelto. */
export function confidenceOf(lines) {
  let [sum, letters] = [0, 0];
  for (const { text, confidence } of lines.flat()) {
    sum += confidence * text.length;
    letters += text.length;
  }
  return letters ? sum / letters : 0;
}

/** ¿Las líneas van de lado? El lector también lee texto vertical, y su seguridad sola no lo delata. */
function isSideways({ lines, width, height }) {
  const words = lines.flat().filter(({ text }) => text.length > 2);
  return words.filter((word) => word.height * height > word.width * width).length > words.length / 2;
}

/**
 * Busca el giro que deja la página derecha. `guess` es el que propone el lector, que se equivoca con tablas y títulos en mayúsculas.
 * `attempt(turn)` lee la página girada y devuelve { turn, lines, width, height }, con sus píxeles.
 */
export function bestReading(guess, attempt) {
  const turns = [guess];
  let best = null;
  for (const turn of turns) {
    const reading = attempt(turn);
    const sideways = isSideways(reading);
    const confidence = sideways ? 0 : confidenceOf(reading.lines);
    if (!best || confidence > best.confidence) best = { ...reading, confidence };
    if (confidence >= GOOD_READING) break;
    // Si las líneas van de lado, la buena es una de las otras dos posiciones; si no, puede estar al revés.
    const others = sideways ? [(turn + 90) % 180, ((turn + 90) % 180) + 180] : reading.lines.length ? [(turn + 180) % 360, 0] : [0];
    turns.push(...others.filter((other) => !turns.includes(other)));
  }
  return best;
}

/** Quita las palabras que ya estaban escritas en el PDF: `boxes` son las cajas de ese texto. Repetidas, saldrían dos veces al buscar y al copiar. */
export function withoutWritten(lines, boxes) {
  const isWritten = ({ x, y, width, height }) =>
    boxes.some((box) => x + width / 2 > box.x && x + width / 2 < box.x + box.width && y + height / 2 > box.y && y + height / 2 < box.y + box.height);
  return lines.map((line) => line.filter((word) => !isWritten(word))).filter((line) => line.length);
}
