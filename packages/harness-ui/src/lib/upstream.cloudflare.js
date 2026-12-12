import { env } from "cloudflare:workers";

/**
 * The Worker build reaches harness-cloud through the `HARNESS` service
 * binding when it has one, not over the public internet.
 */
const harnessBinding = () => env.HARNESS;

export { harnessBinding };
