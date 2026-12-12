import { define, PiElement, showStatus } from "./element.js";

/**
 * Adds selection and live updates to a session list rendered by
 * `SessionList.astro`. Choosing a session fires `pi-select-session` with
 * `{ id }`.
 */
class PiSessionList extends PiElement {
  static tag = "pi-session-list";
  static events = { click: "onClick" };

  #item(id) {
    return [...this.querySelectorAll("[data-session-id]")].find(
      (item) => item.dataset.sessionId === id
    );
  }

  select(id) {
    for (const item of this.querySelectorAll("[data-session-id]")) {
      const button = item.querySelector("button");
      if (item.dataset.sessionId === id) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    }
  }

  setStatus(id, status) {
    showStatus(this.#item(id).querySelector(".pi-status"), status);
  }

  /** Adds a session at the top of the list and returns its item. */
  addSession({ id, title, status = "running" }) {
    const item = this.cloneTemplate("session");
    item.dataset.sessionId = id;
    item.querySelector(".pi-session-list__title").textContent = title ?? id;
    showStatus(item.querySelector(".pi-status"), status);
    this.querySelector(".pi-session-list").prepend(item);
    this.querySelector(".pi-session-list__empty").hidden = true;
    return item;
  }

  onClick(event) {
    const item = event.target.closest("[data-session-id]");
    if (item === null) {
      return;
    }
    this.select(item.dataset.sessionId);
    this.emit("pi-select-session", { id: item.dataset.sessionId });
  }
}

define(PiSessionList);

export { PiSessionList };
