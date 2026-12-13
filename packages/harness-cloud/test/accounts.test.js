import { describe, expect, test } from "bun:test";
import { COOKIE_NAME } from "../src/auth.js";
import { createTestCloud } from "./fakes.js";

const BASE = "https://cloud.test";
const UI = "https://ui.test";

/**
 * A fake `@simplewebauthn/server`: a "response" is `{ id, challenge }`,
 * accepted when it answers the challenge it was issued for.
 */
const fakeWebauthn = () => {
  const calls = [];
  let counter = 0;
  const challenge = () => `challenge-${(counter += 1)}`;
  return {
    calls,
    generateRegistrationOptions: async (options) => {
      calls.push(["registration", options]);
      return { challenge: challenge(), rp: { id: options.rpID }, user: { name: options.userName } };
    },
    verifyRegistrationResponse: async ({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID,
    }) => {
      calls.push(["verify-registration", { expectedOrigin, expectedRPID }]);
      return response.challenge === expectedChallenge
        ? {
            verified: true,
            registrationInfo: {
              credential: { id: response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0 },
            },
          }
        : { verified: false };
    },
    generateAuthenticationOptions: async (options) => ({
      challenge: challenge(),
      rpId: options.rpID,
    }),
    verifyAuthenticationResponse: async ({ response, expectedChallenge, credential }) => ({
      verified: response.challenge === expectedChallenge && response.id === credential.id,
      authenticationInfo: { newCounter: credential.counter + 1 },
    }),
  };
};

const setup = () => {
  const webauthn = fakeWebauthn();
  const cloud = createTestCloud({ env: { UI_ORIGIN: `${UI}/` }, webauthn });
  const call = async (method, path, { body, session } = {}) => {
    const response = await cloud.fetch(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(session === undefined ? {} : { cookie: `${COOKIE_NAME}=${session}` }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    );
    return { status: response.status, body: await response.json() };
  };
  /** Registers a passkey `id`, as a new account or (with `session`) on one. */
  const register = async (id, { username, invite, session } = {}) => {
    const options = await call("POST", "/v1/accounts/register/options", {
      body: { username, invite },
      session,
    });
    if (options.status !== 200) {
      return options;
    }
    return call("POST", "/v1/accounts/register/verify", {
      body: {
        challengeId: options.body.challengeId,
        response: { id, challenge: options.body.options.challenge },
      },
      session,
    });
  };
  const login = async (id) => {
    const options = await call("POST", "/v1/accounts/login/options", { body: {} });
    return call("POST", "/v1/accounts/login/verify", {
      body: {
        challengeId: options.body.challengeId,
        response: { id, challenge: options.body.options.challenge },
      },
    });
  };
  return { cloud, webauthn, call, register, login };
};

describe("passkey accounts", () => {
  test("the first account registers without an invite, for the UI's origin", async () => {
    const { webauthn, register, call } = setup();
    const alice = await register("pk-alice", { username: "Alice" });
    expect(alice.status).toBe(200);
    expect(alice.body).toMatchObject({ username: "alice", maxAge: 604800 });
    const [, options] = webauthn.calls.find(([kind]) => kind === "registration");
    expect(options).toMatchObject({ rpID: "ui.test", userName: "alice", attestationType: "none" });
    expect(webauthn.calls.find(([kind]) => kind === "verify-registration")[1]).toEqual({
      expectedOrigin: UI,
      expectedRPID: "ui.test",
    });

    const me = await call("GET", "/v1/accounts/me", { session: alice.body.session });
    expect(me.body).toMatchObject({ username: "alice", owner: "user:alice" });
    expect(me.body.passkeys.map(({ id }) => id)).toEqual(["pk-alice"]);
    const sessions = await call("GET", "/sessions", { session: alice.body.session });
    expect(sessions.status).toBe(200);
  });

  test("later accounts need a single-use invite", async () => {
    const { register, call } = setup();
    const alice = await register("pk-alice", { username: "alice" });
    expect((await register("pk-bob", { username: "bob" })).status).toBe(403);
    expect((await call("POST", "/v1/invites")).status).toBe(401);

    const invite = await call("POST", "/v1/invites", { session: alice.body.session });
    expect(invite.status).toBe(201);
    const bob = await register("pk-bob", { username: "bob", invite: invite.body.code });
    expect(bob.body.username).toBe("bob");
    expect(
      (await register("pk-carol", { username: "carol", invite: invite.body.code })).status
    ).toBe(403);
  });

  test("usernames are validated and unique", async () => {
    const { register } = setup();
    await register("pk-alice", { username: "alice" });
    expect((await register("pk-x", { username: "a" })).status).toBe(400);
    expect((await register("pk-x", { username: "no spaces" })).status).toBe(400);
    expect((await register("pk-x", { username: "ALICE" })).status).toBe(409);
  });

  test("signs in with any passkey of an account, and adds passkeys", async () => {
    const { register, login, call } = setup();
    const alice = await register("pk-alice", { username: "alice" });
    const signedIn = await login("pk-alice");
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.username).toBe("alice");
    expect((await login("pk-unknown")).status).toBe(401);

    const added = await register("pk-alice-2", { session: alice.body.session });
    expect(added.body.username).toBe("alice");
    expect((await login("pk-alice-2")).body.username).toBe("alice");
    const me = await call("GET", "/v1/accounts/me", { session: alice.body.session });
    expect(me.body.passkeys.map(({ id }) => id)).toEqual(["pk-alice", "pk-alice-2"]);
    expect(me.body.passkeys[0].lastUsedAt).toBeString();
  });

  test("a ceremony answers its own challenge, once", async () => {
    const { call } = setup();
    const options = await call("POST", "/v1/accounts/register/options", {
      body: { username: "alice" },
    });
    const verify = (challenge) =>
      call("POST", "/v1/accounts/register/verify", {
        body: { challengeId: options.body.challengeId, response: { id: "pk", challenge } },
      });
    expect((await verify("forged")).status).toBe(400);
    // The failed attempt used the challenge up.
    expect((await verify(options.body.options.challenge)).status).toBe(400);

    const login = await call("POST", "/v1/accounts/login/options", { body: {} });
    const asRegistration = await call("POST", "/v1/accounts/register/verify", {
      body: { challengeId: login.body.challengeId, response: { id: "pk" } },
    });
    expect(asRegistration.status).toBe(400);
  });

  test("needs UI_ORIGIN", async () => {
    const cloud = createTestCloud({ webauthn: fakeWebauthn() });
    const response = await cloud.fetch(
      new Request(`${BASE}/v1/accounts/login/options`, { method: "POST", body: "{}" })
    );
    expect(response.status).toBe(501);
  });
});
