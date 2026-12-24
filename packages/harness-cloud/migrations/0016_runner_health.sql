-- The last health check of a self-hosted runner (a cloudflare Worker): when
-- it ran, and why the runner can't take a job, or null when it can.
ALTER TABLE runners ADD COLUMN health_checked_at INTEGER;
ALTER TABLE runners ADD COLUMN health_reason TEXT;
