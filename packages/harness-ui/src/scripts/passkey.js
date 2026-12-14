import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { currentPrfOutput, prfOutput, setPrfOutput, withoutPrf, withPrf } from "./prf.js";
import { addPasskeyWrap, clearReaderKey, loadReaderKey, unlockReaderKey } from "./reader-key.js";

/**
 * Passkey forms: `<form data-passkey="login|register">`. Submitting runs
 * the ceremony against `/auth/passkey/*` and then goes to the form's
 * `data-return` (or reloads). Errors show in the form's `[role=alert]`.
 */
const post = async (path, body) => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error ?? `The request failed (${response.status})`);
  }
  return data;
};

const register = async (fields) => {
  const { challengeId, options } = await post("/auth/passkey/register/options", fields);
  const response = await startRegistration({ optionsJSON: withPrf(options) });
  setPrfOutput(prfOutput(response));
  const result = await post("/auth/passkey/register/verify", {
    challengeId,
    response: withoutPrf(response),
  });
  return { ...result, credentialId: response.id };
};

const login = async () => {
  const { challengeId, options } = await post("/auth/passkey/login/options", {});
  const response = await startAuthentication({ optionsJSON: withPrf(options) });
  setPrfOutput(prfOutput(response));
  const result = await post("/auth/passkey/login/verify", {
    challengeId,
    response: withoutPrf(response),
  });
  return { ...result, credentialId: response.id };
};

for (const form of document.querySelectorAll("form[data-passkey]")) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const alert = form.querySelector("[role=alert]");
    const button = form.querySelector("button");
    button?.setAttribute("disabled", "");
    try {
      const fields = Object.fromEntries(new FormData(form));
      const { username, credentialId } = await (form.dataset.passkey === "login"
        ? login()
        : register(fields));
      // Unlock (or, on the first PRF sign-in, create) before navigating: the
      // PRF output doesn't survive the page.
      const prf = currentPrfOutput();
      if (prf !== null && username) {
        // A passkey added while the key is unlocked gets its own copy;
        // unlocking would clear the key it needs.
        const adding =
          form.dataset.passkey !== "login" && (await loadReaderKey(username).catch(() => null));
        await (adding ? addPasskeyWrap : unlockReaderKey)({
          userId: username,
          prfOutput: prf,
          credentialId,
        }).catch((error) => console.warn("Could not unlock or wrap the reader key:", error));
      }
      if (form.dataset.return) {
        location.assign(form.dataset.return);
      } else {
        location.reload();
      }
    } catch (error) {
      if (alert) {
        alert.textContent = error.message;
        alert.hidden = false;
      }
    } finally {
      button?.removeAttribute("disabled");
    }
  });
}

// Signing out forgets the unlocked reader key before the form posts.
for (const form of document.querySelectorAll('form[action="/auth/logout"]')) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await clearReaderKey().catch(() => {});
    form.submit();
  });
}
