/**
 * Applies a filter form (`data-filter-form`) as its fields change: a choice at
 * once, text on Enter or when leaving the field. The page reloads with the
 * filter in its URL, so focus goes back to the field that changed.
 */
const FOCUS_KEY = "filter-focus";

const bindFilterForm = (form, storage = globalThis.sessionStorage) => {
  const field = storage.getItem(FOCUS_KEY);
  storage.removeItem(FOCUS_KEY);
  if (field !== null) {
    form.elements.namedItem(field)?.focus();
  }
  form.addEventListener("change", ({ target }) => {
    storage.setItem(FOCUS_KEY, target.name);
    form.requestSubmit();
  });
  // Leaves unset fields out of the URL.
  form.addEventListener("formdata", ({ formData }) => {
    for (const [name, value] of [...formData]) {
      if (value === "") {
        formData.delete(name);
      }
    }
  });
};

for (const form of document.querySelectorAll("[data-filter-form]")) {
  bindFilterForm(form);
}
