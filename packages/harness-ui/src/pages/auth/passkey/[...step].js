import { viaBinding } from "../../../lib/harness.js";
import { cloud, setSession } from "../../../lib/account.js";

/**
 * The browser's half of the passkey ceremonies, relayed to harness-cloud
 * as the current user (adding a passkey needs one). A finished ceremony
 * keeps the session in a cookie and answers only `{ username }`: the
 * session value never reaches the page.
 */
const STEPS = {
  "register/options": "/v1/accounts/register/options",
  "register/verify": "/v1/accounts/register/verify",
  "login/options": "/v1/accounts/login/options",
  "login/verify": "/v1/accounts/login/verify",
};

const POST = async ({ params, request, cookies, url }) => {
  const path = STEPS[params.step ?? ""];
  if (!viaBinding() || path === undefined) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  const body = await request.json().catch(() => ({}));
  try {
    const answer = await cloud(request, path, { method: "POST", body });
    if (typeof answer.session !== "string") {
      return Response.json(answer);
    }
    setSession(cookies, url, answer);
    return Response.json({ username: answer.username });
  } catch (error) {
    return Response.json({ error: error.message }, { status: error.status ?? 500 });
  }
};

export { POST };
