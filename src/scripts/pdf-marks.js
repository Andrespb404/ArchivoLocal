// Editor de firmas, textos y recuadros para censurar: el lienzo para firmar, y los elementos que se mueven sobre la página.
// Cada archivo tiene los suyos en `saved` (medidas en marks.js); lo que hay en la página se vuelve a crear desde ahí.
import { COLORS, LINE_HEIGHT, fitsStandardFont, inkBox, inside, letterSize } from "./marks.js";
import { countStep } from "./counter.js";
import { t } from "./messages.js";
import { $, setText, showToast } from "./shared-ui.js";
import { createPad } from "./sign-pad.js";

const MAX_IMAGE_SIDE = 1200;
const SIGN_WIDTH = 0.34;
const STEP = 0.01;
const MAX_TEXT_IMAGE = 4000;
const MIN_BOX = 0.012; // Más o menos una línea de texto en una hoja A4
const NEW_BOX = { width: 0.25, height: 0.025 };

const textInput = $("markText");
const sizeInput = $("markSize");
const colorRadios = [...document.querySelectorAll('input[name="markColor"]')];
const kindButtons = [...document.querySelectorAll("[data-mark-kind]")];
const boxWidth = $("boxWidth");
const boxHeight = $("boxHeight");
const layer = document.createElement("div");
layer.className = "marks";

let open = null; // { item, page, covering }: lo que está a la vista. Con `covering` se ponen recuadros: las firmas y los textos se ven, pero no se tocan.
let selected = null;
let kind = "sign";
let onChange = () => {};

// Por archivo y no por fila: al pasar por "Imagen a PDF" la fila se crea de nuevo.
const saved = new WeakMap();
export const marksOf = ({ file }) => saved.get(file) ?? [];
/** ¿Tiene algo que poner en el PDF? Un texto vacío no cuenta. */
export const hasMarks = (item) => marksOf(item).some(({ kind, text }) => kind === "sign" || (kind === "text" && text.trim()));
const isBox = (mark) => mark.kind === "redact";
/** Los recuadros para censurar. No son una marca más: lo que tapan se borra, y eso lo hace redactPdf. */
export const boxesOf = (item) => marksOf(item).filter(isBox);
const nodeOf = (mark) => [...layer.children].find((node) => node.mark === mark);

// ==================== ELEMENTOS SOBRE LA PÁGINA ====================
function place(mark) {
  const node = nodeOf(mark);
  node.style.setProperty("--x", mark.x);
  node.style.setProperty("--y", mark.y);
  if (mark.width) node.style.setProperty("--w", mark.width);
  if (isBox(mark)) node.style.setProperty("--h", mark.height);
  if (mark.kind === "text") {
    node.style.setProperty("--size", mark.size);
    node.dataset.color = mark.color;
    node.firstChild.textContent = mark.text || t.marks.placeholder;
    node.classList.toggle("is-empty", !mark.text);
  }
  node.setAttribute("aria-label", mark.kind === "text" ? t.marks.text(mark.text) : t.marks[mark.kind]);
}

/** Corrige lo que se salió de la página al mover, agrandar o escribir. */
function keepInside(mark) {
  const page = layer.getBoundingClientRect();
  const box = nodeOf(mark).getBoundingClientRect();
  if (!page.width) return;
  mark.x = inside(mark.x, box.width / page.width);
  mark.y = inside(mark.y, box.height / page.height);
  place(mark);
}

function createNode(mark) {
  const node = document.createElement("div");
  node.className = `mark mark-${mark.kind}`;
  node.classList.toggle("is-photo", Boolean(mark.photo));
  node.mark = mark;
  node.tabIndex = 0;
  node.setAttribute("role", "button");
  node.setAttribute("aria-describedby", isBox(mark) ? "boxHelp" : "markHelp");
  node.inert = isBox(mark) !== open.covering;
  const content = document.createElement(mark.kind === "sign" ? "canvas" : "span");
  if (mark.kind === "sign") {
    content.width = mark.image.width;
    content.height = mark.image.height;
    content.getContext("2d").drawImage(mark.image, 0, 0);
  }
  if (!isBox(mark)) node.append(content);
  if (mark.kind !== "text") {
    const grip = document.createElement("span");
    grip.className = "mark-grip";
    node.append(grip);
  }
  layer.append(node);
  place(mark);
}

