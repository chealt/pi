import { HARNESS_URL } from "astro:env/server";
import { harnessBinding } from "#upstream";
import { SESSION_COOKIE } from "./harness.js";

/** A path on this origin to return to after sign-in; anything else is `/`. */
const safeReturn = (value) =>
  typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";

const notFound = () => new Response("Not found", { status: 404 });

/**
 * `/auth/login?return=`: sign in on harness-cloud with its GitHub OAuth app,
 * returning to `/auth/handoff` here. Only on the Worker; the Node build
 * against harness-server has no sign-in.
 */
const login = ({ url, redirect }) => {
  if (harnessBinding() === undefined) {
    return notFound();
  }
  const handoff = new URL("/auth/handoff", url.origin);
  handoff.searchParams.set("return", safeReturn(url.searchParams.get("return")));
  const target = new URL("/auth/github/login", HARNESS_URL);
  target.searchParams.set("return", String(handoff));
  return redirect(String(target), 302);
};

/**
 * `/auth/handoff?code=&return=`: exchange harness-cloud's single-use code
 * for the session, through the service binding, and keep it in harness-cloud's
 * session cookie on this origin.
 */
const handoff = async ({ url, cookies, redirect }) => {
  const binding = harnessBinding();
  if (binding === undefined) {
    return notFound();
  }
  const response = await binding.fetch(new URL("/v1/auth/handoff", HARNESS_URL), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: url.searchParams.get("code") ?? "" }),
  });
  if (!response.ok) {
    return new Response("The sign-in expired; try again.", { status: 400 });
  }
  const { session, maxAge } = await response.json();
  cookies.set(SESSION_COOKIE, session, {
    path: "/",
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    maxAge,
  });
  return redirect(safeReturn(url.searchParams.get("return")), 302);
};

/** `POST /auth/logout`: forget the session on this origin. */
const logout = ({ cookies, redirect }) => {
  cookies.delete(SESSION_COOKIE, { path: "/" });
  return redirect("/", 303);
};

export { handoff, login, logout, safeReturn };
