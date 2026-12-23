const encoder = new TextEncoder();

const COOKIE_NAME = "chealt_session";
const COOKIE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const base64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const fromBase64url = (text) => {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

const randomToken = (bytes = 32) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

const sha256 = async (text) =>
  base64url(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

/** Compare two strings without leaking where they differ. */
const safeEqual = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

const hmacKey = (secret) =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);

const hmac = async (secret, text) =>
  base64url(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(text)));

/** A signed value: `<base64url(json)>.<hmac>`, with an expiry. */
const sign = async (secret, payload, { ttlMs = COOKIE_TTL_MS, now = Date.now() } = {}) => {
  const body = base64url(encoder.encode(JSON.stringify({ ...payload, exp: now + ttlMs })));
  return `${body}.${await hmac(secret, body)}`;
};

const verifySigned = async (secret, value, { now = Date.now() } = {}) => {
  if (typeof value !== "string" || typeof secret !== "string" || secret.trim() === "") {
    return undefined;
  }
  const [body, signature] = value.split(".");
  if (!body || !signature || !safeEqual(await hmac(secret, body), signature)) {
    return undefined;
  }
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
    return payload.exp > now ? payload : undefined;
  } catch {
    return undefined;
  }
};

const readCookie = (request, name) => {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) {
      return value.join("=");
    }
  }
  return undefined;
};

const cookie = (name, value, { maxAge, path = "/" } = {}) =>
  `${name}=${value}; Path=${path}; HttpOnly; Secure; SameSite=Lax${maxAge === undefined ? "" : `; Max-Age=${maxAge}`}`;

export {
  COOKIE_NAME,
  COOKIE_TTL_MS,
  base64url,
  fromBase64url,
  cookie,
  randomToken,
  readCookie,
  safeEqual,
  sha256,
  sign,
  verifySigned,
};
