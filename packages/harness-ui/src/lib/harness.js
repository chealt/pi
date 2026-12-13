import { HARNESS_TOKEN, HARNESS_URL } from "astro:env/server";
import { createHarnessClient } from "@chealt/harness-ui-components/client";
import { harnessBinding } from "#upstream";

/** harness-cloud's session cookie: the signed-in user, forwarded upstream. */
const SESSION_COOKIE = "chealt_session";

/** The harness server's URL and token, from the runtime env. Server only. */
const harnessConfig = () => ({ baseUrl: HARNESS_URL, token: HARNESS_TOKEN || undefined });

/** Whether this is the Worker build bound to harness-cloud. */
const viaBinding = () => harnessBinding() !== undefined;

/** The user's harness-cloud session cookie in `request`, as a `cookie` header value. */
const sessionCookie = (request) =>
  request?.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));

/**
 * A `fetch` to the harness: through the service binding when there is one,
 * carrying the signed-in user's session cookie from `request`, so
 * harness-cloud answers as that user.
 */
const harnessFetch =
  (request) =>
  (input, init = {}) => {
    const headers = new Headers(init.headers);
    const cookie = sessionCookie(request);
    if (cookie !== undefined) {
      headers.set("cookie", cookie);
    }
    const binding = harnessBinding();
    return binding === undefined
      ? fetch(input, { ...init, headers })
      : binding.fetch(input, { ...init, headers });
  };

/** A harness client for pages and endpoints, acting as the user of `request`. */
const harnessClient = (request) =>
  createHarnessClient({ ...harnessConfig(), fetch: harnessFetch(request) });

export { SESSION_COOKIE, harnessClient, harnessConfig, harnessFetch, sessionCookie, viaBinding };
