import { HARNESS_TOKEN, HARNESS_URL } from "astro:env/server";
import { createHarnessClient } from "@chealt/pi-ui-components/client";

/** The harness server's URL and token, from the runtime env. Server only. */
const harnessConfig = () => ({ baseUrl: HARNESS_URL, token: HARNESS_TOKEN || undefined });

/** A harness client for pages and endpoints. */
const harnessClient = () => createHarnessClient(harnessConfig());

export { harnessClient, harnessConfig };
