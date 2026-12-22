// Firmas y textos que se ponen sobre un PDF. Sin DOM: lo usan la página, el worker y las pruebas.
// Posición y tamaño van en fracciones de la página tal como se ve: x, y (esquina de arriba a la izquierda) y width, del ancho y el
// alto; size, la letra, del lado corto. Así valen igual en la pantalla y en el PDF, tenga la página el tamaño que tenga.

/** Una letra de este tamaño en puntos, en una hoja A4. */
export const letterSize = (points) => points / 595;

/** Alto de la línea y dónde se apoya el texto en ella, en tamaños de letra. Iguales que .mark-text en PdfPages.astro. */
export const LINE_HEIGHT = 1.2;
export const BASELINE = 0.946; // Arial y Helvetica

export const COLORS = { black: "#111112", blue: "#1d3fa8", red: "#c0202e" };

/** ¿Las fuentes que trae cualquier lector de PDF tienen todas estas letras? Son las de Windows-1252. */
export const fitsStandardFont = (text) => /^[\x20-\x7e\xa1-\xac\xae-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/.test(text);

/** Coordenada para que algo de ese tamaño quede dentro de la página. */
export const inside = (position, size) => Math.max(0, Math.min(position, 1 - size));

/** Rectángulo que ocupa lo dibujado, o null si no hay nada. `pixels` es RGBA. */
export function inkBox(pixels, width, height) {
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!pixels[(y * width + x) * 4 + 3]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
