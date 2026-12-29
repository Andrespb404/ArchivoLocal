// Contador de archivos convertidos y de los pasos hasta llegar ahí. Solo guarda totales, por herramienta o por día y página: ni quién ni qué archivo.
import { PAGES, STEPS, stepsKey } from "../src/data/steps.js";
import { environment, isOwnPage, redis } from "./_redis.js";

const TOOLS = ["audio", "video", "pdf", "image"];
const MAX_PER_REQUEST = 100;
const SHOW_FROM = 1000; // Un número bajo resta confianza: hasta aquí, el total solo se ve en la base de datos.

const key = () => `conversions:${environment()}`;

const unavailable = (err) => {
  console.error("Contador no disponible:", err);
  return new Response(null, { status: 503 });
};

export async function GET(request) {
  if (new URL(request.url).search) return new Response(null, { status: 400 }); // Cada query distinta se saltaría la caché.
  try {
    const total = (await redis("HVALS", key())).reduce((sum, value) => sum + Number(value), 0);
    return Response.json({ total: total >= SHOW_FROM ? total : null }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" } });
  } catch (err) {
    return unavailable(err);
  }
}

async function countStep(page, step, detail) {
  if (!PAGES.has(page) || !Object.hasOwn(STEPS, step)) return new Response(null, { status: 400 });
  if (STEPS[step] ? !STEPS[step].includes(detail) : detail !== undefined) return new Response(null, { status: 400 });
  try {
    await redis("HINCRBY", stepsKey(environment(), new Date()), [page, step, detail].filter(Boolean).join(" "), 1);
    return new Response(null, { status: 204 });
  } catch (err) {
    return unavailable(err);
  }
}

// shortcut: sin límite por visitante, porque exigiría guardar su IP; agregar una regla de Vercel Firewall si alguien infla el número.
export async function POST(request) {
  if (!isOwnPage(request)) return new Response(null, { status: 403 });
  const { tool, count, page, step, detail } = (await request.json().catch(() => null)) ?? {};
  if (step !== undefined) return countStep(page, step, detail);
  if (!TOOLS.includes(tool) || !Number.isInteger(count) || count < 1) return new Response(null, { status: 400 });
  try {
    await redis("HINCRBY", key(), tool, Math.min(count, MAX_PER_REQUEST));
    return new Response(null, { status: 204 });
  } catch (err) {
    return unavailable(err);
  }
}
