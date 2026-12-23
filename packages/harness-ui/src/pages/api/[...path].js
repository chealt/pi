import { harnessConfig, harnessFetch } from "../../lib/harness.js";

/**
 * Proxies the browser's API calls and event streams to the harness server,
 * adding the token on the server, so the browser never holds it. On the
 * Worker, it goes through the service binding as the signed-in user.
 */
const FORWARDED_HEADERS = ["content-type", "last-event-id", "accept"];

/**
 * Paths the browser can't reach: harness-cloud's issue tracker settings,
 * whose credentials route answers the tokens (only the UI's server reads
 * them, issue-config.js).
 */
const isPrivate = (url) => {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Malformed escapes can't name the route upstream either.
  }
  return /\/v1\/+issue-sources(\/|$)/i.test(path);
};

const proxy = async ({ params, request, url }) => {
  const { baseUrl, token } = harnessConfig();
  const target = new URL(`${baseUrl.replace(/\/+$/, "")}/${params.path ?? ""}`);
  if (isPrivate(target)) {
    return new Response("Not found", { status: 404 });
  }
  for (const [name, value] of url.searchParams) {
    if (name !== "token") {
      target.searchParams.append(name, value);
    }
  }
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  if (token !== undefined) {
    headers.set("authorization", `Bearer ${token}`);
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const response = await harnessFetch(request)(target, {
    method: request.method,
    headers,
    body: hasBody ? await request.text() : undefined,
    signal: request.signal,
  });
  const responseHeaders = new Headers();
  for (const name of ["content-type", "cache-control"]) {
    const value = response.headers.get(name);
    if (value !== null) {
      responseHeaders.set(name, value);
    }
  }
  return new Response(response.body, {
    status: response.status,
    headers: responseHeaders,
  });
};

export { proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
