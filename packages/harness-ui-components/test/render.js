import { experimental_AstroContainer as AstroContainer } from "astro/container";

const container = await AstroContainer.create();

/** Renders an Astro component to HTML, as a page would on the server. */
const render = (component, props = {}) => container.renderToString(component, { props });

export { render };
