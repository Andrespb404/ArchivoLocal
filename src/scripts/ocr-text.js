// Lo leído en una página escaneada. Sin DOM: lo usan la página, el worker y las pruebas.
// Las cajas van en fracciones de la página ya derecha: x, y (esquina de arriba a la izquierda), width y height.

const MIN_CONFIDENCE = 0.3; // Por debajo casi todo son manchas, rayas o dibujos leídos como letras.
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

/** Quita las palabras que ya estaban escritas en el PDF: `boxes` son las cajas de ese texto. Repetidas, saldrían dos veces al buscar y al copiar. */
export function withoutWritten(lines, boxes) {
  const isWritten = ({ x, y, width, height }) =>
    boxes.some((box) => x + width / 2 > box.x && x + width / 2 < box.x + box.width && y + height / 2 > box.y && y + height / 2 < box.y + box.height);
  return lines.map((line) => line.filter((word) => !isWritten(word))).filter((line) => line.length);
}
