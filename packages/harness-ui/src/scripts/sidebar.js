/**
 * The side nav's toggle: opens it over the page on small screens, where
 * Escape or a click beside it closes it again, and collapses it to icons on
 * wider ones. That choice is saved in localStorage; Layout.astro applies it
 * inline in <head>, before first paint.
 */
const COLLAPSED_KEY = "sidebar-collapsed";

const bindSidebar = (doc = document, storage = globalThis.localStorage) => {
  const root = doc.documentElement;
  const toggle = doc.querySelector(".sidebar-toggle");
  const sidebar = doc.querySelector("#sidebar");
  const narrow = matchMedia("(width < 48rem)");
  const isOpen = () => root.dataset.overlay === "open";
  const sync = () => {
    const shown = narrow.matches ? isOpen() : root.dataset.sidebar !== "collapsed";
    toggle.setAttribute("aria-expanded", String(shown));
  };
  const setOverlay = (open) => {
    root.dataset.overlay = open ? "open" : "";
    sync();
  };
  toggle.addEventListener("click", () => {
    if (narrow.matches) {
      setOverlay(!isOpen());
      return;
    }
    const collapsed = root.dataset.sidebar !== "collapsed";
    root.dataset.sidebar = collapsed ? "collapsed" : "";
    try {
      storage?.setItem(COLLAPSED_KEY, String(collapsed));
    } catch {
      // Storage is off: the choice lasts for this page only.
    }
    sync();
  });
  doc.addEventListener("click", ({ target }) => {
    if (isOpen() && !sidebar.contains(target) && !toggle.contains(target)) {
      setOverlay(false);
    }
  });
  doc.addEventListener("keydown", ({ key }) => {
    if (key === "Escape" && isOpen()) {
      setOverlay(false);
      toggle.focus();
    }
  });
  narrow.addEventListener("change", sync);
  sync();
};

bindSidebar();
