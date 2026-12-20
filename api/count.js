// Contador de archivos convertidos. Solo guarda un total por herramienta: ni quién, ni cuándo, ni qué archivo.
const TOOLS = ["audio", "video", "pdf"];
const MAX_PER_REQUEST = 100;
const SHOW_FROM = 1000; // Un número bajo resta confianza: hasta aquí, el total solo se ve en la base de datos.

// Las pruebas en las vistas previas de Vercel no deben sumar al total real.
const key = () => `conversions:${process.env.VERCEL_ENV ?? "development"}`;

async function redis(...command) {
  const response = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error(`Redis respondió ${response.status}`);
  return (await response.json()).result;
}

const unavailable = (err) => {
  console.error("Contador no disponible:", err);
  return new Response(null, { status: 503 });
};

export async function GET() {
  try {
    const total = (await redis("HVALS", key())).reduce((sum, value) => sum + Number(value), 0);
    return Response.json({ total: total >= SHOW_FROM ? total : null }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=3600" } });
  } catch (err) {
    return unavailable(err);
  }
}

// shortcut: sin límite por visitante, porque exigiría guardar su IP; agregar una regla de Vercel Firewall si alguien infla el número.
export async function POST(request) {
  const origin = request.headers.get("origin");
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get("host")) return new Response(null, { status: 403 });
  const { tool, count } = (await request.json().catch(() => null)) ?? {};
  if (!TOOLS.includes(tool) || !Number.isInteger(count) || count < 1) return new Response(null, { status: 400 });
  try {
    await redis("HINCRBY", key(), tool, Math.min(count, MAX_PER_REQUEST));
    return new Response(null, { status: 204 });
  } catch (err) {
    return unavailable(err);
  }
}
