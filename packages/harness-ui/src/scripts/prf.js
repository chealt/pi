/**
 * The WebAuthn PRF extension (#192): every passkey ceremony asks the
 * authenticator for a secret derived from one fixed app salt, so the same
 * passkey always yields the same 32 bytes. Later steps derive the key that
 * wraps the account's reader key from it (docs/architecture.md, "Reading
 * in the browser"). The output stays in this module's memory: it is never
 * stored, and it is removed from the response before that goes to the
 * server.
 */

/** The app's fixed PRF salt. Changing it changes every passkey's output. */
const PRF_SALT = new TextEncoder().encode("chealt-reader:v1:prf");

/** The ceremony options with the PRF extension added to any others. */
const withPrf = (optionsJSON) => ({
  ...optionsJSON,
  extensions: {
    ...optionsJSON.extensions,
    prf: { eval: { first: PRF_SALT } },
  },
});

const toArrayBuffer = (value) => {
  if (value instanceof ArrayBuffer) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  return null;
};

/**
 * The PRF output of a finished ceremony (`startAuthentication` or
 * `startRegistration`), or null when the authenticator gave none: no PRF
 * support, or (on some authenticators) only `enabled` at registration.
 */
const prfOutput = (response) =>
  toArrayBuffer(response?.clientExtensionResults?.prf?.results?.first);

/** The response without the PRF output, safe to send to the server. */
const withoutPrf = (response) => {
  const { prf: _prf, ...clientExtensionResults } = response.clientExtensionResults ?? {};
  return { ...response, clientExtensionResults };
};

let current = null;

/** The PRF output of this page's last passkey ceremony, or null. */
const currentPrfOutput = () => current;

/** Keeps a ceremony's PRF output for the page, or forgets it with null. */
const setPrfOutput = (output) => {
  current = output ?? null;
};

export { currentPrfOutput, PRF_SALT, prfOutput, setPrfOutput, withoutPrf, withPrf };
