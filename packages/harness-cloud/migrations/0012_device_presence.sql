-- A device daemon's live presence (`chealt-harness daemon`): when it last
-- reported, whether it stopped, and the repositories (JSON
-- `[{ path, remote }]`) it can continue sessions in. A device whose
-- daemon hasn't reported within 45 seconds is offline.
CREATE TABLE device_presence (
  token_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  host TEXT,
  repositories TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  stopped_at INTEGER
);
