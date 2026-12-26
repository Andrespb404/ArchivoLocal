/**
 * Convierte "1-3, 5" en [[1, 2, 3], [5]]: un archivo por cada parte separada por coma, punto y coma, "y" o "and". "8-" va hasta la última.
 * Vacío significa una página por archivo. Devuelve null si el texto no es válido para ese PDF.
 */
export function parseRanges(text, pageCount) {
  const trimmed = text.trim();
  if (!trimmed) return Array.from({ length: pageCount }, (_, index) => [index + 1]);

  const ranges = [];
  // Una coma al final es de quien todavía escribe. Las rayas largas llegan al copiar de un documento o desde el teclado del celular.
  for (const part of trimmed.replace(/\s*[,;]$/, "").split(/[,;]|\s(?:y|and)\s/i)) {
    const match = part.trim().match(/^(\d+)(\s*[-–—]\s*(\d+)?)?$/);
    if (!match) return null;
    const first = Number(match[1]);
    const last = match[2] ? Number(match[3] ?? pageCount) : first;
    if (first < 1 || last > pageCount || first > last) return null;
    ranges.push(Array.from({ length: last - first + 1 }, (_, index) => first + index));
  }
  return ranges;
}

/** Páginas en el orden pedido ("3, 1-2"), o todas si el texto está vacío. null si no es válido para ese PDF. */
export const pageOrder = (text, pageCount) => parseRanges(text, pageCount)?.flat() ?? null;

/** Nombre del archivo sin extensión, para los que se crean a partir de él. */
export const baseName = (name) => name.replace(/\.[^/.]+$/, "").replace(/[/\\]/g, "_");
