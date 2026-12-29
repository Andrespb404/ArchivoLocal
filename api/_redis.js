// Lo que comparten las funciones del servidor. Vercel no publica los archivos de api/ que empiezan con «_».

// Las pruebas en las vistas previas de Vercel no deben mezclarse con los datos reales.
export const environment = () => process.env.VERCEL_ENV ?? "development";

export async function redis(...command) {
  const response = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}` },
    body: JSON.stringify(command),
  });
  if (!response.ok) throw new Error(`Redis respondió ${response.status}`);
  return (await response.json()).result;
}

/** ¿La petición sale de una página de este mismo sitio? */
export function isOwnPage({ headers }) {
  const origin = headers.get("origin");
  return Boolean(origin) && URL.canParse(origin) && new URL(origin).host === headers.get("host");
}
