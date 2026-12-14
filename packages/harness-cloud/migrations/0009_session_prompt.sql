-- The first user prompt of a synced session, shown in session lists. Null
-- while unknown or when the session's entries are end-to-end encrypted.

ALTER TABLE sessions ADD COLUMN prompt TEXT;
