// Pasos que se cuentan para saber qué mejorar. El servidor (api/count.js) no acepta nada que no esté aquí.
import { messagesFor } from "../scripts/messages.js";
import { conversionPath, conversions } from "./conversions.js";

const errors = [...Object.entries(messagesFor("es")).filter(([, text]) => typeof text === "string").map(([key]) => key), "other"];

/** Cada paso con sus detalles posibles, o null si no lleva. */
export const STEPS = {
  add: null,
  reject: errors, // El archivo no se pudo abrir, antes de convertir
  bpm: null, // La página de BPM mostró el tempo
  convert: null,
  use: ["trim", "resize", "join", "speed", "pitch", "normalize", "fade", "mute", "rotate", "soundtrack", "size", "to-images", "from-images", "merge", "split", "organize", "compress", "number", "sign", "phone", "text", "redact", "fill", "ocr", "protect", "unlock"],
  done: null,
  cancel: null,
  fail: errors,
  download: null,
  share: null,
  donate: ["header", "footer", "side", "card", "dialog", "about"],
};

const fixed = ["audio", "video", "pdf", "about", "privacy", "terms", "licenses"];
export const PAGES = new Set([
  "/",
  "/en.html",
  "/imagen.html",
  "/en/image.html",
  ...fixed.flatMap((name) => [`/${name}.html`, `/en/${name}.html`]),
  ...conversions.flatMap((conversion) => [conversionPath(conversion, "es"), conversionPath(conversion, "en")]),
]);

/** Un registro por día, en hora del Pacífico: así el día del lanzamiento en Product Hunt no queda partido en dos. */
export const stepsKey = (environment, date) => `steps:${environment}:${new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(date)}`;
