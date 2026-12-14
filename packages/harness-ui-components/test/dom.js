import { Window } from "happy-dom";

/**
 * A happy-dom window whose DOM globals are installed on `globalThis`, so
 * the custom elements can register. Astro renders in the node environment;
 * vitest's happy-dom environment would make it compile components for the
 * client instead.
 */
const window = new Window({ url: "http://localhost/" });
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "customElements",
  "CustomEvent",
  "Event",
  "KeyboardEvent",
  "MutationObserver",
]) {
  globalThis[name] = name === "window" ? window : window[name];
}

/** Parses HTML into a document fragment. */
const parse = (html) => {
  const template = window.document.createElement("template");
  template.innerHTML = html;
  return template.content;
};

export { parse, window };
