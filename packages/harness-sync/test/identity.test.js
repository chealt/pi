import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDENTITY_PATH, loadOrCreateIdentity } from "../src/identity.js";

let agentDir;
beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "harness-sync-identity-"));
});
afterEach(() => {
  rmSync(agentDir, { recursive: true, force: true });
});

describe("loadOrCreateIdentity", () => {
  test("generates Ed25519 and X25519 keys and persists them", () => {
    const identity = loadOrCreateIdentity({ agentDir });
    expect(createPublicKey(identity.signing.publicKey).asymmetricKeyType).toBe("ed25519");
    expect(createPrivateKey(identity.signing.privateKey).asymmetricKeyType).toBe("ed25519");
    expect(createPublicKey(identity.encryption.publicKey).asymmetricKeyType).toBe("x25519");
    expect(createPrivateKey(identity.encryption.privateKey).asymmetricKeyType).toBe("x25519");

    const path = join(agentDir, IDENTITY_PATH);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(identity);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }

    const data = Buffer.from("hello");
    const signature = sign(null, data, identity.signing.privateKey);
    expect(verify(null, data, identity.signing.publicKey, signature)).toBe(true);
  });

  test("returns the same identity on later calls", () => {
    const first = loadOrCreateIdentity({ agentDir });
    expect(loadOrCreateIdentity({ agentDir })).toEqual(first);
  });

  test("regenerates a corrupt identity file", () => {
    mkdirSync(join(agentDir, "harness"), { recursive: true });
    writeFileSync(join(agentDir, IDENTITY_PATH), "not json");
    const identity = loadOrCreateIdentity({ agentDir });
    expect(identity.version).toBe(1);
    expect(loadOrCreateIdentity({ agentDir })).toEqual(identity);
  });
});
