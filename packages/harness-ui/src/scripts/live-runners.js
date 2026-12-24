/**
 * Keeps the Runners page and a session's Continue control current without
 * a reload: a device coming online
 * or going quiet, a runner becoming disabled with harness-cloud's reason,
 * and runners added or removed elsewhere. harness-cloud has no change
 * stream for runners, so it asks for the page again every `INTERVAL_MS`
 * while the page is visible, and as soon as it becomes visible again, and
 * swaps in the runners whose rendering changed (`syncRunners`). The server
 * renders every runner, so the page and its updates look the same.
 */

const INTERVAL_MS = 10_000;

/** The runners list in `root`: the `<ul data-runner-list>`. */
const runnerList = (root) => root.querySelector("[data-runner-list]");

/** An item's rendering, whether or not the user opened its `<details>`. */
const rendering = (item) => item.outerHTML.replaceAll(' open=""', "");

/**
 * Make `list`'s runners (`<li data-runner>`) those of `fresh`, in its
 * order: new ones are added, gone ones removed, and changed ones replaced,
 * except one holding the focus (`active`), which waits for the next
 * refresh so a keyboard user doesn't lose their place. `<details>` the user
 * opened stay open. `adopt` brings a
 * fresh node into `list`'s document. Returns whether anything changed.
 */
const syncRunners = (list, fresh, { active, adopt = (node) => node } = {}) => {
  const current = new Map([...list.children].map((item) => [item.dataset.runner, item]));
  let changed = false;
  // A copy: `children` is live, and inserting a node moves it out of `fresh`.
  const items = Array.from(fresh.children);
  const freshIds = new Set(items.map((item) => item.dataset.runner));
  for (const [id, item] of current) {
    if (!freshIds.has(id)) {
      item.remove();
      changed = true;
    }
  }
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const id = item.dataset.runner;
    const existing = current.get(id);
    const keep =
      existing !== undefined &&
      (rendering(existing) === rendering(item) ||
        (active !== undefined && active !== null && existing.contains(active)));
    if (existing !== undefined && !keep) {
      const opened = [...(existing.querySelectorAll?.("details") ?? [])].map(({ open }) => open);
      for (const [at, details] of [...(item.querySelectorAll?.("details") ?? [])].entries()) {
        details.open ||= opened[at] === true;
      }
      existing.remove();
      changed = true;
    }
    const node = keep ? existing : adopt(item);
    if (existing === undefined) {
      changed = true;
    }
    // Leave unchanged nodes in place: moving one holding the focus would
    // blur it.
    if (list.children[index] !== node) {
      list.insertBefore(node, list.children[index] ?? null);
      changed = true;
    }
  }
  return changed;
};

/**
 * Refresh the page's runners from `load()` (the list of a fresh render, or
 * undefined) every `interval` ms while `doc` is visible, and when it shows
 * again. `apply(fresh)` puts them on the page. Returns `{ refresh, stop }`.
 */
const followRunners = ({ load, apply, doc = document, interval = INTERVAL_MS }) => {
  let timer;
  let inFlight = false;
  const refresh = async () => {
    if (inFlight) {
      return;
    }
    inFlight = true;
    try {
      const fresh = await load();
      if (fresh !== undefined && fresh !== null) {
        apply(fresh);
      }
    } catch {
      // Offline or signed out: the next refresh tries again.
    } finally {
      inFlight = false;
    }
  };
  const schedule = () => {
    clearInterval(timer);
    timer = doc.visibilityState === "hidden" ? undefined : setInterval(refresh, interval);
  };
  const onVisibility = () => {
    schedule();
    if (doc.visibilityState !== "hidden") {
      refresh();
    }
  };
  doc.addEventListener("visibilitychange", onVisibility);
  schedule();
  return {
    refresh,
    stop: () => {
      clearInterval(timer);
      doc.removeEventListener("visibilitychange", onVisibility);
    },
  };
};

/** A fresh render of `src`'s runners list, or undefined. */
const loadList = async (src) => {
  const response = await fetch(src, { headers: { accept: "text/html" } });
  // A redirect goes to sign in: keep what is shown.
  if (!response.ok || response.redirected) {
    return undefined;
  }
  const html = await response.text();
  return runnerList(new DOMParser().parseFromString(html, "text/html"));
};

// Each runners list on the page (the Runners page's, a session's Continue
// control), from its `data-runners-src`, else this page.
if (typeof document !== "undefined") {
  const empty = document.querySelector("[data-runners-empty]");
  for (const list of document.querySelectorAll("[data-runner-list]")) {
    followRunners({
      load: () => loadList(list.dataset.runnersSrc || location.pathname),
      apply: (fresh) => {
        syncRunners(list, fresh, {
          active: document.activeElement,
          adopt: (node) => document.importNode(node, true),
        });
        if (empty !== null) {
          empty.hidden = list.children.length > 0;
        }
      },
    });
  }
}

export { INTERVAL_MS, followRunners, syncRunners };