function select(mark) {
  // Un texto que quedó vacío no se ve ni se guarda: se quita al dejarlo.
  if (selected && selected !== mark && selected.kind === "text" && !selected.text) drop(selected);
  selected = mark;
  for (const node of layer.children) node.classList.toggle("is-on", node.mark === mark);
  if (open?.covering) {
    $("boxFields").hidden = !mark;
    if (mark) [boxWidth.value, boxHeight.value] = [mark.width * 100, mark.height * 100];
    return;
  }
  if (mark) showKind(mark.kind);
  $("markSizeField").hidden = !mark && kind === "sign";
  $("btnMarkRemove").hidden = !mark;
  if (mark?.kind === "sign") sizeInput.value = Math.round(mark.width * 100);
  if (mark?.kind === "text") {
    sizeInput.value = Math.round((mark.size / letterSize(1)) * 2);
    colorRadios.find((radio) => radio.value === mark.color).checked = true;
  }
  if (kind === "text") textInput.value = mark?.text ?? "";
}

function add(mark, chosen = true) {
  saved.set(open.item.file, [...marksOf(open.item), mark]);
  createNode(mark);
  keepInside(mark);
  if (chosen) select(mark);
  onChange();
}

function drop(mark) {
  nodeOf(mark)?.remove();
  saved.set(open.item.file, marksOf(open.item).filter((other) => other !== mark));
  if (selected === mark) {
    selected = null;
    select(null);
  }
  onChange();
}

function remove(mark) {
  drop(mark);
  setText($(open.covering ? "boxStatus" : "markStatus"), t.marks.removed);
  (open.covering ? $("btnBoxAdd") : kindButtons.find((button) => button.dataset.markKind === kind)).focus();
}

// ==================== RECUADROS ====================
function resizeBox(mark, width, height) {
  mark.width = Math.min(1 - mark.x, Math.max(MIN_BOX, width));
  mark.height = Math.min(1 - mark.y, Math.max(MIN_BOX, height));
  [boxWidth.value, boxHeight.value] = [mark.width * 100, mark.height * 100];
  place(mark);
}

/** Un recuadro del tamaño de una línea, con su centro en ese punto. */
function addBox(x, y) {
  add({ kind: "redact", page: open.page, ...NEW_BOX, x: x - NEW_BOX.width / 2, y: y - NEW_BOX.height / 2 });
  setText($("boxStatus"), t.marks.boxAdded(open.page));
}

/** Se dibuja arrastrando sobre la página. Un toque sin arrastrar pone uno, salvo que solo sirviera para soltar el elegido. */
function drawBox(event) {
  const page = layer.getBoundingClientRect();
  const at = ({ clientX, clientY }) => [inside((clientX - page.left) / page.width, 0), inside((clientY - page.top) / page.height, 0)];
  const [fromX, fromY] = at(event);
  const wasFree = !selected;
  let mark = null;
  select(null);
  layer.setPointerCapture(event.pointerId);
  layer.onpointermove = (move) => {
    const [x, y] = at(move);
    const box = { x: Math.min(x, fromX), y: Math.min(y, fromY), width: Math.abs(x - fromX), height: Math.abs(y - fromY) };
    if (mark) place(Object.assign(mark, box));
    else if (Math.max(box.width, box.height) >= MIN_BOX) add((mark = { kind: "redact", page: open.page, ...box }));
  };
  layer.onlostpointercapture = () => {
    layer.onpointermove = layer.onlostpointercapture = null;
    if (mark) {
      // Quien pasa el mouse sobre una línea, como con un marcador, quiere tapar la línea entera.
      const missing = Math.max(0, MIN_BOX * 1.5 - mark.height);
      mark.y -= missing / 2;
      mark.height += missing;
      mark.width = Math.max(MIN_BOX, mark.width);
      place(mark);
      keepInside(mark);
      select(mark);
      setText($("boxStatus"), t.marks.boxAdded(open.page));
      onChange();
    } else if (wasFree) addBox(fromX, fromY);
  };
}

