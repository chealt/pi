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

/** The theme the page shows: the forced one, else the system's. */
const currentTheme = (root = document.documentElement, matchMedia = globalThis.matchMedia) => {
  const forced = root.dataset.theme;
  if (THEMES.includes(forced)) {
    return forced;
  }
  return matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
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

/** Switches to the other theme and saves it; returns the new theme. */
const toggleTheme = (root = document.documentElement, storage = globalThis.localStorage) =>
  setTheme(currentTheme(root) === "dark" ? "light" : "dark", root, storage);

/** Wires `[data-theme-toggle]` buttons, keeping `aria-pressed` on dark. */
const bindThemeToggles = (doc = document) => {
  const sync = () => {
    const dark = currentTheme(doc.documentElement) === "dark";
    for (const button of doc.querySelectorAll("[data-theme-toggle]")) {
      button.setAttribute("aria-pressed", String(dark));
    }
  };
  for (const button of doc.querySelectorAll("[data-theme-toggle]")) {
    button.addEventListener("click", () => {
      toggleTheme(doc.documentElement);
      sync();
    });
  }
  sync();
};

if (typeof document !== "undefined") {
  bindThemeToggles();
}

export { bindThemeToggles, currentTheme, savedTheme, setTheme, THEME_KEY, toggleTheme };
