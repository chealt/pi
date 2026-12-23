/**
 * Keeps each `SideLayout.astro` panel open beside the content, and collapses
 * it to its label when it sits above it. Only a change between the two moves
 * it, so opening it on a narrow screen lasts.
 */
const followLayout = (layout) => {
  const info = layout.querySelector(".info");
  const toggle = layout.querySelector(".toggle");
  let beside;
  new ResizeObserver(() => {
    // The stylesheet hides the label where the panel is beside the content.
    const now = getComputedStyle(toggle).display === "none";
    if (now !== beside) {
      beside = now;
      info.open = beside;
    }
  }).observe(layout);
};

for (const layout of document.querySelectorAll(".side-layout")) {
  followLayout(layout);
}
