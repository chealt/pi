-- The index of synced sessions, API tokens and device-code logins.

CREATE TABLE sessions (
  owner TEXT NOT NULL,
  id TEXT NOT NULL,
  cwd TEXT,
  timestamp TEXT,
  sequence INTEGER NOT NULL,
  metadata TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, id)
);

CREATE INDEX sessions_by_update ON sessions (owner, updated_at DESC);

-- Tokens are stored as SHA-256 hashes; revoking sets revoked_at.
CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
);

CREATE INDEX tokens_by_owner ON tokens (owner);

CREATE TABLE device_codes (
  hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  label TEXT,
  owner TEXT,
  expires_at INTEGER NOT NULL
);
