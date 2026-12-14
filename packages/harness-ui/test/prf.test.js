import { describe, expect, test } from "bun:test";
import {
  currentPrfOutput,
  PRF_SALT,
  prfOutput,
  setPrfOutput,
  withoutPrf,
  withPrf,
} from "../src/scripts/prf.js";

describe("prf", () => {
  test("adds the fixed salt and keeps other options and extensions", () => {
    const options = { challenge: "abc", extensions: { credProps: true } };
    const built = withPrf(options);
    expect(built.challenge).toBe("abc");
    expect(built.extensions.credProps).toBe(true);
    expect(built.extensions.prf.eval.first).toBe(PRF_SALT);
    expect(new TextDecoder().decode(PRF_SALT)).toBe("chealt-reader:v1:prf");
    expect(options.extensions).toEqual({ credProps: true });
    expect(withPrf({ challenge: "x" }).extensions.prf.eval.first).toBe(PRF_SALT);
  });

  test("reads the output as an ArrayBuffer, or null without one", () => {
    const bytes = new Uint8Array(32).fill(7);
    const fromBuffer = prfOutput({
      clientExtensionResults: { prf: { results: { first: bytes.buffer } } },
    });
    expect(new Uint8Array(fromBuffer)).toEqual(bytes);
    const view = new Uint8Array(40).fill(1).subarray(4, 36);
    const fromView = prfOutput({ clientExtensionResults: { prf: { results: { first: view } } } });
    expect(fromView).toBeInstanceOf(ArrayBuffer);
    expect(fromView.byteLength).toBe(32);
    expect(prfOutput({ clientExtensionResults: { prf: { enabled: true } } })).toBeNull();
    expect(prfOutput({ clientExtensionResults: {} })).toBeNull();
    expect(prfOutput({})).toBeNull();
  });

  test("strips the output before the response goes to the server", () => {
    const response = {
      id: "cred",
      clientExtensionResults: {
        credProps: { rk: true },
        prf: { results: { first: new ArrayBuffer(32) } },
      },
    };
    const sent = withoutPrf(response);
    expect(sent.id).toBe("cred");
    expect(sent.clientExtensionResults).toEqual({ credProps: { rk: true } });
    expect(response.clientExtensionResults.prf).toBeDefined();
    expect(withoutPrf({ id: "x" }).clientExtensionResults).toEqual({});
  });

  test("keeps the output in memory only", () => {
    expect(currentPrfOutput()).toBeNull();
    const output = new ArrayBuffer(32);
    setPrfOutput(output);
    expect(currentPrfOutput()).toBe(output);
    setPrfOutput(null);
    expect(currentPrfOutput()).toBeNull();
  });
});
