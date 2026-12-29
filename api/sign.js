// Pasa la firma del teléfono a la computadora. Llega cifrada, y la clave solo está en el código QR: aquí no se puede leer.
import { environment, isOwnPage, redis } from "./_redis.js";

const WAIT_SECONDS = 15; // La computadora pregunta cada 2 s. Si cierra la página, el teléfono lo sabe pronto.
const KEEP_SECONDS = 60;
const MAX_LENGTH = 200_000; // Más de un minuto dibujando sin parar

// shortcut: sin límite por visitante, porque exigiría guardar su IP; agregar una regla de Vercel Firewall si alguien abusa.
export async function POST(request) {
  if (!isOwnPage(request)) return new Response(null, { status: 403 });
  const { id, data } = (await request.json().catch(() => null)) ?? {};
  if (typeof id !== "string" || !/^[\w-]{22}$/.test(id)) return new Response(null, { status: 400 });
  if (data !== undefined && (typeof data !== "string" || !/^[\w-]+$/.test(data))) return new Response(null, { status: 400 });
  if (data?.length > MAX_LENGTH) return new Response(null, { status: 413 });
  const key = `signature:${environment()}:${id}`;
  try {
    // El teléfono entrega, solo si hay una computadora esperando.
    if (data) return new Response(null, { status: (await redis("SET", key, data, "XX", "EX", KEEP_SECONDS)) ? 204 : 410 });
    // La computadora pregunta. En un solo paso avisa que sigue ahí, recoge lo que haya llegado y lo borra.
    return Response.json({ data: (await redis("SET", key, "", "EX", WAIT_SECONDS, "GET")) || null });
  } catch (err) {
    console.error("Firma desde el teléfono no disponible:", err);
    return new Response(null, { status: 503 });
  }
}
