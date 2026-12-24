-- What the user sees of a runner's provider token instead of the token: its
-- last characters, when it expires (null when the provider doesn't say), and
-- when the provider refused it, until it is replaced.
ALTER TABLE runners ADD COLUMN secret_hint TEXT;
ALTER TABLE runners ADD COLUMN secret_expires_at INTEGER;
ALTER TABLE runners ADD COLUMN secret_refused_at INTEGER;
