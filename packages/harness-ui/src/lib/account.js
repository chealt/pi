import { HARNESS_URL } from "astro:env/server";
import { SESSION_COOKIE, harnessConfig, harnessFetch, viaBinding } from "./harness.js";

/** A path on this origin to return to after signing in; anything else is `/`. */
const safeReturn = (value) => {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) {
    return "/";
  }
  // Browsers treat backslashes and control characters as URL syntax: `/\evil`
  // or `/` plus a newline plus `/evil` resolve to another origin. Resolve
  // against a placeholder origin and keep only a same-origin path.
  const unsafe = [...value].some((char) => {
    const code = char.codePointAt(0);
    return char === "\\" || code < 0x20 || code === 0x7f;
  });
  if (unsafe) {
    return "/";
  }
  try {
    const url = new URL(value, "https://return.invalid");
    return url.origin === "https://return.invalid" && url.username === "" && url.password === ""
      ? value
      : "/";
  } catch {
    return "/";
  }
};

/**
 * A JSON request to harness-cloud as the user of `request`, through the
 * service binding. Without one, it goes to `HARNESS_URL` with
 * `HARNESS_TOKEN`, as the `/api` proxy does, so a harness without
 * harness-cloud's API answers 404 rather than 401. Rejects with the answer's `error` and `status`, so a
 * `401` sends the user to sign in (see `middleware.js`).
 *
 * @param {Request} request
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [init]
 * @returns {Promise<any>}
 */
const cloud = async (request, path, { method = "GET", body } = {}) => {
  const { token } = harnessConfig();
  const response = await harnessFetch(request)(new URL(path, HARNESS_URL), {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined || viaBinding() ? {} : { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error ?? `harness-cloud answered ${response.status}`), {
      status: response.status,
    });
  }
  return data;
};

/** Keep harness-cloud's session on this origin, where the browser cannot read it. */
const setSession = (cookies, url, { session, maxAge }) =>
  cookies.set(SESSION_COOKIE, session, {
    path: "/",
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    maxAge,
  });

const clearSession = (cookies) => cookies.delete(SESSION_COOKIE, { path: "/" });

export { clearSession, cloud, safeReturn, setSession };
