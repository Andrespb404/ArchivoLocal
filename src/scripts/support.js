// Cuenta desde dónde se abre la página de donación.
import { countStep } from "./counter.js";

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[data-donate]");
  if (link) countStep("donate", link.dataset.donate);
});
