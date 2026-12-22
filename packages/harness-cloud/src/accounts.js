import * as simpleWebauthn from "@simplewebauthn/server";
import { COOKIE_TTL_MS, base64url, fromBase64url, randomToken, sha256, sign } from "./auth.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
/** How soon the same address may be sent another confirmation link. */
const RESEND_AFTER_MS = 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,38}$/;

/**
 * WebAuthn passkey accounts. The ceremonies run in the browser on the UI's
 * origin (`env.UI_ORIGIN`) or on the relying party's host; the UI relays
 * them here through its service binding. `env.PASSKEY_RP_ID`, when set, is
 * the relying party ID instead of `UI_ORIGIN`'s host (WebAuthn related
 * origins). Successful ceremonies answer `{ username, session, maxAge }`:
 * the value of the session cookie, which the UI sets on its own origin.
 *
 * - `POST /v1/accounts/email` `{ email }` sends a single-use link to
 *   confirm the address (`<UI_ORIGIN>/register?verify=<token>`). It answers
 *   the same whether or not the address has an account.
 * - `POST /v1/accounts/register/options` `{ username, verify }` starts a
 *   registration: a new account, with the confirmed address of `verify`,
 *   or, for a signed-in user, another passkey on their account.
 * - `POST /v1/accounts/register/verify` `{ challengeId, response }`.
 * - `POST /v1/accounts/login/options`, `POST /v1/accounts/login/verify`:
 *   sign in with any passkey of any account (discoverable credentials).
 * - `GET /v1/accounts/me`: the signed-in user and their passkeys.
 *
 * Email goes through `sendEmail({ to, subject, text })`: by default the
 * `EMAIL` send_email binding (Cloudflare Email Service), from `EMAIL_FROM`.
 * `webauthn` replaces `@simplewebauthn/server` and `sendEmail` the binding
 * in tests.
 */
