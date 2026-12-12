import { PiElement, classNames, elementHtml, escapeHtml } from "../element.js";

const TAG = "pi-session-list";

const STATUS_LABELS = { running: "Running", finished: "Finished", interrupted: "Interrupted" };

/**
 * Sessions: `{ sessions: [{ id, title, status }], selected }`, where
 * `status` is `running`, `finished` or `interrupted`. Choosing one fires
 * `pi-select-session` with `{ id }`.
 */
const renderSessionList = (data = {}) => {
  const sessions = data.sessions ?? [];
  if (sessions.length === 0) {
    return `<p class="pi-session-list__empty">No sessions yet.</p>`;
  }
  const items = sessions.map((session) => {
    const status = STATUS_LABELS[session.status] ? session.status : "finished";
    const selected = session.id === data.selected;
    return `<li><button type="button" class="${classNames(
      "pi-session-list__item",
      selected && "pi-session-list__item--selected"
    )}" data-session-id="${escapeHtml(session.id)}"${
      selected ? ' aria-current="true"' : ""
    }><span class="pi-session-list__title">${escapeHtml(
      session.title ?? session.id
    )}</span> <span class="${classNames(
      "pi-session-list__status",
      `pi-session-list__status--${status}`
    )}">${STATUS_LABELS[status]}</span></button></li>`;
  });
  return `<ul class="pi-session-list">${items.join("")}</ul>`;
};

const sessionListHtml = (data) => elementHtml(TAG, renderSessionList, data);

class PiSessionList extends PiElement {
  static tag = TAG;
  static render = renderSessionList;
  static defaults = { sessions: [] };
  static events = { click: "onClick" };

  onClick(event) {
    const button = event.target.closest("[data-session-id]");
    if (button === null) {
      return;
    }
    const id = button.getAttribute("data-session-id");
    this.update({ selected: id });
    this.emit("pi-select-session", { id });
  }
}

export { PiSessionList, renderSessionList, sessionListHtml };
