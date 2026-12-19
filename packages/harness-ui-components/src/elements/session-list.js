import { define, PiElement, showStatus } from "./element.js";

/**
 * Adds selection and live updates to a session list rendered by
 * `SessionList.astro`. Choosing a session fires `pi-select-session` with
 * `{ id }`; when the
 * list has a `basePath`, the items are links and also navigate.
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
      const control = item.querySelector(".item");
      if (item.dataset.sessionId === id) {
        control.setAttribute("aria-current", control.localName === "a" ? "page" : "true");
      } else {
        control.removeAttribute("aria-current");
      }
    }
  }

  setStatus(id, status) {
    showStatus(this.#item(id).querySelector(".status-label"), status);
  }

  /** Adds a session at the top of the list and returns its item. */
  addSession({ id, title, subtitle, status = "running" }) {
    const item = this.cloneTemplate("session");
    item.dataset.sessionId = id;
    item.querySelector(".title").textContent = title ?? id;
    const subtitleElement = item.querySelector(".subtitle");
    if (subtitleElement !== null) {
      subtitleElement.textContent = subtitle ?? "";
      subtitleElement.hidden = subtitle === undefined;
    }
    const link = item.querySelector("a.item");
    if (link !== null) {
      link.href = `${this.dataset.basePath ?? ""}${encodeURIComponent(id)}`;
    }
    showStatus(item.querySelector(".status-label"), status);
    this.querySelector(".list").prepend(item);
    this.querySelector(".empty").hidden = true;
    return item;
  }

  /**
   * Brings the list in line with `sessions` (newest first, as
   * `SessionList.astro` takes them): adds the ones it doesn't show, updates
   * the others' status, and keeps the newest `data-limit` sessions plus the
   * selected one.
   */
  sync(sessions) {
    const items = [...this.querySelectorAll(".list > [data-session-id]")];
    const selected = items.find(
      (item) => item.querySelector("[aria-current]") !== null
    )?.dataset.sessionId;
    const limit = Number.parseInt(this.dataset.limit ?? "", 10);
    const wanted =
      Number.isInteger(limit) && limit >= 0
        ? sessions.filter((session, index) => index < limit || session.id === selected)
        : sessions;
    for (const session of [...wanted].reverse()) {
      if (this.#item(session.id) === undefined) {
        this.addSession(session);
      } else if (session.status !== undefined) {
        this.setStatus(session.id, session.status);
      }
    }
    const wantedIds = new Set(wanted.map((session) => session.id));
    for (const item of items) {
      if (!wantedIds.has(item.dataset.sessionId) && item.dataset.sessionId !== selected) {
        item.remove();
      }
    }
    this.querySelector(".empty").hidden =
      this.querySelector(".list > [data-session-id]") !== null;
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
