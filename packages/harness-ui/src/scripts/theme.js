/**
 * The light/dark theme. The choice is `data-theme` on <html>, saved in
 * localStorage under `harness-theme`; with no choice the page follows
 * prefers-color-scheme (see global.css). Layout.astro sets the saved
 * choice inline in <head>, before first paint, so the page doesn't flash.
 */
const THEME_KEY = "harness-theme";

const THEMES = ["light", "dark"];

/** The saved theme, or undefined when none is saved (or storage is off). */
const savedTheme = (storage = globalThis.localStorage) => {
  try {
    const theme = storage?.getItem(THEME_KEY);
    return THEMES.includes(theme) ? theme : undefined;
  } catch {
    return undefined;
  }
};

/** Shows `theme` and saves it. */
const setTheme = (theme, root = document.documentElement, storage = globalThis.localStorage) => {
  root.dataset.theme = theme;
  try {
    storage?.setItem(THEME_KEY, theme);
  } catch {
    // Storage is off: the choice lasts for this page only.
  }
  return theme;
};

/** Follows the system theme again: drops the forced and the saved one. */
const clearTheme = (root = document.documentElement, storage = globalThis.localStorage) => {
  delete root.dataset.theme;
  try {
    storage?.removeItem(THEME_KEY);
  } catch {
    // Storage is off: nothing was saved.
  }
};

/** The choice for a settings form: "light", "dark" or "system". */
const themeChoice = (storage = globalThis.localStorage) => savedTheme(storage) ?? "system";

/** Applies a settings choice: a theme, or "system" to follow the system's. */
const chooseTheme = (
  choice,
  root = document.documentElement,
  storage = globalThis.localStorage
) => {
  if (THEMES.includes(choice)) {
    setTheme(choice, root, storage);
  } else {
    clearTheme(root, storage);
  }
};

/** Wires the settings page's `[data-theme-choice]` radios (light, dark, system). */
const bindThemeChoice = (doc = document) => {
  const choice = doc.documentElement.dataset.theme ?? themeChoice();
  for (const radio of doc.querySelectorAll("[data-theme-choice]")) {
    radio.checked = radio.value === choice;
    radio.addEventListener("change", () => chooseTheme(radio.value, doc.documentElement));
  }
};

if (typeof document !== "undefined") {
  bindThemeChoice();
}

export { bindThemeChoice, chooseTheme, clearTheme, themeChoice, savedTheme, setTheme, THEME_KEY };
