import * as simpleWebauthn from "@simplewebauthn/server";
import { COOKIE_TTL_MS, base64url, fromBase64url, randomToken, sha256, sign } from "./auth.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,38}$/;

/**
 * WebAuthn passkey accounts. The ceremonies run in the browser on the UI's
 * origin (`env.UI_ORIGIN`, the relying party); the UI relays them here
 * through its service binding. Successful ceremonies answer
 * `{ username, session, maxAge }`: the value of the session cookie, which
 * the UI sets on its own origin.
 *
 * - `POST /v1/accounts/register/options` `{ username, invite? }` starts a
 *   registration: a new account (the first needs no invite), or, for a
 *   signed-in user, another passkey on their account.
 * - `POST /v1/accounts/register/verify` `{ challengeId, response }`.
 * - `POST /v1/accounts/login/options`, `POST /v1/accounts/login/verify`:
 *   sign in with any passkey of any account (discoverable credentials).
 * - `GET /v1/accounts/me`: the signed-in user and their passkeys.
 * - `POST /v1/invites`: a signed-in user creates a single-use invite.
 *
 * `webauthn` replaces `@simplewebauthn/server` in tests.
 */
const createAccounts = ({ env, db, now, HttpError, webauthn = simpleWebauthn }) => {
  const relyingParty = () => {
    if (!env.UI_ORIGIN || !env.SESSION_SECRET) {
      throw new HttpError(501, "Passkey sign-in is not configured");
    }
    const origin = new URL(env.UI_ORIGIN).origin;
    return { origin, rpID: new URL(origin).hostname, rpName: "chealt harness" };
  };

  const issueSession = async (username) => ({
    username,
    session: await sign(env.SESSION_SECRET, { user: username }, { now: now() }),
    maxAge: COOKIE_TTL_MS / 1000,
  });

  const saveChallenge = async (challenge, fields) => {
    const id = randomToken(18);
    await db
      .prepare(
        `INSERT INTO webauthn_challenges (id, challenge, kind, user_id, username, invite_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        challenge,
        fields.kind,
        fields.userId ?? null,
        fields.username ?? null,
        fields.inviteHash ?? null,
        now() + CHALLENGE_TTL_MS
      )
      .run();
    return id;
  };

  /** A pending ceremony of one of `kinds`, removed so it is used at most once. */
  const takeChallenge = async (id, kinds) => {
    const row = await db
      .prepare("DELETE FROM webauthn_challenges WHERE id = ? RETURNING *")
      .bind(String(id ?? ""))
      .first();
    await db.prepare("DELETE FROM webauthn_challenges WHERE expires_at <= ?").bind(now()).run();
    if (row === null || !kinds.includes(row.kind) || row.expires_at <= now()) {
      throw new HttpError(400, "The passkey request expired; try again");
    }
    return row;
  };

  const userByName = (username) =>
    db.prepare("SELECT * FROM users WHERE username = ?").bind(username).first();

  const credentialsOf = async (userId) =>
    (
      await db
        .prepare("SELECT * FROM credentials WHERE user_id = ? ORDER BY created_at")
        .bind(userId)
        .all()
    ).results;

  const usableInvite = async (code) => {
    const hash = await sha256(String(code ?? ""));
    const row = await db
      .prepare("SELECT * FROM invites WHERE hash = ? AND used_by IS NULL AND expires_at > ?")
      .bind(hash, now())
      .first();
    return row === null ? undefined : hash;
  };

  const registerOptions = async (body, who) => {
    const rp = relyingParty();
    let user;
    let inviteHash;
    let username;
    if (who?.kind === "user") {
      user = await userByName(who.username);
      if (user === null) {
        throw new HttpError(401, "unauthorized");
      }
      username = user.username;
    } else {
      username = String(body?.username ?? "")
        .trim()
        .toLowerCase();
      if (!USERNAME_PATTERN.test(username)) {
        throw new HttpError(
          400,
          "A username is 2 to 39 lowercase letters, digits, - or _, starting with a letter or digit"
        );
      }
      if ((await userByName(username)) !== null) {
        throw new HttpError(409, `${username} is taken`);
      }
      const { count } = await db.prepare("SELECT COUNT(*) AS count FROM users").first();
      if (count > 0) {
        inviteHash = await usableInvite(body?.invite);
        if (inviteHash === undefined) {
          throw new HttpError(403, "Registering needs a valid invite");
        }
      }
    }
    const existing = user === undefined ? [] : await credentialsOf(user.id);
    const userId = user?.id ?? randomToken(18);
    const options = await webauthn.generateRegistrationOptions({
      rpName: rp.rpName,
      rpID: rp.rpID,
      userName: username,
      userID: fromBase64url(userId),
      attestationType: "none",
      excludeCredentials: existing.map((row) => ({
        id: row.id,
        transports: row.transports ? JSON.parse(row.transports) : undefined,
      })),
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    const challengeId = await saveChallenge(options.challenge, {
      kind: user === undefined ? "register" : "add",
      userId,
      username,
      inviteHash,
    });
    return { challengeId, options };
  };

  const registerVerify = async (body, who) => {
    const rp = relyingParty();
    const pending = await takeChallenge(body?.challengeId, ["register", "add"]);
    if (pending.kind === "add" && (who?.kind !== "user" || who.username !== pending.username)) {
      throw new HttpError(401, "Sign in to add a passkey");
    }
    let result;
    try {
      result = await webauthn.verifyRegistrationResponse({
        response: body?.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
      });
    } catch (error) {
      throw new HttpError(400, `The passkey was not accepted: ${error.message}`);
    }
    if (!result.verified) {
      throw new HttpError(400, "The passkey was not accepted");
    }
    if (pending.kind === "register") {
      try {
        await db
          .prepare("INSERT INTO users (id, username, created_at) VALUES (?, ?, ?)")
          .bind(pending.user_id, pending.username, now())
          .run();
      } catch {
        throw new HttpError(409, `${pending.username} is taken`);
      }
      if (pending.invite_hash !== null) {
        const { meta } = await db
          .prepare("UPDATE invites SET used_by = ? WHERE hash = ? AND used_by IS NULL")
          .bind(pending.user_id, pending.invite_hash)
          .run();
        if (meta?.changes === 0) {
          await db.prepare("DELETE FROM users WHERE id = ?").bind(pending.user_id).run();
          throw new HttpError(403, "The invite was already used");
        }
      }
    }
    const { credential } = result.registrationInfo;
    await db
      .prepare(
        "INSERT INTO credentials (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .bind(
        credential.id,
        pending.user_id,
        base64url(credential.publicKey),
        credential.counter,
        credential.transports ? JSON.stringify(credential.transports) : null,
        now()
      )
      .run();
    return issueSession(pending.username);
  };

  const loginOptions = async () => {
    const rp = relyingParty();
    const options = await webauthn.generateAuthenticationOptions({
      rpID: rp.rpID,
      userVerification: "preferred",
    });
    const challengeId = await saveChallenge(options.challenge, { kind: "login" });
    return { challengeId, options };
  };

  const loginVerify = async (body) => {
    const rp = relyingParty();
    const pending = await takeChallenge(body?.challengeId, ["login"]);
    const row = await db
      .prepare(
        "SELECT credentials.*, users.username FROM credentials JOIN users ON users.id = credentials.user_id WHERE credentials.id = ?"
      )
      .bind(String(body?.response?.id ?? ""))
      .first();
    if (row === null) {
      throw new HttpError(401, "Unknown passkey");
    }
    let result;
    try {
      result = await webauthn.verifyAuthenticationResponse({
        response: body.response,
        expectedChallenge: pending.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        credential: {
          id: row.id,
          publicKey: fromBase64url(row.public_key),
          counter: row.counter,
          transports: row.transports ? JSON.parse(row.transports) : undefined,
        },
      });
    } catch (error) {
      throw new HttpError(401, `The passkey was not accepted: ${error.message}`);
    }
    if (!result.verified) {
      throw new HttpError(401, "The passkey was not accepted");
    }
    await db
      .prepare("UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?")
      .bind(result.authenticationInfo.newCounter, now(), row.id)
      .run();
    return issueSession(row.username);
  };

  const me = async (who) => {
    const user = await userByName(who.username);
    if (user === null) {
      throw new HttpError(401, "unauthorized");
    }
    const passkeys = (await credentialsOf(user.id)).map((row) => ({
      id: row.id,
      createdAt: new Date(row.created_at).toISOString(),
      lastUsedAt: row.last_used_at === null ? undefined : new Date(row.last_used_at).toISOString(),
    }));
    return { username: user.username, owner: who.owner, passkeys };
  };

  const createInvite = async (who) => {
    const user = await userByName(who.username);
    if (user === null) {
      throw new HttpError(401, "unauthorized");
    }
    const code = randomToken(18);
    const expiresAt = now() + INVITE_TTL_MS;
    await db
      .prepare("INSERT INTO invites (hash, created_by, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(code), user.id, expiresAt)
      .run();
    return { code, expiresAt: new Date(expiresAt).toISOString() };
  };

  return { registerOptions, registerVerify, loginOptions, loginVerify, me, createInvite };
};

export { USERNAME_PATTERN, createAccounts };
