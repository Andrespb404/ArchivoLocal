// Qué hace la página de una tarea ("Comprimir video") con los ajustes de este momento. Sin DOM, para probarlo con node --test.
import { exceeds } from "./fit.js";
import { t } from "./messages.js";

/** Con calidad "Igual" y un tamaño que no baja, el video se copia: no hay nada que comprimir. */
export const compresses = ({ file, meta }, { quality, height, max }) => quality !== "same" || (height > 0 && height < Math.min(meta.width, meta.height)) || exceeds(file, max);

/** ¿El video saldría casi igual que el original? Solo podrían cambiar los sonidos que el formato no copia. */
export const staysSame = (item, settings) =>
  item.file.name.toLowerCase().endsWith(`.${settings.container}`) && !compresses(item, settings) && usedFeatures([item], settings).length === 0;

/** ¿El peso medido baja lo suficiente para llamarlo comprimir? */
export const shrinks = (bytes, original) => bytes < original * 0.95;

const DOES = {
  // `sizeOf` da el peso medido de un video, si ya se midió.
  compress: (items, settings, sizeOf) => items.every((item) => compresses(item, settings) && (!sizeOf?.(item) || exceeds(item.file, settings.max) || shrinks(sizeOf(item), item.file.size))),
  trim: (items) => items.every((item) => item.trim),
  mute: (items, { mute }) => mute,
  rotate: (items, { rotate }) => rotate !== 0,
  pitch: (items, { speed, semitones }) => speed !== 1 || semitones !== 0,
};

/** ¿Los ajustes hacen de verdad, en todos estos archivos, lo que promete la página? */
export const doesTask = (task, items, settings, sizeOf) => Boolean(DOES[task]?.(items, settings, sizeOf));

/** Funciones que esta conversión usa de verdad, con los nombres de src/data/steps.js. */
export function usedFeatures(items, { join, speed = 1, semitones = 0, normalize, fadeIn, fadeOut, mute, rotate, soundtrack, max }) {
  const used = {
    trim: items.some((item) => item.trim),
    join,
    speed: speed !== 1,
    pitch: semitones !== 0,
    normalize: normalize && !mute,
    fade: (fadeIn > 0 || fadeOut > 0) && !mute,
    mute,
    rotate,
    soundtrack,
    size: items.some(({ file }) => exceeds(file, max)),
  };
  return Object.keys(used).filter((name) => used[name]);
}

/** Texto del botón: la tarea de la página, si se va a hacer; si no, solo el formato en que se guarda. */
export function actionLabel(task, tool, items, settings, format, sizeOf) {
  return doesTask(task, items, settings, sizeOf) ? t.taskAction[task](items.length, tool, settings) : t.convertTo(items.length, format);
}
