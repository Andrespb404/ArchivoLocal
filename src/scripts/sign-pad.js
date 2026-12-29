// Recuadro para dibujar la firma con el mouse o el dedo. Lo usan Firmar PDF y la página que se abre en el teléfono.
const DENSITY = Math.max(globalThis.devicePixelRatio ?? 1, 4); // Píxeles por px de pantalla: con 1, la firma se imprime con escalones.
const MAX_SIDE = 4096;

/** Deja el lienzo vacío y listo para dibujar: cambiar su tamaño también lo borra. */
function prepare(canvas, { width, height, line }) {
  Object.assign(canvas, { width, height });
  const ink = canvas.getContext("2d", { willReadFrequently: true });
  return Object.assign(ink, { lineWidth: line, lineCap: "round", strokeStyle: "#14255e" });
}

/** Solo un tramo: repasar todo el trazo en cada movimiento endurece sus bordes. Sin moverse deja un punto, como el de una i. */
function drawPart(ink, fromX, fromY, x, y) {
  ink.beginPath();
  ink.moveTo(fromX, fromY);
  ink.lineTo(x, y);
  ink.stroke();
}

/** `changed` recibe si hay algo dibujado. */
export function createPad(canvas, changed) {
  let ink;
  let drawing = { strokes: [] }; // Cada trazo es [x, y, x, y…], en píxeles del lienzo
  const clear = () => {
    // Se mide aquí porque, oculto, el lienzo no tiene medidas.
    drawing = { width: Math.round((canvas.clientWidth || 300) * DENSITY), height: Math.round((canvas.clientHeight || 130) * DENSITY), line: 2.4 * DENSITY, strokes: [] };
    ink = prepare(canvas, drawing);
    changed(false);
  };
  const strokeTo = ({ offsetX, offsetY }) => {
    const stroke = drawing.strokes.at(-1);
    const x = Math.round((offsetX * drawing.width) / canvas.clientWidth);
    const y = Math.round((offsetY * drawing.height) / canvas.clientHeight);
    const [fromX = x, fromY = y] = stroke.slice(-2);
    drawPart(ink, fromX, fromY, x, y);
    stroke.push(x, y);
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button || !event.isPrimary) return; // Con dos dedos a la vez, el trazo saltaría de uno a otro.
    if (!drawing.strokes.length) clear();
    drawing.strokes.push([]);
    canvas.setPointerCapture(event.pointerId);
    strokeTo(event);
    changed(true);
  });
  canvas.addEventListener("pointermove", (event) => {
    // Al tocar, todos los dedos quedan capturados, también los que no dibujan.
    if (event.isPrimary && canvas.hasPointerCapture(event.pointerId)) for (const point of event.getCoalescedEvents?.() ?? [event]) strokeTo(point);
  });
  return { clear, drawing: () => drawing };
}

/** Dibuja en un lienzo nuevo la firma que llegó del teléfono. Lanza un error si no es un dibujo. */
export function paintDrawing({ width, height, line, strokes }) {
  const isSize = (value) => value > 0 && value <= MAX_SIDE;
  if (![width, height, line].every(isSize) || !strokes.flat().every(Number.isFinite)) throw new TypeError("No es un dibujo");
  const canvas = document.createElement("canvas");
  const ink = prepare(canvas, { width, height, line });
  for (const stroke of strokes) {
    let [fromX, fromY] = stroke;
    for (let i = 0; i < stroke.length; i += 2) {
      const [x, y] = [stroke[i], stroke[i + 1]];
      drawPart(ink, fromX, fromY, x, y);
      [fromX, fromY] = [x, y];
    }
  }
  return canvas;
}
