import { HARNESS_URL } from "astro:env/server";
import { SESSION_COOKIE, harnessFetch, sessionCookie } from "./harness.js";

/** A path on this origin to return to after signing in; anything else is `/`. */
const safeReturn = (value) =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";

/**
 * A JSON request to harness-cloud as the user of `request`, through the
 * service binding. Rejects with the answer's `error` and `status`, so a
 * `401` sends the user to sign in (see `middleware.js`).
 *
 * @param {Request} request
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [init]
 * @returns {Promise<any>}
 */
const cloud = async (request, path, { method = "GET", body } = {}) => {
  const response = await harnessFetch(request)(new URL(path, HARNESS_URL), {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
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

/**
 * The signed-in user of `request` (`{ username }`), or `undefined` when
 * nobody is signed in or the session has expired. Never throws.
 *
 * @param {Request} request
 * @returns {Promise<{ username: string } | undefined>}
 */
const currentUser = async (request) => {
  if (sessionCookie(request) === undefined) {
    return undefined;
  }
  try {
    const me = await cloud(request, "/v1/accounts/me");
    return typeof me?.username === "string" ? me : undefined;
  } catch {
    return undefined;
  }
};

const clearSession = (cookies) => cookies.delete(SESSION_COOKIE, { path: "/" });

export { clearSession, cloud, currentUser, safeReturn, setSession };
