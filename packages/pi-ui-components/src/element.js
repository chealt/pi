/**
 * Shared pieces of the pi UI elements: HTML escaping, the SSR wrapper and a
 * base class that adopts server-rendered markup instead of re-rendering it.
 */

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for HTML content and attribute values. */
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** Escapes and joins class names, skipping falsy ones. */
const classNames = (...names) => escapeHtml(names.filter(Boolean).join(" "));

/**
 * The whole element as an HTML string: `<tag data-state="…">inner</tag>`.
 * The element reads `data-state` on connect and keeps the inner markup.
 */
const elementHtml = (tag, render, data) =>
  `<${tag} data-state="${escapeHtml(JSON.stringify(data ?? null))}">${render(data)}</${tag}>`;

// On the server there is no HTMLElement; the class only needs to exist.
const Base = globalThis.HTMLElement ?? class {};

/**
 * Base for the pi elements. Subclasses set `static render` (data → inner
 * HTML) and `static defaults`, and may override `onEvent` handlers via
 * `static events` (`{ click: "onClick" }`), which are delegated on the host
 * so re-rendering never re-binds them.
 */
class PiElement extends Base {
  #data;
  #listening = false;

  /** The element's data; setting it re-renders a connected element. */
  get data() {
    return this.#data ?? this.constructor.defaults;
  }

  set data(value) {
    this.#data = value;
    if (this.isConnected) {
      this.render();
    }
  }

  /** Merges `changes` into the data and re-renders. */
  update(changes) {
    this.data = { ...this.data, ...changes };
  }

  connectedCallback() {
    this.#listen();
    const state = this.getAttribute("data-state");
    if (this.#data === undefined && state !== null) {
      // Server-rendered: adopt the markup as it is, so nothing flashes.
      this.#data = JSON.parse(state);
      this.removeAttribute("data-state");
      return;
    }
    this.removeAttribute("data-state");
    this.render();
  }

  render() {
    this.innerHTML = this.constructor.render(this.data);
  }

  /** Dispatches a bubbling, composed custom event. */
  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  #listen() {
    if (this.#listening) {
      return;
    }
    this.#listening = true;
    for (const [type, method] of Object.entries(this.constructor.events ?? {})) {
      this.addEventListener(type, (event) => this[method](event));
    }
  }
}

export { PiElement, classNames, elementHtml, escapeHtml };
