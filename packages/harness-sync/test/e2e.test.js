import { describe, expect, test } from "bun:test";
import { createIdentity, decrypt, encryptForDevices, prekeyBundle } from "../src/e2e.js";

const flip = (s) => {
  const buf = Buffer.from(s, "base64");
  buf[0] ^= 1;
  return buf.toString("base64");
};

describe("e2e", () => {
  const laptop = createIdentity("laptop");
  const phone = createIdentity("phone");
  const desktop = createIdentity("desktop");
  const bundles = [prekeyBundle(phone), prekeyBundle(desktop)];

  test("round trip for every recipient device", () => {
    const env = encryptForDevices("hello session", bundles, { sender: laptop });
    expect(decrypt(env, phone).toString()).toBe("hello session");
    expect(decrypt(env, desktop).toString()).toBe("hello session");
    expect(JSON.stringify(env)).not.toContain("hello session");
  });

  test("works through JSON serialisation and without sender", () => {
    const env = JSON.parse(JSON.stringify(encryptForDevices(Buffer.from([1, 2, 3]), bundles)));
    expect([...decrypt(env, phone)]).toEqual([1, 2, 3]);
  });

  test("non-recipient cannot decrypt", () => {
    const env = encryptForDevices("x", bundles, { sender: laptop });
    expect(() => decrypt(env, laptop)).toThrow(/not addressed/);
    const impostor = { ...createIdentity("phone") };
    expect(() => decrypt(env, impostor)).toThrow();
  });

  test("detects tampering", () => {
    const env = encryptForDevices("secret", bundles, { sender: laptop });
    const cases = [
      { ...env, body: { ...env.body, ciphertext: flip(env.body.ciphertext) } },
      { ...env, body: { ...env.body, tag: flip(env.body.tag) } },
      { ...env, recipients: env.recipients.map((r) => ({ ...r, ciphertext: flip(r.ciphertext) })) },
      { ...env, sender: { ...env.sender, deviceId: "evil" } },
      { ...env, sender: { ...env.sender, identityKey: prekeyBundle(desktop).identityKey } },
    ];
    for (const bad of cases) {
      expect(() => decrypt(bad, phone)).toThrow();
    }
  });

  test("rejects bundles with an invalid prekey signature", () => {
    const bad = { ...prekeyBundle(phone), signedPreKey: prekeyBundle(desktop).signedPreKey };
    expect(() => encryptForDevices("x", [bad])).toThrow(/signature/);
  });
});