$("btnBoxAdd").addEventListener("click", () => {
  addBox(0.5, 0.2 + (boxesOf(open.item).length % 20) * 0.03); // Varios seguidos no deben quedar encimados.
  nodeOf(selected).focus({ preventScroll: true });
  layer.scrollIntoView({ block: "nearest" });
});
$("btnBoxRemove").addEventListener("click", () => selected && remove(selected));
for (const input of [boxWidth, boxHeight]) {
  input.addEventListener("input", () => {
    if (!selected) return;
    // El otro lado sale del recuadro: el control lo redondea, y podría destapar un borde.
    resizeBox(selected, input === boxWidth ? input.valueAsNumber / 100 : selected.width, input === boxHeight ? input.valueAsNumber / 100 : selected.height);
    onChange();
  });
}

const newText = (text) => ({
  kind: "text",
  page: open.page,
  text,
  x: 0.36,
  y: 0.35 + (marksOf(open.item).length % 10) * 0.04, // Varios seguidos no deben quedar encimados.
  size: letterSize(sizeInput.valueAsNumber / 2),
  color: colorRadios.find((radio) => radio.checked).value,
});

layer.addEventListener("pointerdown", (event) => {
  const node = event.target.closest(".mark");
  if (event.button || layer.onpointermove) return; // Con un recuadro a medio dibujar, otro dedo no empieza nada.
  if (!node) return open.covering ? drawBox(event) : select(null);
  event.preventDefault(); // Arrastrar no debe seleccionar texto ni desplazar la página.
  const { mark } = node;
  select(mark);
  node.focus({ preventScroll: true });
  const page = layer.getBoundingClientRect();
  const from = { px: event.clientX, py: event.clientY, x: mark.x, y: mark.y, width: mark.width, height: mark.height };
  const resizing = event.target.classList.contains("mark-grip");
  node.setPointerCapture(event.pointerId);
  node.onpointermove = (move) => {
    const dx = (move.clientX - from.px) / page.width;
    const dy = (move.clientY - from.py) / page.height;
    if (resizing && isBox(mark)) resizeBox(mark, from.width + dx, from.height + dy);
    else if (resizing) resize(mark, from.width + dx);
    else {
      mark.x = from.x + dx;
      mark.y = from.y + dy;
      keepInside(mark);
    }
  };
  node.onlostpointercapture = () => {
    node.onpointermove = null;
    onChange();
  };
});

layer.addEventListener("keydown", (event) => {
  const { mark } = event.target;
  if (!mark) return;
  const move = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] }[event.key];
  if (move && event.shiftKey && isBox(mark)) {
    resizeBox(mark, mark.width + move[0], mark.height + move[1]);
    onChange();
  } else if (move) {
    mark.x += move[0];
    mark.y += move[1];
    keepInside(mark);
    onChange();
  } else if (event.key === "Delete" || event.key === "Backspace") remove(mark);
  else if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
});
layer.addEventListener("focusin", (event) => event.target.mark && event.target.mark !== selected && select(event.target.mark));

function resize(mark, value) {
  if (mark.kind === "sign") mark.width = Math.min(0.9, Math.max(0.05, value));
  else mark.size = value;
  if (mark.kind === "sign") sizeInput.value = Math.round(mark.width * 100);
  place(mark);
  keepInside(mark);
}

// ==================== PANEL ====================
function showKind(next) {
  kind = next;
  for (const button of kindButtons) button.setAttribute("aria-pressed", String(button.dataset.markKind === kind));
  $("signFields").hidden = kind !== "sign";
  $("textFields").hidden = kind !== "text";
  $("markSizeField").hidden = kind === "sign";
  // La firma se mide en % del ancho de la página; la letra, en medios puntos.
  [sizeInput.min, sizeInput.max] = kind === "sign" ? [5, 90] : [12, 96];
  if (kind === "text") sizeInput.value = 28;
}

for (const button of kindButtons) {
  button.addEventListener("click", () => {
    const wanted = button.dataset.markKind;
    select(null);
    showKind(wanted === "date" ? "text" : wanted);
    if (wanted === "date") add(newText(new Date().toLocaleDateString(t.locale)));
    if (kind === "text") textInput.focus();
  });
}

