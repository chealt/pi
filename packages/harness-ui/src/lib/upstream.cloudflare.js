import { env } from "cloudflare:workers";

/**
 * The Worker build reaches harness-cloud through the `HARNESS` service
 * binding when it has one, not over the public internet.
 */
const harnessBinding = () => env.HARNESS;

/** CI's Playwright reports, under reports/ (src/pages/reports/[...path].js). */
const reportsBucket = () => env.REPORTS;

export { harnessBinding, reportsBucket };
