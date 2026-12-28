-- One-click GitHub connection (README: Connecting GitHub). `connection` is
-- 'token' (pasted) or 'app' (the GitHub App's user token, whose `secret`
-- seals the access and refresh tokens). `refreshing_until` lets one request
-- at a time spend the single-use refresh token, and `lapsed_at` is when
-- GitHub refused it, until the user connects again.
ALTER TABLE issue_sources ADD COLUMN connection TEXT NOT NULL DEFAULT 'token';
ALTER TABLE issue_sources ADD COLUMN expires_at INTEGER;
ALTER TABLE issue_sources ADD COLUMN refreshing_until INTEGER;
ALTER TABLE issue_sources ADD COLUMN lapsed_at INTEGER;

-- Authorizations under way: the hash of each one's single-use `state`, and
-- the user who started it.
CREATE TABLE github_authorizations (
  hash TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
