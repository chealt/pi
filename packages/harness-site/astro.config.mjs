// @ts-check
import { defineConfig } from "astro/config";

// A static site: `astro build` writes it to dist/, which the
// chealt-harness-site Worker serves as its assets (wrangler.jsonc).
export default defineConfig({
  site: "https://harness.chealt.com",
  output: "static",
  trailingSlash: "ignore",
  // Compressing drops the space between text and a link on the next line.
  compressHTML: false,
});
