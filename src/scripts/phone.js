// La página que abre el código QR de «Firmar con el teléfono»: se dibuja la firma y se envía a la computadora.
import { readHash, relay, seal } from "./sign-link.js";
import { createPad } from "./sign-pad.js";

const $ = (id) => document.getElementById(id); // shared-ui.js trae el ZIP y el contador, y aquí no se usan.
const link = readHash(location.hash);
const canvas = $("phonePad");
const status = $("phoneStatus");
const send = $("btnSend");
const clear = $("btnClear");
const RESULTS = { 204: "sent", 410: "closed", 413: "long" };

/** Los textos vienen en la página, en su idioma. */
const say = (key) => {
  status.textContent = status.dataset[key] ?? "";
  status.classList.toggle("is-problem", ["closed", "long", "failed"].includes(key));
};

const pad = createPad(canvas, (hasInk) => {
  $("phoneHint").hidden = hasInk;
  send.disabled = clear.disabled = !hasInk;
  say();
});

clear.addEventListener("click", pad.clear);
send.addEventListener("click", async () => {
  canvas.inert = send.disabled = clear.disabled = true; // Lo que se dibuje ahora no iría en el envío.
  say("sending");
  let result;
  try {
    const response = await relay({ id: link.id, data: await seal(pad.drawing(), link.key) });
    result = RESULTS[response.status];
  } catch (err) {
    console.warn(err);
  }
  canvas.inert = send.disabled = clear.disabled = false;
  if (result === "sent") pad.clear();
  say(result ?? "failed");
});

$(link ? "phoneSign" : "phoneNoCode").hidden = false;
addEventListener("hashchange", () => location.reload()); // Se escaneó otro código en la misma pestaña.
