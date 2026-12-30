import { afterEach, describe, expect, jest, test } from "bun:test";
import { followRunners, syncRunners } from "../src/scripts/live-runners.js";

// Just enough of a DOM list for syncRunners: <li data-runner> items whose
// outerHTML is their rendering.
const item = (id, html = id) => ({
  dataset: { runner: id },
  outerHTML: html,
  contains(node) {
    return node === this || node?.parent === this;
  },
  remove() {
    this.list?.drop(this);
  },
});

const list = (...items) => {
  const self = {
    children: [],
    moves: [],
    insertBefore(node, before) {
      self.moves.push(node.dataset.runner);
      node.list?.drop(node);
      node.list = self;
      const index = before === undefined || before === null ? -1 : self.children.indexOf(before);
      if (index === -1) {
        self.children.push(node);
      } else {
        self.children.splice(index, 0, node);
      }
    },
    append(node) {
      self.insertBefore(node, null);
    },
    drop(node) {
      self.children = self.children.filter((child) => child !== node);
      node.list = undefined;
    },
  };
  for (const node of items) {
    self.append(node);
  }
  self.moves.length = 0;
  return self;
};

const ids = (target) => target.children.map((node) => node.dataset.runner);
const html = (target) => target.children.map((node) => node.outerHTML);

describe("syncRunners", () => {
  test("replaces changed runners, adds new ones and removes gone ones, in order", () => {
    const same = item("a", "a: available");
    const page = list(same, item("b", "b: available"), item("gone"));
    const fresh = list(item("new"), item("a", "a: available"), item("b", "b: disabled"));
    expect(syncRunners(page, fresh)).toBe(true);
    expect(ids(page)).toEqual(["new", "a", "b"]);
    expect(html(page)).toEqual(["new", "a: available", "b: disabled"]);
    expect(page.children[1]).toBe(same);
  });

  test("changes nothing when nothing changed", () => {
    const page = list(item("a"), item("b"));
    expect(syncRunners(page, list(item("a"), item("b")))).toBe(false);
    expect(page.moves).toEqual([]);
  });

  test("keeps the details the user opened, and doesn't take them for a change", () => {
    const opened = item("a", 'a: available <details open="">');
    opened.querySelectorAll = () => [{ open: true }];
    const page = list(opened);
    expect(syncRunners(page, list(item("a", "a: available <details>")))).toBe(false);

    const details = { open: false };
    const changed = item("a", "a: disabled <details>");
    changed.querySelectorAll = () => [details];
    expect(syncRunners(page, list(changed))).toBe(true);
    expect(details.open).toBe(true);
  });

  test("leaves the runner holding the focus for the next refresh", () => {
    const focused = item("a", "a: available");
    const button = { parent: focused };
    const page = list(focused);
    syncRunners(page, list(item("a", "a: disabled")), { active: button });
    expect(page.children[0]).toBe(focused);
    expect(page.moves).toEqual([]);
    syncRunners(page, list(item("a", "a: disabled")));
    expect(html(page)).toEqual(["a: disabled"]);
  });
});

const fakeDocument = (visibilityState = "visible") => {
  const listeners = new Set();
  return {
    visibilityState,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    show(state) {
      this.visibilityState = state;
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

afterEach(() => {
  jest.useRealTimers();
});

describe("followRunners", () => {
  test("refreshes on an interval while visible and as soon as it shows again", async () => {
    jest.useFakeTimers();
    let loads = 0;
    const applied = [];
    const doc = fakeDocument();
    const follow = followRunners({
      load: async () => {
        loads += 1;
        return `render ${loads}`;
      },
      apply: (fresh) => applied.push(fresh),
      doc,
      interval: 5,
    });
    await jest.advanceTimersByTimeAsync(20);
    expect(loads).toBeGreaterThan(0);

    doc.show("hidden");
    await jest.advanceTimersByTimeAsync(5);
    const hidden = loads;
    await jest.advanceTimersByTimeAsync(20);
    expect(loads).toBe(hidden);

    doc.show("visible");
    await jest.advanceTimersByTimeAsync(1);
    expect(loads).toBe(hidden + 1);
    expect(applied.at(-1)).toBe(`render ${loads}`);
    follow.stop();
  });

  test("keeps the page when a load fails or finds no list", async () => {
    const applied = [];
    let calls = 0;
    const follow = followRunners({
      load: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("offline");
        }
        return undefined;
      },
      apply: (fresh) => applied.push(fresh),
      doc: fakeDocument(),
      interval: 1000,
    });
    await follow.refresh();
    await follow.refresh();
    expect(calls).toBe(2);
    expect(applied).toEqual([]);
    follow.stop();
  });
});
