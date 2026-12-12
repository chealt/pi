import { ELEMENTS } from "../index.js";

/** Registers every pi element that is not registered yet. */
for (const element of ELEMENTS) {
  if (customElements.get(element.tag) === undefined) {
    customElements.define(element.tag, element);
  }
}
