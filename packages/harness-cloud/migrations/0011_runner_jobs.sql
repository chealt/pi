-- Runners, the jobs that continue a session on one, and the session leases
-- that let only one runner write to a session at a time.

-- A place a session can continue: a device, a GitHub on-demand workflow, a
-- Bitbucket custom pipeline or a Cloudflare Worker. `config` is JSON (the
-- repository, workflow, URL or device token id); `secret` is the provider
-- token, encrypted (AES-GCM), or null.
CREATE TABLE runners (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  config TEXT NOT NULL,
  secret TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX runners_by_owner ON runners (owner, created_at);

-- State: queued, dispatched, claimed, running, done, failed or expired.
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  session_id TEXT NOT NULL,
  runner_id TEXT NOT NULL,
  prompt TEXT,
  state TEXT NOT NULL,
  error TEXT,
  token_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX jobs_by_session ON jobs (owner, session_id, created_at DESC);

-- At most one per session: the job holding it, and the token it claimed with.
CREATE TABLE session_leases (
  owner TEXT NOT NULL,
  session_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  token_id TEXT,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (owner, session_id)
);

CREATE INDEX session_leases_by_expiry ON session_leases (expires_at);
