// Cuentas para que un video quepa en un tamaño máximo. Sin DOM ni Mediabunny, para probarlas con node --test.

export const MB = 1024 ** 2; // Como en formatBytes, y como cuentan los límites de correo y mensajería
export const MIN_BITS_PER_PIXEL = 0.04; // Medido: con menos se nota la pérdida.
const USABLE = 0.96; // El resto es para el índice del archivo y lo que se pase el codificador.
const SOUND_SHARE = 0.2;
const SIDES = [1080, 720, 480, 360, 240];

/** ¿Este archivo pasa del tamaño máximo elegido, en MB? */
export const exceeds = (file, max) => max > 0 && file.size > max * MB;

/**
 * Reparte `max` MB entre la imagen y el sonido, y baja la resolución si con esa tasa la imagen se vería mal.
 * `source` y `sound` son los bits por segundo que ya trae lo que se convierte; `sounds`, las tasas a las que se puede recodificar el sonido, de mayor a menor.
 * `side` es el lado corto de la imagen, sin pasar de `limit`; `resound`, la tasa del sonido si hay que recodificarlo.
 * Si ni la menor resolución alcanza, devuelve solo `longest`: los segundos que sí caben.
 */
export function fitVideo({ max, seconds, width, height, fps, source, sound = 0, copiesSound = true, sounds, limit = Infinity }) {
  const total = (max * MB * 8 * USABLE) / seconds;
  const share = total * SOUND_SHARE;
  // Copiar el sonido no le quita calidad: se recodifica solo si así pesa menos.
  const rates = sound ? [...(copiesSound ? [sound] : []), ...sounds.filter((rate) => !copiesSound || rate < sound)] : [0];
  const short = Math.min(width, height);
  const pixels = width * height * fps;
  // Una grabación de pantalla ya usa muy pocos bits por píxel, y se ve bien.
  const least = Math.min(MIN_BITS_PER_PIXEL, source / pixels);
  const bitsAt = (side, perPixel) => perPixel * pixels * (side / short) ** 2;
  const first = Math.min(short, limit);
  const sides = [first, ...SIDES.filter((side) => side < first)];
  for (const audio of [rates.find((rate) => rate <= share) ?? rates.at(-1), rates.at(-1)]) {
    const room = total - audio;
    const side = sides.find((candidate) => room >= bitsAt(candidate, least) * 0.999);
    if (!side) continue;
    const bitrate = Math.floor(Math.min(room, Math.max(source, bitsAt(side, MIN_BITS_PER_PIXEL))));
    return { bitrate, audio, resound: copiesSound && audio === sound ? 0 : audio, side, bytes: ((bitrate + audio) * seconds) / 8 };
  }
  return { longest: Math.floor((max * MB * 8 * USABLE) / (bitsAt(sides.at(-1), least) + rates.at(-1))) };
}

/** El plan para otro intento, cuando el codificador se pasó. */
export function tighten(plan, { max, seconds, bytes }) {
  const sound = (plan.audio * seconds) / 8;
  const bitrate = Math.max(1, Math.floor(plan.bitrate * Math.min(0.95, (max * MB * USABLE - sound) / Math.max(1, bytes - sound))));
  // Si bajar la tasa no bastó, el codificador ya no puede comprimir más a esa resolución.
  const side = plan.retries ? (SIDES.find((candidate) => candidate < plan.side) ?? plan.side) : plan.side;
  return { ...plan, bitrate, side, retries: (plan.retries ?? 0) + 1 };
}
