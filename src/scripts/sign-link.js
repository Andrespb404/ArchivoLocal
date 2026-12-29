// Lo que une la computadora con el teléfono al firmar. La clave va después del # del enlace, que el navegador nunca envía al servidor.
const toText = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const toBytes = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
const random = (size) => crypto.getRandomValues(new Uint8Array(size));
const importKey = (key) => crypto.subtle.importKey("raw", toBytes(key), "AES-GCM", false, ["encrypt", "decrypt"]);

export const createLink = () => ({ id: toText(random(16)), key: toText(random(16)) });
export const toHash = ({ id, key }) => `#${id}${key}`;
/** { id, key }, o null si el enlace no viene de un código QR. */
export const readHash = (hash) => /^#(?<id>[\w-]{22})(?<key>[\w-]{22})$/.exec(hash)?.groups ?? null;

export async function seal(drawing, key) {
  const iv = random(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await importKey(key), new TextEncoder().encode(JSON.stringify(drawing)));
  return toText([...iv, ...new Uint8Array(data)]);
}

/** Lanza un error si no se cifró con esta clave o si alguien lo cambió. */
export async function unseal(text, key) {
  const bytes = toBytes(text);
  const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, 12) }, await importKey(key), bytes.subarray(12));
  return JSON.parse(new TextDecoder().decode(data));
}

/** { id, data }: el teléfono entrega la firma. { id }: la computadora pregunta si llegó. { id, done }: deja de esperarla. Es POST porque sw.js guarda copia de los GET. */
export const relay = (message, limit = 15_000) => fetch("/api/sign", { method: "POST", body: JSON.stringify(message), signal: AbortSignal.timeout(limit) });
