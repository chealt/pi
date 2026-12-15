-- Which device token last pushed a session, and when a device token last
-- pushed anything, so the devices list can show running and syncing devices.

ALTER TABLE sessions ADD COLUMN token_id TEXT;

ALTER TABLE tokens ADD COLUMN last_seen_at INTEGER;
