-- Sync access lists: a snapshot key wrapped for one recipient or group.
-- Scoped to the snapshot's owner; the ciphertext is opaque.

CREATE TABLE sync_access (
  owner TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, snapshot_id, kind, target_id)
);
