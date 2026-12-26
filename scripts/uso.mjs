// Muestra qué pasos dio la gente en los últimos días: npm run uso, o npm run uso -- 30.
// Lee KV_REST_API_URL y KV_REST_API_READ_ONLY_TOKEN de .env.local, que no se sube a GitHub.
import { pathToFileURL } from "node:url";
import { stepsKey } from "../src/data/steps.js";
import { messagesFor } from "../src/scripts/messages.js";

const TITLES = { reject: "No se pudo abrir el archivo", fail: "Falló al convertir o descargar", use: "Funciones usadas al convertir", donate: "Clics para donar, según el lugar" };
const text = messagesFor("es");
const HOMES = ["/", "/en.html"]; // La portada pasa los archivos a una herramienta, que los vuelve a contar

/** Junta los registros de varios días ({ "página paso detalle": total }) en una tabla por página y un resumen por detalle. */
export function summarize(days) {
  const pages = {};
  const details = {};
  for (const day of days) {
    for (const [field, value] of Object.entries(day)) {
      const [page, step, detail] = field.split(" ");
      if (detail) {
        details[step] ??= {};
        details[step][detail] = (details[step][detail] ?? 0) + Number(value);
      } else {
        pages[page] ??= {};
        pages[page][step] = (pages[page][step] ?? 0) + Number(value);
      }
    }
  }
  const row = ({ add = 0, bpm = 0, convert = 0, done = 0, cancel = 0, download = 0, share = 0 }) => ({
    "Agregó archivo": add,
    "Vio BPM": bpm,
    "Pulsó convertir": convert,
    "Terminó": done,
    "Canceló": cancel,
    "Descargó": download,
    "Compartió": share,
    "Descargó de cada 100": add ? Math.round((download / add) * 100) : "",
  });
  const total = {};
  for (const [page, steps] of Object.entries(pages)) {
    if (HOMES.includes(page)) continue;
    for (const [step, value] of Object.entries(steps)) total[step] = (total[step] ?? 0) + value;
  }
  const sorted = Object.entries(pages).sort(([, a], [, b]) => (b.add ?? 0) - (a.add ?? 0));
  return { table: { "TOTAL (sin portada)": row(total), ...Object.fromEntries(sorted.map(([page, steps]) => [page, row(steps)])) }, details };
}

async function main() {
  const { KV_REST_API_URL: url, KV_REST_API_READ_ONLY_TOKEN: token } = process.env;
  if (!url || !token) throw new Error("Faltan KV_REST_API_URL y KV_REST_API_READ_ONLY_TOKEN en .env.local: cópialas de Vercel → Storage → tu base de datos.");
  const count = Number(process.argv[2] ?? 7);
  if (!Number.isInteger(count) || count < 1) throw new Error("Indica cuántos días, por ejemplo: npm run uso -- 30");
  const noon = Date.parse(`${stepsKey("", new Date()).slice(-10)}T20:00:00Z`); // Mediodía del Pacífico: el cambio de hora no repite ni salta un día
  const days = await Promise.all(Array.from({ length: count }, async (_, ago) => {
    const key = stepsKey("production", new Date(noon - ago * 86_400_000));
    const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(["HGETALL", key]) });
    if (!response.ok) throw new Error(`La base de datos respondió ${response.status}`);
    const { result } = await response.json(); // [campo, valor, campo, valor…]
    return Object.fromEntries(Array.from({ length: result.length / 2 }, (_, index) => result.slice(index * 2, index * 2 + 2)));
  }));
  const { table, details } = summarize(days);
  console.log(`Últimos ${count} días (hora del Pacífico). Cada paso cuenta una vez por página abierta.`);
  console.table(table);
  for (const [step, title] of Object.entries(TITLES)) {
    if (!details[step]) continue;
    console.log(`\n${title}`);
    for (const [detail, value] of Object.entries(details[step]).sort(([, a], [, b]) => b - a)) {
      const isError = step === "reject" || step === "fail";
      console.log(`${String(value).padStart(6)}  ${isError ? (text[detail] ?? "Otro error") : detail}`);
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
