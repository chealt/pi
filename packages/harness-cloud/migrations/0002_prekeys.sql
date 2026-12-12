-- Device prekey bundles for end-to-end encryption. Each device publishes an
-- identity key, a signed prekey and a pool of one-time prekeys; fetching a
-- bundle consumes one one-time prekey per device.

CREATE TABLE prekey_bundles (
  owner TEXT NOT NULL,
  device_id TEXT NOT NULL,
  identity_key TEXT NOT NULL,
  signed_prekey TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, device_id)
);

CREATE TABLE one_time_prekeys (
  owner TEXT NOT NULL,
  device_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  PRIMARY KEY (owner, device_id, key_id)
);
