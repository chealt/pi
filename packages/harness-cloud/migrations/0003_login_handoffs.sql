-- Single-use codes that hand a GitHub sign-in over to the UI Worker's
-- origin. Stored as SHA-256 hashes; a code lives for a minute.

CREATE TABLE login_handoffs (
  hash TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
