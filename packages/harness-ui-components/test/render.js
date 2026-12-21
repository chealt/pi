import { experimental_AstroContainer as AstroContainer } from "astro/container";

const container = await AstroContainer.create();

/**
 * Renders an Astro component to HTML, as a page would on the server, with
 * `slots` as `{ name: html }`.
 */
const render = (component, props = {}, slots = undefined) =>
  container.renderToString(component, { props, slots });

export { render };
