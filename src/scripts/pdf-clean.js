// Un PDF unido o dividido conserva las anotaciones de sus páginas, y un visor podría ejecutar las que traen código.
import { PDFArray, PDFCatalog, PDFDict, PDFName, PDFPageLeaf, PDFPageTree, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from "@cantoo/pdf-lib";

const DANGEROUS_ACTIONS = new Set(["/JavaScript", "/Launch"]);
const ACTION = PDFName.of("A");
const ADDITIONAL_ACTIONS = PDFName.of("AA");
const ACTION_TYPE = PDFName.of("S");

/** Quita de la página las acciones que ejecutan código. Los enlaces normales se conservan. */
export function stripScripts(page) {
  page.node.delete(ADDITIONAL_ACTIONS);
  const annotations = page.node.Annots();
  for (let index = 0; index < (annotations?.size() ?? 0); index++) {
    const annotation = annotations.lookupMaybe(index, PDFDict);
    if (!annotation) continue;
    annotation.delete(ADDITIONAL_ACTIONS);
    if (runsCode(page.node.context, annotation.get(ACTION))) annotation.delete(ACTION);
  }
}

/** Una acción puede encadenar otras en Next: basta una que ejecute código para quitar la cadena entera. */
function runsCode(context, action, seen = new Set()) {
  const object = context.lookup(action);
  if (seen.has(object)) return false;
  seen.add(object);
  if (object instanceof PDFArray) return object.asArray().some((item) => runsCode(context, item, seen));
  if (!(object instanceof PDFDict)) return false;
  return DANGEROUS_ACTIONS.has(object.lookup(ACTION_TYPE)?.toString()) || runsCode(context, object.get(PDFName.of("Next")), seen);
}

const PARENT = PDFName.of("Parent");
const SUBTYPE = PDFName.of("Subtype");
const isDocumentTree = (object) => object instanceof PDFPageLeaf || object instanceof PDFPageTree || object instanceof PDFCatalog;

function annotationsOf(page) {
  const annotations = page.node.lookup(PDFName.of("Annots"));
  return annotations instanceof PDFArray ? annotations.asArray() : [];
}

/** Agrega una anotación y los campos de formulario de los que depende. */
function addWithParents(refs, entry, context) {
  while (entry && !refs.has(entry)) {
    const dict = context.lookup(entry);
    if (!(dict instanceof PDFDict) || isDocumentTree(dict)) return;
    if (entry instanceof PDFRef) refs.add(entry);
    entry = dict.get(PARENT);
  }
}

const reachable = new WeakMap(); // Por documento: páginas, campos y catálogo, que una referencia podría arrastrar.

function reachableRefs(source) {
  if (reachable.has(source)) return reachable.get(source);
  const { context } = source;
  const refs = new Set([context.trailerInfo.Root]);
  for (const [ref, object] of context.enumerateIndirectObjects()) if (object instanceof PDFPageLeaf) refs.add(ref);
  for (const page of source.getPages()) {
    for (const entry of annotationsOf(page)) {
      const dict = context.lookup(entry);
      if (dict instanceof PDFDict && (dict.has(PARENT) || dict.get(SUBTYPE) === PDFName.of("Widget"))) addWithParents(refs, entry, context);
    }
  }
  reachable.set(source, refs);
  return refs;
}

const streamNames = new WeakMap();

/** Un contenido, descomprimido. Falla si no se puede leer. */
function textOf(stream) {
  const { dict } = stream;
  const parms = dict.lookup(PDFName.of("DecodeParms"));
  const hasPredictor = (parms instanceof PDFArray ? parms.asArray().map((item) => dict.context.lookup(item)) : [parms]).some((item) => item?.has?.(PDFName.of("Predictor")));
  if (!(stream instanceof PDFRawStream) || hasPredictor) throw new Error("Codificación no admitida"); // pdf-lib no deshace el predictor, ni avisa.
  return new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode());
}

