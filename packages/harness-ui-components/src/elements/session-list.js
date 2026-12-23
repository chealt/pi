import { shortAge } from "../dashboard.js";
import { detailTags } from "../detail-tags.js";
import { usageDescription, usageLabel } from "../usage.js";
import { define, PiElement, showStatus } from "./element.js";

/** Shows a session's usage (`usage.js`) on its item, or hides it without one. */
const showUsage = (item, usage) => {
  const line = item.querySelector(".usage");
  if (line === null) {
    return;
  }
  line.textContent = usage === undefined ? "" : usageLabel(usage);
  line.title = usage === undefined ? "" : usageDescription(usage);
  line.hidden = usage === undefined;
};

/** Shows how long ago a session started (`timestamp`, an ISO date) on its item. */
const showAge = (item, timestamp) => {
  const time = item.querySelector(".age");
  const age = shortAge(timestamp);
  if (time === null || age === undefined) {
    return;
  }
  time.dateTime = timestamp;
  time.title = timestamp;
  time.textContent = age;
  time.hidden = false;
};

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
  addSession({ id, title, timestamp, detail, status = "running", usage }) {
    const item = this.cloneTemplate("session");
    item.dataset.sessionId = id;
    item.querySelector(".title").textContent = title ?? id;
    const detailElement = item.querySelector(".detail");
    if (detailElement !== null) {
      detailElement.replaceChildren(
        ...detailTags(detail).map(({ kind, text, className }) => {
          const tag = document.createElement("span");
          tag.className = className;
          tag.dataset.kind = kind;
          const label = document.createElement("span");
          label.className = "truncate";
          label.textContent = text;
          tag.append(label);
          return tag;
        })
      );
      detailElement.hidden = detail === undefined || this.dataset.details === undefined;
    }
    const link = item.querySelector("a.item");
    if (link !== null) {
      link.href = `${this.dataset.basePath ?? ""}${encodeURIComponent(id)}`;
    }
    showStatus(item.querySelector(".status-label"), status);
    showUsage(item, usage);
    showAge(item, timestamp);
    this.querySelector("[data-session-list]").prepend(item);
    this.querySelector(".empty").hidden = true;
    return item;
  }

  /**
   * Brings the list in line with `sessions` (newest first, as
   * `SessionList.astro` takes them): adds the ones it doesn't show, updates
   * the others' status, usage and age, removes the ones no longer present (keeping the
   * selected one), and keeps at most `data-limit` items, never dropping the
   * selected one.
   */
  sync(sessions) {
    const ids = new Set(sessions.map((session) => session.id));
    for (const session of [...sessions].reverse()) {
      if (this.#item(session.id) === undefined) {
        this.addSession(session);
      } else {
        if (session.status !== undefined) {
          this.setStatus(session.id, session.status);
        }
        showUsage(this.#item(session.id), session.usage);
        showAge(this.#item(session.id), session.timestamp);
      }
    }
    const items = [...this.querySelectorAll("[data-session-list] > [data-session-id]")];
    for (const item of items) {
      if (!ids.has(item.dataset.sessionId) && item.querySelector("[aria-current]") === null) {
        item.remove();
      }
    }
    const limit = Number.parseInt(this.dataset.limit ?? "", 10);
    if (Number.isInteger(limit) && limit >= 0) {
      const remaining = [...this.querySelectorAll("[data-session-list] > [data-session-id]")];
      for (const item of remaining.slice(limit)) {
        if (item.querySelector("[aria-current]") === null) {
          item.remove();
        }
      }
    }
    const empty = this.querySelector(".empty");
    if (empty !== null) {
      empty.hidden = this.querySelectorAll("[data-session-list] > [data-session-id]").length > 0;
    }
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
