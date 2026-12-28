// @ts-check
import { fileURLToPath } from "node:url";
import { defineConfig, envField } from "astro/config";

/**
 * The adapter comes from `HARNESS_UI_ADAPTER` at build time: `node` (the
 * default; a standalone server that runs under Bun or Node) or
 * `cloudflare` (a Worker). Nothing else differs between the two.
 *
 * @param {string} name
 */
const adapter = async (name) => {
  if (name === "cloudflare") {
    const { default: cloudflare } = await import("@astrojs/cloudflare");
    // No Astro sessions or image transforms: the app uses neither, so the
    // Worker needs no KV namespace or Images binding.
    return cloudflare({ imageService: "passthrough" });
  }
  if (name === "node") {
    const { default: node } = await import("@astrojs/node");
    return node({ mode: "standalone" });
  }
  throw new Error(`HARNESS_UI_ADAPTER must be "node" or "cloudflare", not "${name}"`);
};

/**
 * Hosts the Node server answers as: Astro trusts the `Host` header only for
 * these, which form posts' origin check needs. Add more, comma-separated,
 * with `HARNESS_UI_ALLOWED_HOSTS` at build time.
 */
const allowedDomains = [
  "localhost",
  "127.0.0.1",
  ...(process.env.HARNESS_UI_ALLOWED_HOSTS ?? "").split(","),
]
  .map((hostname) => hostname.trim())
  .filter(Boolean)
  .map((hostname) => ({ hostname }));

const adapterName = process.env.HARNESS_UI_ADAPTER ?? "node";

/**
 * Declares the charset of stylesheets with non-ASCII characters: minifying
 * turns CSS escapes into them, and Workers serve CSS without a charset, so
 * "›" could show as "â€º".
 *
 * @type {Extract<NonNullable<NonNullable<import("astro").ViteUserConfig["plugins"]>[number]>, { name: string }>}
 */
const cssCharset = {
  name: "css-charset",
  enforce: "post",
  generateBundle: {
    order: "post",
    handler(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type === "asset" && file.fileName.endsWith(".css")) {
          const css =
            typeof file.source === "string" ? file.source : new TextDecoder().decode(file.source);
          if (/[^\0-\x7f]/.test(css) && !css.startsWith("@charset")) {
            file.source = `@charset "utf-8";${css}`;
          }
        }
      }
    },
  },
};

export default defineConfig({
  output: "server",
  session: false,
  security: { allowedDomains },
  adapter: await adapter(adapterName),
  vite: {
    plugins: [cssCharset],
    resolve: {
      // How the server reaches the harness: the service binding on the Worker.
      alias: {
        "#upstream": fileURLToPath(
          new URL(`./src/lib/upstream.${adapterName}.js`, import.meta.url)
        ),
      },
    },
  },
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
      // Issue sources for /issues: all server-only, never exposed to the browser.
      GITHUB_TOKEN: envField.string({ context: "server", access: "secret", optional: true }),
      GITHUB_REPOSITORY: envField.string({ context: "server", access: "secret", optional: true }),
      GITHUB_API_URL: envField.string({
        context: "server",
        access: "secret",
        default: "https://api.github.com",
      }),
      LINEAR_API_KEY: envField.string({ context: "server", access: "secret", optional: true }),
      LINEAR_TEAM: envField.string({ context: "server", access: "secret", optional: true }),
      LINEAR_PROJECT: envField.string({ context: "server", access: "secret", optional: true }),
      LINEAR_API_URL: envField.string({
        context: "server",
        access: "secret",
        default: "https://api.linear.app/graphql",
      }),
      JIRA_BASE_URL: envField.string({ context: "server", access: "secret", optional: true }),
      JIRA_EMAIL: envField.string({ context: "server", access: "secret", optional: true }),
      JIRA_API_TOKEN: envField.string({ context: "server", access: "secret", optional: true }),
      JIRA_JQL: envField.string({ context: "server", access: "secret", optional: true }),
      JIRA_PROJECT: envField.string({ context: "server", access: "secret", optional: true }),
      // Pull requests and Pipelines for the dashboard, as server-only.
      BITBUCKET_EMAIL: envField.string({ context: "server", access: "secret", optional: true }),
      BITBUCKET_API_TOKEN: envField.string({ context: "server", access: "secret", optional: true }),
      BITBUCKET_REPOSITORY: envField.string({
        context: "server",
        access: "secret",
        optional: true,
      }),
      BITBUCKET_API_URL: envField.string({
        context: "server",
        access: "secret",
        default: "https://api.bitbucket.org/2.0",
      }),
    },
  },
});
