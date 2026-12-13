-- Accounts that sign in with WebAuthn passkeys, replacing GitHub sign-in.
-- An account's owner is `user:<username>`.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- One row per passkey; an account may have several.
CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX credentials_by_user ON credentials (user_id);

-- Single-use invite codes, stored as SHA-256 hashes. The first account
-- needs none.
CREATE TABLE invites (
  hash TEXT PRIMARY KEY,
  created_by TEXT NOT NULL REFERENCES users (id),
  expires_at INTEGER NOT NULL,
  used_by TEXT
);

-- A pending registration or login ceremony, used once.
CREATE TABLE webauthn_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  kind TEXT NOT NULL,
  user_id TEXT,
  username TEXT,
  invite_hash TEXT,
  expires_at INTEGER NOT NULL
);
