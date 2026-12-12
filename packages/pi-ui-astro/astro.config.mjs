// @ts-check
import { defineConfig, envField } from "astro/config";

/**
 * The adapter comes from `PI_UI_ADAPTER` at build time: `node` (the
 * default; a standalone server that runs under Bun or Node) or
 * `cloudflare` (a Worker). Nothing else differs between the two.
 *
 * @param {string} name
 */
const adapter = async (name) => {
  if (name === "cloudflare") {
    const { default: cloudflare } = await import("@astrojs/cloudflare");
    return cloudflare();
  }
  if (name === "node") {
    const { default: node } = await import("@astrojs/node");
    return node({ mode: "standalone" });
  }
  throw new Error(`PI_UI_ADAPTER must be "node" or "cloudflare", not "${name}"`);
};

/**
 * Hosts the Node server answers as: Astro trusts the `Host` header only for
 * these, which form posts' origin check needs. Add more, comma-separated,
 * with `PI_UI_ALLOWED_HOSTS` at build time.
 */
const allowedDomains = [
  "localhost",
  "127.0.0.1",
  ...(process.env.PI_UI_ALLOWED_HOSTS ?? "").split(","),
]
  .map((hostname) => hostname.trim())
  .filter(Boolean)
  .map((hostname) => ({ hostname }));

export default defineConfig({
  output: "server",
  security: { allowedDomains },
  adapter: await adapter(process.env.PI_UI_ADAPTER ?? "node"),
  env: {
    // Read at runtime, on the server only: the browser talks to the
    // harness through this app's /api proxy and never sees the token.
    schema: {
      HARNESS_URL: envField.string({
        context: "server",
        access: "secret",
        default: "http://127.0.0.1:4317",
      }),
      HARNESS_TOKEN: envField.string({ context: "server", access: "secret", optional: true }),
    },
  },
});
