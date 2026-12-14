-- The account reader key: an X25519 key pair for reading sessions in the
-- browser. The server stores the public key, and the private key wrapped
-- once per passkey, keyed by credential id.

CREATE TABLE reader_keys (
  owner TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE reader_key_wraps (
  owner TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  wrapped_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, credential_id)
);
