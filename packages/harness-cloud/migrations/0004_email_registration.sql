-- Open registration with a confirmed email address, replacing invites.
-- Anyone may register: they confirm an email address first, through a
-- single-use link, and the account keeps that address.

ALTER TABLE users ADD COLUMN email TEXT;

CREATE UNIQUE INDEX users_by_email ON users (email);

-- A pending email confirmation: the SHA-256 hash of the link's token.
CREATE TABLE email_verifications (
  hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE INDEX email_verifications_by_email ON email_verifications (email);

-- A registration ceremony remembers the confirmation it uses.
ALTER TABLE webauthn_challenges ADD COLUMN email TEXT;
ALTER TABLE webauthn_challenges ADD COLUMN verification_hash TEXT;

DROP TABLE invites;
