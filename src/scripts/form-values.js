// Lo que hay que corregirle a pdf.js al leer y guardar los campos de un formulario. Sin documento, para poder probarlo en Node.

/** ¿Se puede guardar lo que se ponga en el campo? pdf.js no guarda las contraseñas, o las deja a la vista. De un botón de opción sin dibujo no se sabe qué opción es: su valor es null. */
export const isFillable = ({ password, radioButton, buttonValue, exportValues }) => !password && exportValues !== null && !(radioButton && buttonValue === null);

/** Corrige lo que pdf.js haría mal con un campo al ponerlo en la página, o al volver a ella después de escribir. */
export function prepareField(field, { storage, boxes, computed }) {
  // Un botón se ve, pero no hace nada: enviaría o borraría el formulario.
  if (field.pushButton) return { ...field, url: null, action: null, attachment: null, setOCGState: null, dest: null, resetForm: null };
  if (!isFillable(field)) return { ...field, readOnly: true };
  const ready = { ...field };
  if (storage.has(field.id)) ready.textContent = null; // pdf.js prefiere el texto que traía el archivo a lo que se acaba de escribir.
  const [value] = field.combo ? field.fieldValue : [];
  // Una lista puede guardar una respuesta que no está entre sus opciones.
  if (value && !field.options.some(({ exportValue }) => exportValue === value)) ready.options = [{ exportValue: value, displayValue: value }, ...field.options];
  if (field.readOnly && computed.includes(field.id)) {
    boxes.delete(field.id); // Aquí nadie calcula ese total: se debe poder escribir.
    Object.assign(ready, { readOnly: false, hasOwnCanvas: false });
  }
  return ready;
}

/** Valores que el formulario propone y que pdf.js muestra como si ya estuvieran escritos: se guardan para que el archivo diga lo que se vio. */
async function proposedValues(fields, unanswered) {
  const proposed = fields.filter((field) => isFillable(field) && !field.hidden && field.value && field.value !== "Off" && field.value === field.defaultValue && !(field.numItems > 1));
  if (!proposed.length) return [];
  // pdf.js no distingue una propuesta de una respuesta igual a ella. Esa ya está dibujada, quizá con formato ($1,500.00), y no se debe tocar.
  const missing = new Set(await unanswered(proposed.map(({ id }) => id)));
  // Con `rotation`, pdf.js escribe el valor aunque le parezca que no cambió.
  return proposed.filter(({ id }) => missing.has(id)).map(({ id, type, value, exportValues, rotation }) => [id, { value: ["checkbox", "radiobutton"].includes(type) ? exportValues === value : value, rotation }]);
}

/** Lo escrito en `values`, guardado en el PDF con pdf.js, que abre `open`. `unanswered(ids)` dice qué campos no tienen respuesta en el archivo. Devuelve también los ids de los campos guardados. */
export async function saveValues(file, values, { open, unanswered }) {
  let pdf = await open(file);
  const write = async (entries) => {
    for (const [id, entry] of entries) pdf.annotationStorage.setValue(id, { ...entry });
    return new File([await pdf.saveDocument()], file.name, { type: "application/pdf" });
  };
  try {
    const groups = [...((await pdf.getFieldObjects())?.values() ?? [])].map((group) => group.filter(({ page }) => page >= 0));
    const all = new Map([...(await proposedValues(groups.flat(), unanswered)), ...values]);
    // Al cambiar de una casilla a otra de la misma pregunta, pdf.js guarda solo la primera escritura, la que desmarca: la respuesta quedaría vacía. Se desmarca antes, aparte.
    const has = (value) => ({ id, type }) => type === "checkbox" && all.get(id)?.value === value;
    const cleared = groups.filter((group) => group.some(has(true))).flatMap((group) => group.filter(has(false)));
    if (cleared.length) {
      const first = await write(cleared.map(({ id }) => [id, all.get(id)]));
      await pdf.loadingTask.destroy();
      pdf = await open(first);
    }
    return { filled: await write(all), written: [...all.keys()] };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