const createAccounts = ({ env, db, now, HttpError, webauthn = simpleWebauthn, sendEmail }) => {
  const mail =
    sendEmail ??
    ((message) => {
      if (env.EMAIL === undefined || !env.EMAIL_FROM) {
        throw new HttpError(501, "Email confirmation is not configured");
      }
      return env.EMAIL.send({ from: env.EMAIL_FROM, ...message });
    });

  const relyingParty = () => {
    if (!env.UI_ORIGIN || !env.SESSION_SECRET) {
      throw new HttpError(501, "Passkey sign-in is not configured");
    }
    const origin = new URL(env.UI_ORIGIN).origin;
    // PASSKEY_RP_ID keeps passkeys on a host the UI has moved away from: the
    // UI_ORIGIN then uses them as a related origin (that host's
    // /.well-known/webauthn lists it), and the host itself still may.
    const rpID = env.PASSKEY_RP_ID || new URL(origin).hostname;
    const origins = new Set([origin]);
    if (env.PASSKEY_RP_ID) {
      origins.add(`https://${rpID}`);
    }
    return { origins: [...origins], rpID, rpName: "chealt harness" };
  };

  // The session remembers the passkey it was signed in with, so the reader
  // key API can return that passkey's wrapped copy.
  const issueSession = async (username, credential) => ({
    username,
    session: await sign(env.SESSION_SECRET, { user: username, credential }, { now: now() }),
    maxAge: COOKIE_TTL_MS / 1000,
  });

  const saveChallenge = async (challenge, fields) => {
    const id = randomToken(18);
    await db
      .prepare(
        `INSERT INTO webauthn_challenges (id, challenge, kind, user_id, username, email, verification_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        challenge,
        fields.kind,
        fields.userId ?? null,
        fields.username ?? null,
        fields.email ?? null,
        fields.verificationHash ?? null,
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

  const userByEmail = (email) =>
    db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();

  /** The unused, unexpired confirmation of `token`: `{ hash, email }`, or undefined. */
  const usableVerification = async (token) => {
    const hash = await sha256(String(token ?? ""));
    const row = await db
      .prepare(
        "SELECT * FROM email_verifications WHERE hash = ? AND used_at IS NULL AND expires_at > ?"
      )
      .bind(hash, now())
      .first();
    return row === null ? undefined : { hash, email: row.email };
  };

  const startEmail = async (body) => {
    const rp = relyingParty();
    const email = String(body?.email ?? "")
      .trim()
      .toLowerCase();
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
      throw new HttpError(400, "Enter a valid email address");
    }
    const answer = { sent: true, email };
    await db.prepare("DELETE FROM email_verifications WHERE expires_at <= ?").bind(now()).run();
    // Same answer either way, so the form does not reveal who has an account.
    if ((await userByEmail(email)) !== null) {
      return answer;
    }
    const recent = await db
      .prepare(
        "SELECT 1 FROM email_verifications WHERE email = ? AND used_at IS NULL AND created_at > ?"
      )
      .bind(email, now() - RESEND_AFTER_MS)
      .first();
    if (recent !== null) {
      throw new HttpError(429, "A link was just sent; check your inbox or try again in a minute");
    }
    const token = randomToken(24);
    await db
      .prepare(
        "INSERT INTO email_verifications (hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)"
      )
      .bind(await sha256(token), email, now(), now() + VERIFICATION_TTL_MS)
      .run();
    const link = new URL(`/register?verify=${encodeURIComponent(token)}`, rp.origins[0]).href;
    await mail({
      to: email,
      subject: "Confirm your email for chealt harness",
      text: `Open this link to confirm your email and create your account:\n\n${link}\n\nThe link works once and expires in 24 hours. If you did not ask for it, ignore this email.\n`,
    });
    return answer;
  };

  const registerOptions = async (body, who) => {
    const rp = relyingParty();
    let user;
    let verification;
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
      verification = await usableVerification(body?.verify);
      if (verification === undefined) {
        throw new HttpError(403, "Registering needs a confirmed email; the link may have expired");
      }
      if ((await userByEmail(verification.email)) !== null) {
        throw new HttpError(409, "That email already has an account; sign in instead");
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
      email: verification?.email,
      verificationHash: verification?.hash,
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
        expectedOrigin: rp.origins,
        expectedRPID: rp.rpID,
      });
    } catch (error) {
      throw new HttpError(400, `The passkey was not accepted: ${error.message}`);
    }
    if (!result.verified) {
      throw new HttpError(400, "The passkey was not accepted");
    }
    if (pending.kind === "register") {
      if (pending.verification_hash === null) {
        throw new HttpError(403, "Registering needs a confirmed email");
      }
      const { meta } = await db
        .prepare(
          "UPDATE email_verifications SET used_at = ? WHERE hash = ? AND used_at IS NULL AND expires_at > ?"
        )
        .bind(now(), pending.verification_hash, now())
        .run();
      if (meta?.changes === 0) {
        throw new HttpError(403, "The confirmation link was already used or expired");
      }
      try {
        await db
          .prepare("INSERT INTO users (id, username, email, created_at) VALUES (?, ?, ?, ?)")
          .bind(pending.user_id, pending.username, pending.email, now())
          .run();
      } catch {
        // Give the link back, so a taken username can be retried.
        await db
          .prepare("UPDATE email_verifications SET used_at = NULL WHERE hash = ?")
          .bind(pending.verification_hash)
          .run();
        throw new HttpError(409, `${pending.username} or that email is taken`);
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
    return issueSession(pending.username, credential.id);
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
        expectedOrigin: rp.origins,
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
    return issueSession(row.username, row.id);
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
    return { username: user.username, email: user.email ?? undefined, owner: who.owner, passkeys };
  };

  return { startEmail, registerOptions, registerVerify, loginOptions, loginVerify, me };
};

export { USERNAME_PATTERN, createAccounts };