/** Nombres escritos en un contenido. */
function namesIn(stream) {
  if (streamNames.has(stream)) return streamNames.get(stream);
  const text = textOf(stream);
  // pdf-lib solo reconoce los códigos #2D en mayúsculas.
  const names = new Set([...text.matchAll(/\/([^\0\t\n\f\r ()<>[\]{}/%]+)/g)].map(([, name]) => PDFName.of(name.replace(/#[0-9a-f]{2}/gi, (hex) => hex.toUpperCase()))));
  streamNames.set(stream, names);
  return names;
}

const SHARED_LISTS = ["XObject", "Pattern", "ExtGState", "Properties"].map((name) => PDFName.of(name));
const FONT_DATA = new Set([PDFName.of("FontDescriptor"), PDFName.of("ToUnicode")]);

/**
 * Lo que usan estas páginas: sus listas de imágenes, los nombres escritos en sus contenidos y todos los objetos a los que llegan.
 * Un nombre cuenta como usado si aparece en cualquier contenido al que lleguen, aunque no sea de esa lista. Falla si un contenido no se puede leer.
 */
function usedBy(context, pages, keys = SHARED_LISTS) {
  const lists = new Set();
  const pending = [];
  for (const page of pages) {
    const resources = page.node.Resources();
    for (const key of keys) if (resources?.lookup(key) instanceof PDFDict) lists.add(resources.lookup(key));
    pending.push(resources, page.node.Contents(), ...annotationsOf(page).map((entry) => context.lookup(entry)?.get?.(PDFName.of("AP"))));
  }
  // Los nombres con letras especiales pueden escribirse de varias formas: cuentan como usados.
  const names = new Set([...lists].flatMap((list) => list.keys()).filter((name) => !/^[!-"$-~]+$/.test(name.asString())));
  for (const list of lists) for (const name of names) pending.push(list.get(name));
  const seen = new Set();
  while (pending.length) {
    const object = context.lookup(pending.pop());
    if (seen.has(object) || lists.has(object) || isDocumentTree(object)) continue;
    seen.add(object);
    if (object instanceof PDFArray) for (const item of object.asArray()) pending.push(item);
    const dict = object instanceof PDFStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) continue;
    for (const [key, value] of dict.entries()) if (!FONT_DATA.has(key)) pending.push(value);
    if (dict === object || dict.lookup(SUBTYPE) === PDFName.of("Image")) continue;
    for (const name of namesIn(object)) {
      if (names.has(name)) continue;
      names.add(name);
      for (const list of lists) pending.push(list.get(name));
    }
  }
  return { lists, names, seen };
}

/** Los contenidos e imágenes que dibujan estas páginas. Falla si alguno no se puede leer. */
export function drawnBy(source, indices) {
  const { context } = source;
  const pages = indices.map((index) => source.getPage(index));
  const contents = new Set(pages.flatMap((page) => page.node.Contents()?.asArray?.().map((entry) => context.lookup(entry)) ?? page.node.Contents()));
  // Lo demás son datos de fuentes o de color. Un contenido que solo guarda y repone el estado (q, Q) suele ser el mismo en todas las páginas.
  const draws = (stream) => (contents.has(stream) ? !/^[\sqQ]*$/.test(textOf(stream)) : stream.dict.has(SUBTYPE) || stream.dict.has(PDFName.of("PatternType")));
  return [...usedBy(context, pages).seen].filter((object) => object instanceof PDFStream && draws(object));
}

/** Muchos PDF comparten una sola lista de imágenes entre todas las páginas. Devuelve lo que sobra de ella: [lista, nombre, valor]. */
function unusedResources(context, pages, fonts) {
  try {
    const { lists, names } = usedBy(context, pages, fonts ? [...SHARED_LISTS, PDFName.of("Font")] : SHARED_LISTS);
    return [...lists].flatMap((list) => list.entries().filter(([name]) => !names.has(name)).map(([name, value]) => [list, name, value]));
  } catch (err) {
    console.warn("Contenido ilegible: se conservan todas las imágenes de la página.", err);
    return [];
  }
}

/** Un destino por estructura (SD) arrastra el árbol de etiquetas, que guarda texto de todo el documento. */
function dropStructureDestinations(context, action, seen = new Set()) {
  const object = context.lookup(action);
  if (seen.has(object)) return;
  seen.add(object);
  if (object instanceof PDFArray) for (const item of object.asArray()) dropStructureDestinations(context, item, seen);
  if (!(object instanceof PDFDict)) return;
  object.delete(PDFName.of("SD"));
  dropStructureDestinations(context, object.get(PDFName.of("Next")), seen);
}

/**
 * Al copiar una página, pdf-lib sigue todas sus referencias: un enlace, un campo de formulario, una firma o una lista de
 * imágenes compartida meterían en el archivo nuevo las páginas que el usuario quitó, sin que se vean.
 * Las esconde del original y devuelve la función que las repone. Con `fonts`, también las fuentes que estas páginas no usan.
 */
export function hideOtherPages(source, indices, { fonts = false } = {}) {
  const { context } = source;
  const pages = source.getPages();
  const kept = new Set(indices.map((index) => pages[index]));
  if (pages.every((page) => kept.has(page))) return () => {};

  const needed = new Set();
  for (const page of kept) {
    needed.add(page.ref);
    for (const key of ["PieceInfo", "DPart"]) page.node.delete(PDFName.of(key)); // Datos de otros programas, no se ven.
    for (const entry of annotationsOf(page)) {
      addWithParents(needed, entry, context);
      dropStructureDestinations(context, context.lookup(entry)?.get?.(ACTION));
    }
  }
  const hidden = new Set([...reachableRefs(source)].filter((ref) => !needed.has(ref)));
  for (const ref of needed) {
    const kids = context.lookup(ref)?.lookup?.(PDFName.of("Kids"));
    if (kids instanceof PDFArray) for (const kid of kids.asArray()) if (kid instanceof PDFRef && !needed.has(kid)) hidden.add(kid);
  }

  const unused = unusedResources(context, kept, fonts);
  const objects = [...hidden].map((ref) => [ref, context.lookup(ref)]);
  for (const [list, name] of unused) list.delete(name);
  for (const ref of hidden) context.delete(ref);
  return () => {
    for (const [list, name, value] of unused) list.set(name, value);
    for (const [ref, object] of objects) if (object) context.assign(ref, object);
  };
}
