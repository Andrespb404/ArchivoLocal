import assert from "node:assert/strict";
import { test } from "node:test";
import { catalog, newTools } from "../src/data/catalog.js";
import { conversions } from "../src/data/conversions.js";
import { ui } from "../src/i18n/ui.js";

test("la portada muestra cada herramienta una sola vez, en su categoría", () => {
  const shown = Object.entries(catalog).flatMap(([tool, { columns }]) => columns.flatMap(({ tools }) => tools.map((id) => `${tool} ${id}`)));
  assert.deepEqual(shown.sort(), conversions.map(({ tool, id }) => `${tool} ${id}`).sort());
});

test("el menú y las marcas de nuevo solo nombran herramientas que existen", () => {
  const ids = conversions.map(({ id }) => id);
  for (const id of [...newTools, ...Object.values(catalog).flatMap(({ menu }) => menu)]) assert.ok(ids.includes(id), id);
  for (const { id } of Object.values(catalog).flatMap(({ columns }) => columns)) assert.ok(ui.es.landing.columns[id], id);
});
