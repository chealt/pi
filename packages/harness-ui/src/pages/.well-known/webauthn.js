/**
 * WebAuthn related origins: the origins that may use passkeys whose relying
 * party ID is this host. The passkeys belong to the UI's first host,
 * chealt-harness-ui.chealt.workers.dev (harness-cloud's PASSKEY_RP_ID), and
 * this lists the UI's current origin so they work there. Browsers fetch it
 * from the relying party's host; on other hosts it is unused.
 */
const RELATED_ORIGINS = ["https://app.harness.chealt.com"];

const prerender = false;

const GET = () =>
  Response.json(
    { origins: RELATED_ORIGINS },
    { headers: { "cache-control": "public, max-age=3600" } }
  );

export { GET, prerender };
