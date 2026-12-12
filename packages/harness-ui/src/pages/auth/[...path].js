import { harnessBinding } from "#upstream";

/**
 * Sign-in on the UI's own origin: GitHub OAuth (`/auth/github/login`,
 * `/auth/github/callback`, `POST /auth/logout`) and the CLI's device
 * approval page (`/device`) are harness-cloud's, forwarded through the
 * service binding with the UI's URL, so harness-cloud sets its session
 * cookie on this origin and uses the UI's OAuth app. Without a binding (the
 * Node build against harness-server) there is no sign-in: `404`.
 */
const FORWARDED_HEADERS = ["accept", "content-type", "cookie", "origin"];

const forward = async ({ request }) => {
  const binding = harnessBinding();
  if (binding === undefined) {
    return new Response("Not found", { status: 404 });
  }
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const response = await binding.fetch(request.url, {
    method: request.method,
    headers,
    body: hasBody ? await request.arrayBuffer() : undefined,
    redirect: "manual",
  });
  const responseHeaders = new Headers();
  for (const name of ["content-type", "cache-control", "location"]) {
    const value = response.headers.get(name);
    if (value !== null) {
      responseHeaders.set(name, value);
    }
  }
  for (const cookie of response.headers.getSetCookie()) {
    responseHeaders.append("set-cookie", cookie);
  }
  return new Response(response.body, { status: response.status, headers: responseHeaders });
};

export { forward, forward as GET, forward as POST };
