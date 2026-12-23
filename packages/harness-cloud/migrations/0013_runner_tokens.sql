-- The API token a GitHub or Bitbucket runner claims its jobs with (a
-- `runner` token, issued with the runner and revoked with it), or null.
ALTER TABLE runners ADD COLUMN token_id TEXT;
