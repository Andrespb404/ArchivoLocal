// Un PDF unido o dividido conserva las anotaciones de sus páginas, y un visor podría ejecutar las que traen código.
import { PDFArray, PDFCatalog, PDFDict, PDFName, PDFPageLeaf, PDFPageTree, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from "@cantoo/pdf-lib";
import { Unzlib } from "fflate";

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
const RESOURCES = PDFName.of("Resources");
const APPEARANCE = PDFName.of("AP");
const isDocumentTree = (object) => object instanceof PDFPageLeaf || object instanceof PDFPageTree || object instanceof PDFCatalog;

function annotationsOf(page) {
  const annotations = page.node.lookup(PDFName.of("Annots"));
  return annotations instanceof PDFArray ? annotations.asArray() : [];
}

const reachable = new WeakMap(); // Por documento: páginas, anotaciones, campos y catálogos, que una referencia podría arrastrar.

function reachableRefs(source) {
  if (reachable.has(source)) return reachable.get(source);
  const { context } = source;
  const refs = new Set([context.trailerInfo.Root]);
  for (const [ref, object] of context.enumerateIndirectObjects()) if (object instanceof PDFPageLeaf || object instanceof PDFCatalog) refs.add(ref); // Al unir PDF firmados quedan catálogos de más.
  for (let entry of source.getPages().flatMap(annotationsOf)) {
    // Una anotación y los campos de formulario de los que depende.
    while (entry && !refs.has(entry)) {
      const dict = context.lookup(entry);
      if (!(dict instanceof PDFDict) || isDocumentTree(dict)) break;
      if (entry instanceof PDFRef) refs.add(entry);
      entry = dict.get(PARENT);
    }
  }
  reachable.set(source, refs);
  return refs;
}

const streamNames = new WeakMap();
const BYTES = new TextDecoder("x-user-defined"); // Deja cada byte en los 8 bits bajos; "latin1" cambia los de 80 a 9F, y arrayAsString de pdf-lib agota la memoria con un plano denso.
const single = (value) => (value instanceof PDFArray && value.size() === 1 ? value.lookup(0) : value);

/** Lee un contenido. Si está cortado, hasta donde alcance: así lo dibujan los visores. */
function decode(stream) {
  try {
    return decodePDFRawStream(stream).decode();
  } catch (err) {
    if (single(stream.dict.lookup(PDFName.of("Filter"))) !== PDFName.of("FlateDecode")) throw err;
    let readable;
    new Unzlib((part) => (readable = part)).push(stream.getContents());
    return readable;
  }
}

/** Nombres escritos en un contenido. Falla si no se puede leer. */
function namesIn(stream) {
  if (streamNames.has(stream)) return streamNames.get(stream);
  const { dict } = stream;
  const parms = dict.lookup(PDFName.of("DecodeParms"));
  const hasPredictor = dict.has(PDFName.of("Filter")) && (parms instanceof PDFArray ? parms.asArray().map((item) => dict.context.lookup(item)) : [parms]).some((item) => Number(item?.lookup?.(PDFName.of("Predictor")) ?? 1) > 1);
  if (!(stream instanceof PDFRawStream) || hasPredictor) throw new Error("Codificación no admitida"); // pdf-lib no deshace el predictor, ni avisa.
  const names = new Set();
  for (const [, name] of BYTES.decode(decode(stream)).matchAll(/\/([^\0\t\n\f\r ()<>[\]{}/%]*)/g)) {
    const bytes = name.replace(/[^\0-\x7f]/g, (char) => String.fromCharCode(char.charCodeAt(0) & 255));
    names.add(bytes.replace(/#([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
  }
  streamNames.set(stream, names);
  return names;
}

const LISTS = ["XObject", "Font", "Pattern", "Shading", "ColorSpace", "ExtGState", "Properties"].map((name) => PDFName.of(name));
const UNNAMED = ["DefaultGray", "DefaultRGB", "DefaultCMYK"]; // Se aplican sin que el contenido los nombre.
const TYPES = new Set([PDFName.of("Type"), SUBTYPE]);

const isType3 = (dict) => dict.lookup(SUBTYPE) === PDFName.of("Type3");
const isDrawing = (object) => object instanceof PDFStream && (object.dict.has(RESOURCES) || object.dict.lookup(SUBTYPE) === PDFName.of("Form") || (["PatternType", "BBox"].some((key) => object.dict.has(PDFName.of(key))) && !object.dict.has(PDFName.of("ShadingType"))));

const borrowed = new WeakMap(); // Lo que cada uno pide a quien lo llama no depende de qué páginas se copien: basta una vez.

/**
 * Deja en los recursos de una página, un dibujo o una fuente Type3 solo lo que nombra su contenido: muchos PDF comparten
 * una sola lista entre todas las páginas. Ante la duda, un nombre cuenta como usado. Devuelve los nombres que no están en sus recursos: los visores los buscan en los de quien lo llama.
 */
function trimOwner(context, owner) {
  if (borrowed.has(owner)) return borrowed.get(owner);
  const missing = new Set();
  borrowed.set(owner, missing);
  const dict = owner instanceof PDFStream ? owner.dict : owner;
  const resources = context.lookup(owner instanceof PDFPageLeaf ? owner.getInheritableAttribute(RESOURCES) : dict.get(RESOURCES)); // Puede no ser un diccionario.
  const lists = LISTS.map((key) => [key, resources?.lookup?.(key)]).filter(([, list]) => list instanceof PDFDict);
  const values = lists.flatMap(([, list]) => list.entries().map(([name, value]) => [name.decodeText(), value]));
  const names = new Set();
  const seen = new Set();

  const use = (name) => {
    if (names.has(name)) return;
    names.add(name);
    const found = values.filter(([other]) => other === name);
    if (!found.length) missing.add(name);
    for (const [, value] of found) visit(value);
  };
  const read = (value) => {
    const stream = context.lookup(value);
    if (stream instanceof PDFArray) return stream.asArray().forEach(read);
    if (!(stream instanceof PDFStream)) return;
    if (stream.dict.lookup(RESOURCES) instanceof PDFDict) trimOwner(context, stream); // pdf.js los suma a los de la página.
    try {
      namesIn(stream).forEach(use);
    } catch (err) {
      console.warn("Contenido ilegible: se conservan todos sus recursos.", err);
      for (const [name] of values) use(name);
    }
  };
  const readDrawing = (object) => (object instanceof PDFStream ? read(object) : object.lookup(PDFName.of("CharProcs"))?.values?.().forEach(read));
  const visit = (value) => {
    const object = context.lookup(value);
    if (object instanceof PDFName) return use(object.decodeText()); // Una imagen puede llamar por su nombre a un color de la lista.
    if (seen.has(object) || isDocumentTree(object)) return;
    seen.add(object);
    if (object instanceof PDFArray) return object.asArray().forEach(visit);
    const entries = object instanceof PDFStream ? object.dict : object;
    if (!(entries instanceof PDFDict)) return;
    const draws = isDrawing(object) || isType3(entries);
    if (draws && entries.lookup(RESOURCES) instanceof PDFDict) return trimOwner(context, object).forEach(use);
    if (draws) readDrawing(object); // Sin recursos propios usa los de quien lo llama.
    if (entries.lookup(PDFName.of("Type")) === PDFName.of("Font")) return;
    for (const [key, item] of entries.entries()) if (!TYPES.has(key)) visit(item);
  };

  UNNAMED.forEach(use);
  if (owner instanceof PDFPageLeaf) {
    read(owner.get(PDFName.of("Contents")));
    for (const entry of annotationsOf({ node: owner })) {
      const annotation = context.lookup(entry);
      if (!(annotation instanceof PDFDict)) continue;
      for (const key of [APPEARANCE, PDFName.of("RO"), PDFName.of("MK")]) visit(annotation.get(key)); // MK trae los iconos de un botón.
      visit(annotation.lookup(PDFName.of("Popup"))?.get?.(APPEARANCE)); // El resto lleva a otras notas.
    }
  } else {
    readDrawing(owner);
  }
  visit(dict.get(PDFName.of("Group")));

  if (resources instanceof PDFDict) {
    const own = context.obj({});
    for (const [key, list] of lists) {
      const used = context.obj({});
      for (const [name, value] of list.entries()) if (names.has(name.decodeText())) used.set(name, value);
      own.set(key, used);
    }
    dict.set(RESOURCES, own);
  }
  return missing;
}

/** Un destino puede ser una etiqueta o un artículo, que guardan texto de todo el documento. Aquí solo valen las páginas. */
function dropOtherDestinations(context, holder, seen = new Set()) {
  const object = context.lookup(holder);
  if (seen.has(object)) return;
  seen.add(object);
  if (object instanceof PDFArray) for (const item of object.asArray()) dropOtherDestinations(context, item, seen);
  if (!(object instanceof PDFDict)) return;
  for (const key of ["SD", "B"]) object.delete(PDFName.of(key));
  for (const key of ["D", "Dest"].map((name) => PDFName.of(name))) {
    const destination = object.lookup(key);
    const target = destination instanceof PDFArray ? context.lookup(destination.get(0)) : destination;
    if (target instanceof PDFDict && !(target instanceof PDFPageLeaf)) object.delete(key);
  }
  for (const key of [ACTION, PDFName.of("Next")]) dropOtherDestinations(context, object.get(key), seen);
}

const [FIELD_TYPE, VALUE, DEFAULT_VALUE, OPTIONS] = ["FT", "V", "DV", "Opt"].map((name) => PDFName.of(name));
const FIELD_KEYS = ["T", "FT", "Ff", "DA", "Q", "MaxLen"].map((name) => PDFName.of(name));

/** Si el recuadro de un campo no se ve ni en pantalla ni impreso: marcado como oculto, o sin tamaño. */
function isInvisible(widget) {
  const flags = Number(widget.lookup(PDFName.of("F")) ?? 0);
  const rect = widget.lookup(PDFName.of("Rect"));
  const [hidden, print, noView] = [2, 4, 32];
  return Boolean(flags & hidden) || (flags & (noView | print)) === noView || (rect instanceof PDFArray && [0, 1].some((side) => String(rect.get(side)) === String(rect.get(side + 2))));
}

/** El campo del que depende un recuadro lleva a los de otras páginas. Lo cambia por una copia con lo que los visores usan para dibujar este. */
function detachField(context, widget) {
  const parents = [];
  for (let parent = widget.lookup(PARENT); parent instanceof PDFDict && !parents.includes(parent); parent = parent.lookup(PARENT)) parents.push(parent);
  const fields = [widget, ...parents];
  const type = fields.find((field) => field.has(FIELD_TYPE))?.lookup(FIELD_TYPE);
  const written = (type === PDFName.of("Tx") || type === PDFName.of("Ch")) && !isInvisible(widget);
  const value = fields.some((field) => field.has(VALUE)) ? VALUE : DEFAULT_VALUE;
  // El valor de un texto o una lista es el que se ve aquí. El de unos botones puede ser la opción marcada en otra página: solo vale si es una de este.
  const normal = widget.lookup(APPEARANCE)?.lookup?.(PDFName.of("N"));
  const states = [widget.lookup(PDFName.of("AS")), ...(normal instanceof PDFDict ? normal.keys() : [])].map((state) => state?.decodeText?.());
  const isShown = (text) => written || (text !== undefined && states.includes(text));
  let child = widget;
  for (const parent of parents) {
    const copy = context.obj({});
    for (const key of written ? [...FIELD_KEYS, OPTIONS] : FIELD_KEYS) if (parent.has(key)) copy.set(key, parent.get(key));
    if (parent.has(value) && isShown(parent.lookup(value)?.decodeText?.())) copy.set(value, parent.get(value));
    // Sin valor, algunos visores la dan por no firmada y no la dibujan. Los datos del firmante no hacen falta.
    if (type === PDFName.of("Sig") && parent.lookup(VALUE) instanceof PDFDict) copy.set(VALUE, context.obj({ Type: "Sig" }));
    child.set(PARENT, context.register(copy));
    child = copy;
  }
}

// Lo demás son datos del documento o de otros programas: etiquetas, artículos, miniaturas, archivos. No se ve en la página.
const PAGE_KEYS = new Set(["Type", "Parent", "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rotate", "UserUnit", "Resources", "Contents", "Group", "Annots", "VP", "Trans", "Dur"].map((name) => PDFName.of(name)));

/**
 * Al copiar una página, pdf-lib sigue todas sus referencias: un enlace, un campo de formulario, una respuesta a una nota o
 * una lista de imágenes compartida meterían en el archivo nuevo lo de las páginas que el usuario quitó, sin que se vea.
 * Las esconde del original y devuelve la función que las repone.
 * shortcut: queda lo que la propia página dibuja fuera de su borde, las letras de una fuente compartida, el video o el campo de
 * otra página que lleve dentro un botón de esta, y un recurso ajeno que se llame como una etiqueta o un trozo de texto de esta.
 * Para datos delicados está Censurar. Se pierde lo que un dibujo toma de quien lo llama si faltan recursos en más de un nivel,
 * no se puede leer o el nombre ya es de otro tipo de recurso: solo pasa en PDF mal formados; buscar por tipo lo arreglaría.
 */
export function hideOtherPages(source, indices) {
  const { context } = source;
  const pages = source.getPages();
  const kept = new Set(indices.map((index) => pages[index]));
  if (pages.every((page) => kept.has(page))) return () => {};

  const hidden = new Set(reachableRefs(source)); // Antes de soltar los campos.
  for (const page of kept) {
    hidden.delete(page.ref);
    for (const key of page.node.keys()) if (!PAGE_KEYS.has(key)) page.node.delete(key);
    for (const entry of annotationsOf(page)) {
      const annotation = context.lookup(entry);
      if (!(annotation instanceof PDFDict) || isDocumentTree(annotation)) continue;
      hidden.delete(entry);
      dropOtherDestinations(context, annotation);
      if (annotation.lookup(SUBTYPE) === PDFName.of("Widget")) detachField(context, annotation);
    }
    trimOwner(context, page.node);
  }

  const objects = [...hidden].map((ref) => [ref, context.lookup(ref)]);
  for (const ref of hidden) context.delete(ref);
  return () => {
    for (const [ref, object] of objects) if (object) context.assign(ref, object);
  };
}
