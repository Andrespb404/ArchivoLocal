// Google Analytics, solo si la persona acepta. Hasta entonces no se pide nada a Google.
const GA_ID = "G-6C76GVRE1V";
const STORE = "archivolocal-cookies";
const PAGE_TITLE = document.title;

const bar = document.getElementById("consent");
const reopen = document.getElementById("consentOpen");

function start() {
  window[`ga-disable-${GA_ID}`] = false;
  if (window.dataLayer) return;
  window.dataLayer = [];
  // Google solo entiende el objeto `arguments`: un arreglo lo ignora.
  function gtag() {
    window.dataLayer.push(arguments);
  }
  gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
  gtag("set", {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    // Fijos: el título de la pestaña cambia al convertir, y nada del archivo debe llegar a Google.
    page_title: PAGE_TITLE,
    page_location: location.origin + location.pathname + location.search,
  });
  gtag("js", new Date());
  gtag("config", GA_ID);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_ID}`;
  document.head.append(script);
}

function stop() {
  window[`ga-disable-${GA_ID}`] = true; // Google la revisa antes de enviar o guardar algo.
  for (const name of ["_ga", `_ga_${GA_ID.slice(2)}`]) document.cookie = `${name}=; max-age=0; path=/; domain=${location.hostname}`;
}

function apply(answer) {
  bar.hidden = Boolean(answer);
  if (answer === "yes") start();
  else stop();
}

function applySaved() {
  let answer = "no"; // Si el navegador no deja recordar la respuesta, no se pregunta en cada página.
  try {
    answer = localStorage.getItem(STORE);
  } catch {}
  apply(answer);
}

addEventListener("pageshow", applySaved); // También al volver con Atrás, que trae la página como estaba.
addEventListener("storage", ({ key }) => (key === STORE || key === null) && applySaved()); // Otra pestaña cambió la respuesta, o borró todo.

bar.addEventListener("click", ({ target }) => {
  const answer = target.closest("[data-consent]")?.dataset.consent;
  if (!answer) return;
  try {
    localStorage.setItem(STORE, answer);
  } catch {} // Vale para esta página.
  apply(answer);
  if (bar.classList.contains("reopened")) reopen.focus();
  bar.classList.remove("reopened");
});

reopen.addEventListener("click", () => {
  bar.classList.add("reopened");
  bar.hidden = false;
  bar.querySelector("button").focus();
});
