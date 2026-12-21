const encoder = new TextEncoder();

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const DEFAULT_AUDIENCE = "chealt-harness-sync";
const ACTIONS_TOKEN_TTL_MS = 60 * 60 * 1000;
const COOKIE_NAME = "chealt_session";
const COOKIE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const JWKS_TTL_MS = 60 * 60 * 1000;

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

/** Whether `owner/repo` is allowed by a list like `chealt/pi, chealt/*`. */
const repositoryAllowed = (allowed, repository) =>
  String(allowed ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .some((pattern) => {
      const [owner, repo] = pattern.toLowerCase().split("/");
      const [actualOwner, actualRepo] = String(repository).toLowerCase().split("/");
      return owner === actualOwner && (repo === "*" || repo === actualRepo);
    });

/**
 * The harness-cloud owner a repository's GitHub Actions act as, from a list
 * like `chealt/pi=github:alice, chealt/*@123=github:chealt`. A pattern is
 * `owner/repo` or `owner/*`, optionally pinned to the `repository_owner_id`
 * claim with `@id`. The first match wins; `undefined` when none matches.
 */
const repositoryOwner = (mapping, { repository, repository_owner_id: ownerId } = {}) => {
  for (const pair of String(mapping ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)) {
    const separator = pair.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const [pattern, id] = pair.slice(0, separator).split("@");
    const owner = pair.slice(separator + 1).trim();
    if (!owner || !repositoryAllowed(pattern, repository)) {
      continue;
    }
    if (id !== undefined && String(id) !== String(ownerId ?? "")) {
      continue;
    }
    return owner.toLowerCase();
  }
  return undefined;
};

const decodeJson = (part) => JSON.parse(new TextDecoder().decode(fromBase64url(part)));

/**
 * Verifies GitHub Actions OIDC tokens (RS256 JWTs) against GitHub's JWKS,
 * cached for an hour. Returns the claims, or throws.
 */
const createOidcVerifier = ({
  issuer = GITHUB_ISSUER,
  audience = DEFAULT_AUDIENCE,
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) => {
  let jwks;
  const keys = async (refresh) => {
    if (refresh || jwks === undefined || jwks.expires < now()) {
      const config = await (await fetchImpl(`${issuer}/.well-known/openid-configuration`)).json();
      const { keys: list } = await (await fetchImpl(config.jwks_uri)).json();
      jwks = { keys: list, expires: now() + JWKS_TTL_MS };
    }
    return jwks.keys;
  };

  return async (token) => {
    const parts = String(token).split(".");
    if (parts.length !== 3) {
      throw new Error("not a JWT");
    }
    const header = decodeJson(parts[0]);
    if (header.alg !== "RS256") {
      throw new Error(`unsupported algorithm ${header.alg}`);
    }
    let jwk = (await keys(false)).find((key) => key.kid === header.kid);
    jwk ??= (await keys(true)).find((key) => key.kid === header.kid);
    if (jwk === undefined) {
      throw new Error("unknown signing key");
    }
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      fromBase64url(parts[2]),
      encoder.encode(`${parts[0]}.${parts[1]}`)
    );
    if (!valid) {
      throw new Error("bad signature");
    }
    const claims = decodeJson(parts[1]);
    const seconds = now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || !audiences.includes(audience)) {
      throw new Error("wrong issuer or audience");
    }
    if (!(claims.exp > seconds) || (claims.nbf !== undefined && claims.nbf > seconds + 60)) {
      throw new Error("expired");
    }
    return claims;
  };
};

export {
  ACTIONS_TOKEN_TTL_MS,
  COOKIE_NAME,
  COOKIE_TTL_MS,
  base64url,
  fromBase64url,
  cookie,
  createOidcVerifier,
  randomToken,
  readCookie,
  repositoryAllowed,
  repositoryOwner,
  safeEqual,
  sha256,
  sign,
  verifySigned,
};
