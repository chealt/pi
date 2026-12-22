const encoder = new TextEncoder();

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const BITBUCKET_ISSUER_TEMPLATE =
  "https://api.bitbucket.org/2.0/workspaces/{workspace}/pipelines-config/identity/oidc";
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
    if (id !== undefined && String(id).toLowerCase() !== String(ownerId ?? "").toLowerCase()) {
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
  jwksUrl,
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) => {
  let jwks;
  const keys = async (refresh) => {
    if (refresh || jwks === undefined || jwks.expires < now()) {
      let uri = jwksUrl;
      if (uri === undefined) {
        const config = await (await fetchImpl(`${issuer}/.well-known/openid-configuration`)).json();
        uri = config.jwks_uri;
      }
      const { keys: list } = await (await fetchImpl(uri)).json();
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

/** The unverified payload of a JWT, or `undefined`. */
const jwtPayload = (token) => {
  try {
    const part = String(token).split(".")[1];
    return part === undefined ? undefined : decodeJson(part);
  } catch {
    return undefined;
  }
};

/** The Bitbucket workspace from a token's claims (or issuer). */
const bitbucketWorkspace = (claims) => {
  for (const value of [claims.workspace, claims.workspace_slug, claims.workspaceSlug]) {
    if (typeof value === "string" && value !== "") {
      return value;
    }
  }
  const issuer = typeof claims.iss === "string" ? claims.iss : "";
  const match = issuer.match(/\/workspaces\/([^/]+)\/pipelines-config\/identity\/oidc/);
  if (match?.[1] !== undefined) {
    return match[1];
  }
  for (const value of [claims.workspace_uuid, claims.workspaceUuid]) {
    if (typeof value === "string" && value !== "") {
      return value;
    }
  }
  return undefined;
};

/**
 * The Bitbucket repository (`workspace/repo`) from a token's claims. Bitbucket
 * OIDC tokens carry the repository UUID (`repositoryUuid`), not its slug; a
 * token may also carry a full `repository_full_name` or a `repository` that is
 * either `workspace/repo` or just the slug.
 */
const bitbucketRepository = (claims) => {
  const workspace = bitbucketWorkspace(claims);
  const values = [
    claims.repository_full_name,
    claims.repositoryFullName,
    claims.repository,
    claims.repository_slug,
    claims.repositorySlug,
    claims.repository_name,
    claims.repositoryName,
    claims.repository_uuid,
    claims.repositoryUuid,
  ];
  let repo;
  for (const value of values) {
    if (typeof value === "string" && value !== "") {
      repo = value;
      break;
    }
    if (value && typeof value === "object") {
      const full = value.full_name ?? value.fullName;
      const name = value.slug ?? value.name ?? value.uuid;
      if (typeof full === "string" && full !== "") {
        repo = full;
        break;
      }
      if (typeof name === "string" && name !== "") {
        repo = name;
        break;
      }
    }
  }
  if (repo === undefined) {
    return undefined;
  }
  if (repo.includes("/")) {
    return repo.toLowerCase();
  }
  return workspace === undefined ? undefined : `${workspace}/${repo}`.toLowerCase();
};

/**
 * Verifies Bitbucket Pipelines OIDC tokens for the workspace in the token.
 * Bitbucket issues each workspace tokens signed by its own issuer, so the
 * verifier resolves the issuer (and JWKS) per workspace; a configured
 * `BITBUCKET_OIDC_ISSUER` (with optional `{workspace}`) overrides the default
 * issuer template, and `BITBUCKET_OIDC_JWKS_URL` skips discovery.
 */
const createBitbucketOidcVerifier = ({
  env = {},
  audience = env.BITBUCKET_OIDC_AUDIENCE || env.OIDC_AUDIENCE || DEFAULT_AUDIENCE,
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) => {
  const verifiers = new Map();
  const forIssuer = (issuer, workspace) => {
    const fill = (value) =>
      workspace === undefined
        ? value
        : value.replaceAll("{workspace}", encodeURIComponent(workspace));
    const resolvedIssuer = fill(issuer);
    const resolvedJwks = env.BITBUCKET_OIDC_JWKS_URL
      ? fill(env.BITBUCKET_OIDC_JWKS_URL)
      : undefined;
    const key = `${resolvedIssuer}\n${resolvedJwks ?? ""}\n${audience}`;
    let verifier = verifiers.get(key);
    if (verifier === undefined) {
      verifier = createOidcVerifier({
        issuer: resolvedIssuer,
        audience,
        jwksUrl: resolvedJwks,
        fetch: fetchImpl,
        now,
      });
      verifiers.set(key, verifier);
    }
    return verifier;
  };
  return async (token) => {
    const unverified = jwtPayload(token);
    if (unverified === undefined) {
      throw new Error("not a JWT");
    }
    const workspace = bitbucketWorkspace(unverified);
    const issuerOverride = env.BITBUCKET_OIDC_ISSUER;
    const issuerTemplate = issuerOverride || BITBUCKET_ISSUER_TEMPLATE;
    if (workspace === undefined && issuerTemplate.includes("{workspace}")) {
      throw new Error("missing workspace claim");
    }
    const claims = await forIssuer(issuerTemplate, workspace)(token);
    const verifiedWorkspace = bitbucketWorkspace(claims);
    const repository = bitbucketRepository(claims);
    if (verifiedWorkspace === undefined) {
      throw new Error("missing workspace claim");
    }
    if (repository === undefined) {
      throw new Error("missing repository claim");
    }
    return { ...claims, workspace: verifiedWorkspace, repository };
  };
};

export {
  ACTIONS_TOKEN_TTL_MS,
  COOKIE_NAME,
  COOKIE_TTL_MS,
  BITBUCKET_ISSUER_TEMPLATE,
  base64url,
  bitbucketRepository,
  bitbucketWorkspace,
  fromBase64url,
  cookie,
  createBitbucketOidcVerifier,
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
