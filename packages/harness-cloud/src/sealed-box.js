import { blake2b } from "@noble/hashes/blake2.js";
import nacl from "tweetnacl";

const { nonceLength, publicKeyLength } = nacl.box;

const concat = (a, b) => {
  const joined = new Uint8Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  return joined;
};

const nonceOf = (ephemeral, publicKey) =>
  blake2b(concat(ephemeral, publicKey), { dkLen: nonceLength });

/**
 * libsodium's `crypto_box_seal`, which GitHub needs for a repository secret:
 * `message` that only the holder of `publicKey`'s secret key can read.
 */
const seal = (message, publicKey) => {
  const ephemeral = nacl.box.keyPair();
  return concat(
    ephemeral.publicKey,
    nacl.box(message, nonceOf(ephemeral.publicKey, publicKey), publicKey, ephemeral.secretKey)
  );
};

/** `crypto_box_seal_open`: the message, or null when `sealed` is not for `keyPair`. */
const unseal = (sealed, { publicKey, secretKey }) => {
  const ephemeral = sealed.subarray(0, publicKeyLength);
  return nacl.box.open(
    sealed.subarray(publicKeyLength),
    nonceOf(ephemeral, publicKey),
    ephemeral,
    secretKey
  );
};

export { seal, unseal };
