import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("la CSP y la página de Privacidad coinciden con lo que carga el aviso de cookies", () => {
  const [, id] = /GA_ID = "G-([A-Z0-9]+)"/.exec(read("src/scripts/consent.js"));
  const csp = read("vercel.json");
  assert.match(csp, /script-src [^;]*https:\/\/www\.googletagmanager\.com\/gtag\/js[ ;]/);
  assert.match(csp, /connect-src [^;]*https:\/\/\*\.google-analytics\.com[ ;]/);
  for (const page of ["src/pages/privacy.astro", "src/pages/en/privacy.astro"]) assert.ok(read(page).includes(`<code>_ga_${id}</code>`), page);
});
