const trimSlash = (url) => String(url).replace(/\/+$/, "");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Device-code login against the cloud sync server: asks for a code, calls
 * `onCode({ userCode, verificationUri, verificationUriComplete })` so the
 * user can approve it in a browser, then polls until the server issues an
 * API token. Resolves to `{ token, tokenId }`. Runtime-agnostic.
 */
const deviceLogin = async ({
  url,
  label,
  onCode = () => {},
  fetch: fetchImpl = globalThis.fetch,
  sleep = wait,
}) => {
  const base = trimSlash(url);
  const post = async (path, body) => {
    const response = await fetchImpl(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    return { response, body: await response.json().catch(() => ({})) };
  };
  const start = await post("/v1/auth/device", { label });
  if (!start.response.ok) {
    throw new Error(`The sync server refused the login (${start.response.status})`);
  }
  const { deviceCode, userCode, verificationUri, verificationUriComplete, expiresIn } = start.body;
  let interval = (start.body.interval ?? 5) * 1000;
  await onCode({ userCode, verificationUri, verificationUriComplete, expiresIn });
  for (;;) {
    await sleep(interval);
    const poll = await post("/v1/auth/device/token", { deviceCode });
    if (poll.response.ok) {
      return { token: poll.body.token, tokenId: poll.body.tokenId };
    }
    if (poll.body.code === "slow_down") {
      interval += 5000;
    } else if (poll.body.code !== "authorization_pending") {
      throw new Error(poll.body.error ?? `The login failed (${poll.response.status})`);
    }
  }
};

export { deviceLogin };
