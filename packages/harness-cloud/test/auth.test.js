import { describe, expect, test } from "bun:test";

import { base64url, createOidcVerifier, sign, verifySigned } from "../src/auth.js";

const issuer = "https://token.actions.githubusercontent.com";
const rsa = () =>
  crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
const encode = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
const nowMs = Date.parse("2026-06-01T00:00:00Z");
const nowS = nowMs / 1000;

const jwt = async (privateKey, claims = {}, header = {}) => {
  const body = `${encode({ alg: "RS256", kid: "k1", ...header })}.${encode({
    iss: issuer,
    aud: "chealt-harness-sync",
    exp: nowS + 300,
    repository: "chealt/pi",
    ...claims,
  })}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(body)
  );
  return `${body}.${base64url(signature)}`;
};

const setup = async () => {
  const pair = await rsa();
  const state = {
    keys: [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }],
  };
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith("/.well-known/openid-configuration")) {
      return Response.json({ jwks_uri: `${issuer}/.well-known/jwks` });
    }
    return Response.json({ keys: state.keys });
  };
  let now = nowMs;
  const clock = { set: (value) => (now = value) };
  const verify = createOidcVerifier({ fetch, now: () => now });
  return { pair, state, calls, verify, clock };
};

describe("createOidcVerifier", () => {
  test("accepts a valid token and returns the repository claim", async () => {
    const { pair, verify } = await setup();
    const claims = await verify(await jwt(pair.privateKey));
    expect(claims.repository).toBe("chealt/pi");
  });

  test("honours a configured audience", async () => {
    const { pair } = await setup();
    const fetch = async (url) =>
      String(url).endsWith("openid-configuration")
        ? Response.json({ jwks_uri: `${issuer}/.well-known/jwks` })
        : Response.json({
            keys: [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }],
          });
    const verify = createOidcVerifier({ audience: "custom", fetch, now: () => nowMs });
    expect((await verify(await jwt(pair.privateKey, { aud: ["x", "custom"] }))).aud).toEqual([
      "x",
      "custom",
    ]);
    await expect(verify(await jwt(pair.privateKey))).rejects.toThrow("audience");
  });

  test("rejects wrong issuer, audience, expiry and not-before", async () => {
    const { pair, verify } = await setup();
    const key = pair.privateKey;
    await expect(verify(await jwt(key, { iss: "https://evil" }))).rejects.toThrow("issuer");
    await expect(verify(await jwt(key, { aud: "other" }))).rejects.toThrow("audience");
    await expect(verify(await jwt(key, { exp: nowS - 1 }))).rejects.toThrow("expired");
    await expect(verify(await jwt(key, { nbf: nowS + 3600 }))).rejects.toThrow("expired");
    expect((await verify(await jwt(key, { nbf: nowS - 10 }))).repository).toBe("chealt/pi");
  });

  test("rejects bad signatures, other algorithms and malformed tokens", async () => {
    const { verify } = await setup();
    const other = await rsa();
    await expect(verify(await jwt(other.privateKey))).rejects.toThrow("bad signature");
    await expect(verify(await jwt(other.privateKey, {}, { alg: "HS256" }))).rejects.toThrow(
      "unsupported algorithm"
    );
    await expect(verify("a.b")).rejects.toThrow("not a JWT");
    await expect(verify(await jwt(other.privateKey, {}, { kid: "nope" }))).rejects.toThrow(
      "unknown signing key"
    );
  });

  test("caches the JWKS and refreshes on unknown keys or expiry", async () => {
    const { pair, state, calls, verify, clock } = await setup();
    await verify(await jwt(pair.privateKey));
    await verify(await jwt(pair.privateKey));
    expect(calls.length).toBe(2);

    const rotated = await rsa();
    state.keys = [
      ...state.keys,
      { ...(await crypto.subtle.exportKey("jwk", rotated.publicKey)), kid: "k2" },
    ];
    await verify(await jwt(rotated.privateKey, {}, { kid: "k2" }));
    expect(calls.length).toBe(4);

    clock.set(nowMs + 2 * 60 * 60 * 1000);
    await verify(await jwt(pair.privateKey, { exp: nowS + 3 * 3600 }));
    expect(calls.length).toBe(6);
  });
});

describe("verifySigned", () => {
  test("refuses a missing or empty secret, and accepts a signed value", async () => {
    const signed = await sign("test-secret", { user: "alice" });
    expect(await verifySigned("", signed)).toBeUndefined();
    expect(await verifySigned("   ", signed)).toBeUndefined();
    expect(await verifySigned(undefined, signed)).toBeUndefined();
    expect(await verifySigned("test-secret", signed)).toMatchObject({ user: "alice" });
  });
});
