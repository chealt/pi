import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { prfOutput, setPrfOutput, withoutPrf, withPrf } from "./prf.js";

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
  return post("/auth/passkey/register/verify", {
    challengeId,
    response: withoutPrf(response),
  });
};

const login = async () => {
  const { challengeId, options } = await post("/auth/passkey/login/options", {});
  const response = await startAuthentication({ optionsJSON: withPrf(options) });
  setPrfOutput(prfOutput(response));
  return post("/auth/passkey/login/verify", {
    challengeId,
    response: withoutPrf(response),
  });
};

for (const form of document.querySelectorAll("form[data-passkey]")) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const alert = form.querySelector("[role=alert]");
    const button = form.querySelector("button");
    button?.setAttribute("disabled", "");
    try {
      const fields = Object.fromEntries(new FormData(form));
      await (form.dataset.passkey === "login" ? login() : register(fields));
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