textInput.addEventListener("input", () => {
  const text = textInput.value.replaceAll("\t", " "); // El PDF no tiene tabulaciones: en pantalla debe verse igual.
  if (!selected) return text && add(newText(text));
  selected.text = text;
  place(selected);
  keepInside(selected);
  onChange();
});
sizeInput.addEventListener("input", () => {
  if (!selected) return;
  resize(selected, selected.kind === "sign" ? sizeInput.valueAsNumber / 100 : letterSize(sizeInput.valueAsNumber / 2));
  onChange();
});
for (const radio of colorRadios) {
  radio.addEventListener("change", () => {
    if (selected?.kind !== "text") return;
    selected.color = radio.value;
    place(selected);
    onChange();
  });
}
$("btnMarkRemove").addEventListener("click", () => selected && remove(selected));

// ==================== FIRMA ====================
const pad = createPad($("signPad"), (hasInk) => {
  $("signPadHint").hidden = hasInk;
  $("btnSignUse").disabled = $("btnSignClear").disabled = !hasInk;
});
$("btnSignClear").addEventListener("click", () => {
  pad.clear();
  $("btnSignImage").focus(); // El botón usado se desactiva.
});

function addSignature(source, { x = 0, y = 0, width = source.width, height = source.height } = {}, chosen = true) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
  const image = document.createElement("canvas");
  image.width = Math.max(1, Math.round(width * scale));
  image.height = Math.max(1, Math.round(height * scale));
  const context = image.getContext("2d");
  context.drawImage(source, x, y, width, height, 0, 0, image.width, image.height);
  // Sin nada transparente es la foto de un papel. Una firma dibujada o un logo sin fondo se ponen tal cual: multiplicados, uno claro no se vería sobre una página oscura.
  const photo = context.getImageData(0, 0, image.width, image.height).data.every((value, index) => index % 4 < 3 || value === 255);
  const page = layer.getBoundingClientRect();
  // Una imagen alta no debe tapar media página.
  const share = Math.min(SIGN_WIDTH, (0.3 * page.height * image.width) / (image.height * page.width));
  const { page: number } = open;
  add({ kind: "sign", page: number, image, photo, x: 0.33, y: 0.62, width: share }, chosen);
  if (!chosen) return showToast(t.marks.added(number));
  setText($("markStatus"), t.marks.added(number));
  nodeOf(selected).focus({ preventScroll: true });
  layer.scrollIntoView({ block: "nearest" });
}

/** Pone lo dibujado en ese lienzo, sin el espacio vacío de alrededor. */
function addDrawing(canvas, chosen) {
  const { width, height } = canvas;
  const box = inkBox(canvas.getContext("2d").getImageData(0, 0, width, height).data, width, height);
  if (box) addSignature(canvas, box, chosen);
}

$("btnSignUse").addEventListener("click", () => addDrawing($("signPad")));
$("btnSignImage").addEventListener("click", () => $("signFile").click());
$("signFile").addEventListener("change", async () => {
  const [file] = $("signFile").files;
  $("signFile").value = "";
  if (!file) return;
  try {
    const bitmap = await createImageBitmap(file);
    if (open) addSignature(bitmap);
    bitmap.close();
  } catch (err) {
    console.warn(err);
    showToast(t.imageUnreadable, "error");
  }
});

// ==================== FIRMAR CON EL TELÉFONO ====================
let waiting = null; // El AbortController de la espera, o null si lo que llegue ya no tiene dónde ponerse
let arrived = null; // La firma del teléfono, hasta que haya una página donde ponerla: puede llegar mientras se pasa de una a otra.

function placeArrived() {
  if (!arrived || !open || open.covering) return;
  const drawing = arrived;
  arrived = null;
  // Si se está escribiendo o moviendo algo, las teclas siguientes no deben caer en la firma.
  addDrawing(drawing, !document.activeElement?.closest("input, textarea, .mark"));
}

function showPhone(shown) {
  $("signHere").hidden = shown;
  $("signPhone").hidden = !shown;
  $("phoneCode").hidden = true;
  setText($("phoneWait"), "");
}

