-- The GitHub App that starts GitHub Actions runners (README: Connecting
-- GitHub for runners), apart from the read-only one of the issue trackers.
-- One connection per user, with the columns of an `app` row in
-- `issue_sources` (0017): `secret` seals the access and refresh tokens.
CREATE TABLE runner_github_connections (
  owner TEXT PRIMARY KEY,
  secret TEXT NOT NULL,
  expires_at INTEGER,
  refreshing_until INTEGER,
  lapsed_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- 'token' (the runner's own provider token, in `secret`) or 'app' (its
-- owner's connection above, with no `secret`).
ALTER TABLE runners ADD COLUMN connection TEXT NOT NULL DEFAULT 'token';
