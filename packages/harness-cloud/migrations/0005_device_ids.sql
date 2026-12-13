-- A Signal device id (1-127) for each device token, unique among the
-- owner's live (unrevoked) device tokens.

ALTER TABLE tokens ADD COLUMN device_id INTEGER;

CREATE UNIQUE INDEX tokens_by_device_id ON tokens (owner, device_id)
  WHERE device_id IS NOT NULL AND revoked_at IS NULL;