$("btnSignPhone").addEventListener("click", async () => {
  const mine = (waiting = new AbortController());
  showPhone(true);
  $("btnPhoneCancel").focus({ preventScroll: true });
  const ready = () => {
    $("phoneCode").hidden = false;
    $("phoneCode").scrollIntoView({ block: "nearest" });
    setText($("phoneWait"), $("phoneWait").dataset.ready);
  };
  let drawing = null;
  let problem = t.marks.phoneExpired;
  try {
    const { receiveSignature } = await import("./sign-phone.js");
    drawing = await receiveSignature($("phoneCode"), $("signPhone").dataset.path, mine.signal, ready);
  } catch (err) {
    console.warn(err);
    problem = t.marks.phoneFailed;
  }
  if (!mine.signal.aborted) {
    const hadFocus = $("signPhone").contains(document.activeElement);
    showPhone(false);
    if (!drawing) {
      showToast(problem, "error");
      if (hadFocus) $("btnSignPhone").focus({ preventScroll: true });
    }
  }
  if (!drawing) return;
  countStep("use", "phone");
  if (waiting !== mine) return showToast(t.marks.phoneLate, "warning");
  arrived = drawing;
  placeArrived();
});
$("btnPhoneCancel").addEventListener("click", () => {
  waiting.abort();
  showPhone(false);
  $("btnSignPhone").focus();
});

// ==================== LO QUE USA pdf-app.js ====================
/** Deja de esperar la firma del teléfono: ya no hay un PDF donde ponerla. */
export function stopPhone() {
  waiting?.abort();
  if (arrived) showToast(t.marks.phoneLate, "warning");
  waiting = arrived = null;
  showPhone(false);
}

export function startMarks({ first, changed }) {
  onChange = changed;
  showKind(first);
  $("signOptions").inert = $("redactOptions").inert = true;
}

/** Pone sobre la página los elementos de este archivo, o los retira si no se está firmando ni censurando. */
export function showMarks(next) {
  if (open?.item === next?.item && open?.page === next?.page && open?.covering === next?.covering && (!next || layer.parentNode === next.stage)) return;
  if (selected) select(null);
  open = next;
  $("signOptions").inert = $("redactOptions").inert = !next; // Mientras se dibuja otra página no hay dónde poner nada.
  layer.onpointermove = layer.onlostpointercapture = null; // Fuera de la página ya no llega el aviso de que se soltó el mouse.
  layer.remove();
  if (!next) return;
  const { width, height } = next.stage.querySelector("canvas");
  layer.style.setProperty("--ratio", width / height);
  layer.classList.toggle("is-covering", next.covering);
  layer.setAttribute("aria-label", next.label);
  layer.setAttribute("role", "group");
  layer.replaceChildren();
  next.stage.append(layer);
  for (const mark of marksOf(next.item)) if (mark.page === next.page) createNode(mark);
  queueMicrotask(placeArrived);
}

const pngOf = (canvas) =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob.arrayBuffer()) : reject(new RangeError("canvas"))), "image/png");
  });

/** Letras que no trae la fuente del PDF, como las de otro alfabeto o un emoji: van como imagen, con la fuente del equipo. */
async function textAsImage({ text, size, color }, { width, height }) {
  let pixels = 64;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const fontOf = () => `${pixels}px Arial, Helvetica, sans-serif`;
  context.font = fontOf();
  const full = context.measureText(text).width + 8;
  // Una línea muy larga baja de resolución: recortada, perdería el final.
  pixels *= Math.min(1, MAX_TEXT_IMAGE / full);
  const font = fontOf();
  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width) + 8;
  canvas.height = Math.ceil(pixels * LINE_HEIGHT);
  Object.assign(context, { font, fillStyle: COLORS[color], textBaseline: "middle" });
  context.fillText(text, 0, canvas.height / 2);
  return { png: await pngOf(canvas), width: ((canvas.width / pixels) * size * Math.min(width, height)) / width };
}

/** Los elementos de un archivo, listos para pdf-edit.js. `sizeOf` da el tamaño de una página. */
export async function marksToStamp(item, sizeOf) {
  const signatures = new Map();
  const result = [];
  for (const { image, ...mark } of marksOf(item)) {
    if (mark.kind === "sign") {
      if (!signatures.has(image)) signatures.set(image, await pngOf(image));
      result.push({ ...mark, png: signatures.get(image) });
    } else if (mark.kind === "text" && mark.text.trim()) result.push(fitsStandardFont(mark.text) ? mark : { ...mark, ...(await textAsImage(mark, await sizeOf(mark.page))) });
  }
  return result;
}
