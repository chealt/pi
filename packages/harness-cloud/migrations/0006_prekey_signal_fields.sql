-- The libsignal fields of a prekey bundle: the device's registration id and
-- its reusable last-resort Kyber prekey ({ id, key, signature } as JSON).

ALTER TABLE prekey_bundles ADD COLUMN registration_id INTEGER;
ALTER TABLE prekey_bundles ADD COLUMN kyber_prekey TEXT;
