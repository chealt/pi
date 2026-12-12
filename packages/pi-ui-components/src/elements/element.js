/**
 * The pi elements never render HTML themselves: Astro renders all markup,
 * and the elements add behaviour to it. New content (a streamed message, a
 * new session) is cloned from `<template data-template="…">` elements that
 * the Astro components render inside the element.
 */

// Outside the browser there is no HTMLElement; the classes only need to exist.
const Base = globalThis.HTMLElement ?? class {};

/** Shows the label of `status` in a `.status-label` element. */
const showStatus = (statusElement, status) => {
  statusElement.dataset.status = status;
  for (const label of statusElement.children) {
    label.hidden = label.dataset.when !== status;
  }
};

/** Registers an element class unless it is registered or there is no DOM. */
const define = (element) => {
  const registry = globalThis.customElements;
  if (registry !== undefined && registry.get(element.tag) === undefined) {
    registry.define(element.tag, element);
  }
};

/**
 * Base for the pi elements. Subclasses map DOM events to methods with
 * `static events` (`{ click: "onClick" }`); they are delegated on the host,
 * so they work for markup added later too.
 */
class PiElement extends Base {
  #listening = false;

  connectedCallback() {
    if (this.#listening) {
      return;
    }
    this.#listening = true;
    for (const [type, method] of Object.entries(this.constructor.events ?? {})) {
      this.addEventListener(type, (event) => this[method](event));
    }
  }

  /** Dispatches a bubbling, composed custom event. */
  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }

  /** A copy of the first element in this element's `name` template. */
  cloneTemplate(name) {
    const template = this.querySelector(`:scope > template[data-template="${name}"]`);
    if (template === null) {
      throw new Error(`<${this.localName}> has no "${name}" template`);
    }
    return template.content.firstElementChild.cloneNode(true);
  }
}

export { define, PiElement, showStatus };
