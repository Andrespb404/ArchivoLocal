// Qué hace la página de una tarea ("Comprimir video") con los ajustes de este momento. Sin DOM, para probarlo con node --test.
import { t } from "./messages.js";

/** Con calidad "Igual" y un tamaño que no baja, el video se copia: no hay nada que comprimir. */
export const compresses = ({ meta }, { quality, height }) => quality !== "same" || (height > 0 && height < meta.height);

/** ¿El peso medido baja lo suficiente para llamarlo comprimir? */
export const shrinks = (bytes, original) => bytes < original * 0.95;

const DOES = {
  // `sizeOf` da el peso medido de un video, si ya se midió.
  compress: (items, settings, sizeOf) => items.every((item) => compresses(item, settings) && (!sizeOf?.(item) || shrinks(sizeOf(item), item.file.size))),
  trim: (items) => items.every((item) => item.trim),
  mute: (items, { mute }) => mute,
  rotate: (items, { rotate }) => rotate !== 0,
  pitch: (items, { speed, semitones }) => speed !== 1 || semitones !== 0,
};

/** ¿Los ajustes hacen de verdad, en todos estos archivos, lo que promete la página? */
export const doesTask = (task, items, settings, sizeOf) => Boolean(DOES[task]?.(items, settings, sizeOf));

/** Texto del botón: la tarea de la página, si se va a hacer; si no, solo el formato en que se guarda. */
export function actionLabel(task, tool, items, settings, format, sizeOf) {
  return doesTask(task, items, settings, sizeOf) ? t.taskAction[task](items.length, tool, settings) : t.convertTo(items.length, format);
}
