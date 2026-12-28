-- The log length when the user dismissed the question the session waits on,
-- so it isn't listed as waiting. Null when not dismissed: a later message
-- clears it (README: Dismissing a question).

ALTER TABLE sessions ADD COLUMN dismissed_sequence INTEGER;
