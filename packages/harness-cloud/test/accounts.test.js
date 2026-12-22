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
    verifyAuthenticationResponse: async ({
      response,
      expectedChallenge,
      expectedOrigin,
      expectedRPID,
      credential,
    }) => {
      calls.push(["verify-authentication", { expectedOrigin, expectedRPID }]);
      return {
        verified: response.challenge === expectedChallenge && response.id === credential.id,
        authenticationInfo: { newCounter: credential.counter + 1 },
      };
    },
  };
};

const setup = (env = {}) => {
  const webauthn = fakeWebauthn();
  const sent = [];
  let clock = Date.parse("2026-12-14T00:00:00Z");
  const cloud = createTestCloud({
    env: { UI_ORIGIN: `${UI}/`, ...env },
    webauthn,
    sendEmail: async (message) => {
      sent.push(message);
    },
    now: () => clock,
  });
  const advance = (ms) => {
    clock += ms;
  };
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
  /** Asks for a confirmation link for `email`, answering the link's token. */
  const confirm = async (email) => {
    const before = sent.length;
    const answer = await call("POST", "/v1/accounts/email", { body: { email } });
    const message = sent[before];
    const link = message === undefined ? undefined : message.text.match(/https:\S+/)[0];
    return {
      ...answer,
      message,
      link,
      verify: link === undefined ? undefined : new URL(link).searchParams.get("verify"),
    };
  };
  /**
   * Registers a passkey `id`: with `session` on that account; else a new
   * account, confirming `email` (default `<username>@example.com`) unless
   * `verify` is given.
   */
  const register = async (id, { username, email, verify, session } = {}) => {
    const token =
      session !== undefined || verify !== undefined
        ? verify
        : (await confirm(email ?? `${String(username).toLowerCase()}@example.com`)).verify;
    const options = await call("POST", "/v1/accounts/register/options", {
      body: { username, verify: token },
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
  return { cloud, webauthn, sent, advance, call, confirm, register, login };
};

describe("passkey accounts", () => {
  test("an account registers with a confirmed email, for the UI's origin", async () => {
    const { webauthn, register, call } = setup();
    const alice = await register("pk-alice", { username: "Alice" });
    expect(alice.status).toBe(200);
    expect(alice.body).toMatchObject({ username: "alice", maxAge: 604800 });
    const [, options] = webauthn.calls.find(([kind]) => kind === "registration");
    expect(options).toMatchObject({ rpID: "ui.test", userName: "alice", attestationType: "none" });
    expect(webauthn.calls.find(([kind]) => kind === "verify-registration")[1]).toEqual({
      expectedOrigin: [UI],
      expectedRPID: "ui.test",
    });

    const me = await call("GET", "/v1/accounts/me", { session: alice.body.session });
    expect(me.body).toMatchObject({
      username: "alice",
      email: "alice@example.com",
      owner: "user:alice",
    });
    expect(me.body.passkeys.map(({ id }) => id)).toEqual(["pk-alice"]);
    const sessions = await call("GET", "/sessions", { session: alice.body.session });
    expect(sessions.status).toBe(200);
  });

  test("anyone registers once they confirm an email address", async () => {
    const { confirm, register } = setup();
    await register("pk-alice", { username: "alice" });

    const link = await confirm(" Bob@Example.com ");
    expect(link.status).toBe(202);
    expect(link.body).toEqual({ sent: true, email: "bob@example.com" });
    expect(link.message).toMatchObject({ to: "bob@example.com" });
    expect(link.link.startsWith(`${UI}/register?verify=`)).toBe(true);

    const bob = await register("pk-bob", { username: "bob", verify: link.verify });
    expect(bob.status).toBe(200);
    expect(bob.body.username).toBe("bob");
    // A link registers one account.
    expect((await register("pk-carol", { username: "carol", verify: link.verify })).status).toBe(
      403
    );
  });

  test("registering needs a valid, unexpired confirmation", async () => {
    const { confirm, register, advance } = setup();
    expect((await register("pk-x", { username: "nobody", verify: "" })).status).toBe(403);
    expect((await register("pk-x", { username: "nobody", verify: "forged" })).status).toBe(403);

    const link = await confirm("late@example.com");
    advance(24 * 60 * 60 * 1000 + 1);
    expect((await register("pk-late", { username: "late", verify: link.verify })).status).toBe(403);
  });

  test("validates addresses, limits resends, and does not reveal accounts", async () => {
    const { confirm, register, sent, advance } = setup();
    expect((await confirm("not-an-email")).status).toBe(400);
    expect((await confirm("")).status).toBe(400);

    await register("pk-alice", { username: "alice" });
    const count = sent.length;
    const taken = await confirm("alice@example.com");
    // Same answer as for a new address, but nothing is sent.
    expect(taken.status).toBe(202);
    expect(taken.body).toEqual({ sent: true, email: "alice@example.com" });
    expect(sent.length).toBe(count);

    expect((await confirm("bob@example.com")).status).toBe(202);
    expect((await confirm("bob@example.com")).status).toBe(429);
    advance(61 * 1000);
    expect((await confirm("bob@example.com")).status).toBe(202);
  });

  test("one account per email address", async () => {
    const { confirm, register } = setup();
    const first = await confirm("same@example.com");
    const second = await confirm("same@example.com".toUpperCase());
    expect(second.status).toBe(429);
    await register("pk-a", { username: "first", verify: first.verify });
    // Once the address has an account, no more links are sent for it.
    expect((await confirm("same@example.com")).message).toBeUndefined();
  });

  test("a taken username gives the link back", async () => {
    const { confirm, register } = setup();
    await register("pk-alice", { username: "alice" });
    const link = await confirm("other@example.com");
    expect((await register("pk-x", { username: "alice", verify: link.verify })).status).toBe(409);
    expect((await register("pk-x", { username: "other", verify: link.verify })).status).toBe(200);
  });

  test("needs email to be configured", async () => {
    const cloud = createTestCloud({ env: { UI_ORIGIN: UI }, webauthn: fakeWebauthn() });
    const response = await cloud.fetch(
      new Request(`${BASE}/v1/accounts/email`, {
        method: "POST",
        body: JSON.stringify({ email: "a@example.com" }),
      })
    );
    expect(response.status).toBe(501);
  });

  test("usernames are validated and unique", async () => {
    const { register } = setup();
    await register("pk-alice", { username: "alice" });
    expect((await register("pk-x", { username: "a" })).status).toBe(400);
    expect((await register("pk-x", { username: "no spaces" })).status).toBe(400);
    expect(
      (await register("pk-x", { username: "ALICE", email: "alice2@example.com" })).status
    ).toBe(409);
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
    const { call, confirm } = setup();
    const { verify: token } = await confirm("alice@example.com");
    const options = await call("POST", "/v1/accounts/register/options", {
      body: { username: "alice", verify: token },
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

  test("PASSKEY_RP_ID keeps passkeys on the old host, for both origins", async () => {
    const { webauthn, register, login, sent } = setup({ PASSKEY_RP_ID: "old-ui.test" });
    expect((await register("pk-alice", { username: "alice" })).status).toBe(200);
    const [, options] = webauthn.calls.find(([kind]) => kind === "registration");
    expect(options.rpID).toBe("old-ui.test");
    expect(webauthn.calls.find(([kind]) => kind === "verify-registration")[1]).toEqual({
      expectedOrigin: [UI, "https://old-ui.test"],
      expectedRPID: "old-ui.test",
    });
    expect(sent[0].text).toContain(`${UI}/register?verify=`);

    expect((await login("pk-alice")).status).toBe(200);
    expect(webauthn.calls.find(([kind]) => kind === "verify-authentication")[1]).toEqual({
      expectedOrigin: [UI, "https://old-ui.test"],
      expectedRPID: "old-ui.test",
    });
  });

  test("needs UI_ORIGIN", async () => {
    const cloud = createTestCloud({ webauthn: fakeWebauthn() });
    const response = await cloud.fetch(
      new Request(`${BASE}/v1/accounts/login/options`, { method: "POST", body: "{}" })
    );
    expect(response.status).toBe(501);
  });
});

describe("account reader key", () => {
  test("stores the public key and per-passkey wrapped private keys", async () => {
    const { register, login, call } = setup();
    const alice = await register("pk-alice", { username: "alice" });
    await register("pk-alice-2", { session: alice.body.session });
    const bob = await register("pk-bob", { username: "bob" });

    expect((await call("GET", "/v1/reader-key/alice", { session: bob.body.session })).status).toBe(
      404
    );
    const body = { publicKey: "pub-1", wrappedKeys: { "pk-alice": "w1", "pk-alice-2": "w2" } };
    expect(
      (await call("PUT", "/v1/reader-key/alice", { body, session: bob.body.session })).status
    ).toBe(403);
    expect((await call("PUT", "/v1/reader-key/alice", { body })).status).toBe(401);
    const bad = { publicKey: "pub-1", wrappedKeys: { "pk-bob": "w" } };
    expect(
      (await call("PUT", "/v1/reader-key/alice", { body: bad, session: alice.body.session })).status
    ).toBe(400);
    expect(
      (await call("PUT", "/v1/reader-key/alice", { body: {}, session: alice.body.session })).status
    ).toBe(400);
    const stored = await call("PUT", "/v1/reader-key/alice", { body, session: alice.body.session });
    expect(stored).toEqual({ status: 200, body: { userId: "alice", stored: 2 } });

    // The owner gets the copy for the passkey they signed in with.
    const second = await login("pk-alice-2");
    expect(
      (await call("GET", "/v1/reader-key/alice", { session: second.body.session })).body
    ).toEqual({
      userId: "alice",
      publicKey: "pub-1",
      wrappedKey: "w2",
    });
    expect(
      (await call("GET", "/v1/reader-key/alice", { session: alice.body.session })).body.wrappedKey
    ).toBe("w1");
    // Others get only the public key.
    expect((await call("GET", "/v1/reader-key/alice", { session: bob.body.session })).body).toEqual(
      {
        userId: "alice",
        publicKey: "pub-1",
      }
    );

    // A new key pair drops the old wrapped copies.
    await call("PUT", "/v1/reader-key/alice", {
      body: { publicKey: "pub-2", wrappedKeys: { "pk-alice": "w3" } },
      session: alice.body.session,
    });
    const after = await call("GET", "/v1/reader-key/alice", { session: second.body.session });
    expect(after.body).toEqual({ userId: "alice", publicKey: "pub-2" });
  });
  test("adds one wrapped copy for a passkey, keeping the others", async () => {
    const { register, login, call } = setup();
    const alice = await register("pk-alice", { username: "alice" });
    await register("pk-alice-2", { session: alice.body.session });
    const bob = await register("pk-bob", { username: "bob" });
    const url = "/v1/reader-key/alice/wraps/pk-alice-2";
    const body = { wrappedKey: "w2" };

    // No reader key yet.
    expect((await call("PUT", url, { body, session: alice.body.session })).status).toBe(404);
    await call("PUT", "/v1/reader-key/alice", {
      body: { publicKey: "pub-1", wrappedKeys: { "pk-alice": "w1" } },
      session: alice.body.session,
    });

    expect((await call("PUT", url, { body })).status).toBe(401);
    expect((await call("PUT", url, { body, session: bob.body.session })).status).toBe(403);
    expect((await call("PUT", url, { body: {}, session: alice.body.session })).status).toBe(400);
    expect(
      (
        await call("PUT", url, {
          body: { wrappedKey: "" },
          session: alice.body.session,
        })
      ).status
    ).toBe(400);
    expect(
      (
        await call("PUT", "/v1/reader-key/alice/wraps/pk-bob", {
          body,
          session: alice.body.session,
        })
      ).status
    ).toBe(400);

    expect(await call("PUT", url, { body, session: alice.body.session })).toEqual({
      status: 200,
      body: { userId: "alice", credentialId: "pk-alice-2", stored: 1 },
    });
    const second = await login("pk-alice-2");
    expect(
      (await call("GET", "/v1/reader-key/alice", { session: second.body.session })).body.wrappedKey
    ).toBe("w2");
    expect(
      (await call("GET", "/v1/reader-key/alice", { session: alice.body.session })).body.wrappedKey
    ).toBe("w1");

    // Putting it again replaces that copy only.
    await call("PUT", url, { body: { wrappedKey: "w2b" }, session: alice.body.session });
    expect(
      (await call("GET", "/v1/reader-key/alice", { session: second.body.session })).body.wrappedKey
    ).toBe("w2b");
  });
});
