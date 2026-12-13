/**
 * Shadow keys, the post-quantum half of Q-Proof.
 *
 * New shadow keys are SLH-DSA-SHA2-128f (FIPS 205): a stateless hash-based signature whose security rests only
 * on SHA-256, the hash function Bitcoin already relies on. Keys made before this change are ML-DSA-65
 * (FIPS 204); they keep signing and verifying, so receipts and links already issued stay valid. A key's
 * algorithm is fixed by its public key's DER encoding, so a verifier never has to be told which one it is.
 *
 * A public key travels as base64url of its DER SubjectPublicKeyInfo:
 *   SLH-DSA-SHA2-128f  OID 2.16.840.1.101.3.4.3.21, 18-byte prefix plus the 32-byte raw key, 50 bytes in all;
 *   ML-DSA-65          OID 2.16.840.1.101.3.4.3.18, 22-byte prefix plus the 1952-byte raw key, 1974 bytes.
 * Its id is key_ + SHA-384 of those DER bytes, for either algorithm.
 *
 * Every signature carries a context string naming what is signed (QPROOF/OUTPUT/…, QPROOF/CUSTODY/…), passed
 * as the FIPS 204 / FIPS 205 context. INV 3 (context separation): a signature made under one context never
 * verifies under another. Both standards bind the context into the signed message representative, so moving
 * a signature between contexts is a forgery, which each scheme's unforgeability rules out, against quantum
 * attackers too.
 *
 * Signing is deterministic for both (extraEntropy: false): the same seed and message give the same
 * signature, so a device with a bad random number generator cannot leak its key through signatures. The seed
 * is 32 bytes from the wallet (its 24 recovery words). For SLH-DSA the 48-byte FIPS 205 key-generation seed
 * is HKDF-SHA256 of it under a Q-Proof domain label. Secret keys are wiped after each use.
 */
import { Buffer } from 'buffer';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128f } from '@noble/post-quantum/slh-dsa.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { canonical } from './canonical';
import { concat, sha384Hex, utf8 } from './hash';

export type ShadowAlgorithm = 'SLH-DSA-SHA2-128f' | 'ML-DSA-65';
/** The algorithm for new shadow keys. */
export const DEFAULT_SHADOW_ALGORITHM: ShadowAlgorithm = 'SLH-DSA-SHA2-128f';

interface Scheme {
  prefix: Uint8Array;
  derLength: number;
  keygen(seed32: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
  sign(msg: Uint8Array, secretKey: Uint8Array, context: Uint8Array): Uint8Array;
  verify(sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array, context: Uint8Array): boolean;
}

const SLH_SEED_DOMAIN = 'QPROOF/SHADOW-KEY/SLH-DSA-SHA2-128f/v1';
const SCHEMES: Record<ShadowAlgorithm, Scheme> = {
  'SLH-DSA-SHA2-128f': {
    prefix: Uint8Array.from(Buffer.from('3030300b0609608648016503040315032100', 'hex')),
    derLength: 50,
    keygen: seed32 => {
      const seed48 = hkdf(sha256, seed32, Buffer.from(SLH_SEED_DOMAIN, 'utf8'), undefined, 48);
      try {
        return slh_dsa_sha2_128f.keygen(seed48);
      } finally {
        seed48.fill(0);
      }
    },
    sign: (msg, sk, context) => slh_dsa_sha2_128f.sign(msg, sk, { context, extraEntropy: false }),
    verify: (sig, msg, pk, context) => slh_dsa_sha2_128f.verify(sig, msg, pk, { context }),
  },
  'ML-DSA-65': {
    prefix: Uint8Array.from(Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex')),
    derLength: 1974,
    keygen: seed32 => ml_dsa65.keygen(seed32),
    sign: (msg, sk, context) => ml_dsa65.sign(msg, sk, { context, extraEntropy: false }),
    verify: (sig, msg, pk, context) => ml_dsa65.verify(sig, msg, pk, { context }),
  },
};
export const KEY_ID = /^key_[a-f0-9]{96}$/;

export const base64url = (b: Uint8Array): string =>
  Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Decodes base64url, rejecting any string that is not the one canonical encoding of its bytes. */
export function decode64url(s: string, maxLength = 24_000): Uint8Array {
  if (typeof s !== 'string' || s.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('Invalid base64url');
  const b = Uint8Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
  if (base64url(b) !== s) throw new Error('Noncanonical base64url');
  return b;
}

/** The algorithm and raw key inside a well-formed DER key string, or an exception. */
function parseKey(publicKey: string): { algorithm: ShadowAlgorithm; raw: Uint8Array } {
  const der = decode64url(publicKey);
  for (const [algorithm, scheme] of Object.entries(SCHEMES) as [ShadowAlgorithm, Scheme][]) {
    if (der.length === scheme.derLength && scheme.prefix.every((b, i) => der[i] === b)) {
      return { algorithm, raw: der.subarray(scheme.prefix.length) };
    }
  }
  throw new Error('Not an SLH-DSA-SHA2-128f or ML-DSA-65 public key');
}

/** Which algorithm a public key belongs to. Throws on a malformed key. */
export function keyAlgorithm(publicKey: string): ShadowAlgorithm {
  return parseKey(publicKey).algorithm;
}

/** key_ + SHA-384 of the DER public key. Throws on a malformed key. */
export function keyId(publicKey: string): string {
  parseKey(publicKey);
  return 'key_' + sha384Hex(decode64url(publicKey));
}

export interface ShadowIdentity {
  public_key: string;
  key_id: string;
  wallet_id: string;
  algorithm: ShadowAlgorithm;
}

export function shadowIdentity(seed: Uint8Array, algorithm: ShadowAlgorithm = DEFAULT_SHADOW_ALGORITHM): ShadowIdentity {
  if (seed.length !== 32) throw new Error('A 32-byte shadow-key seed is required');
  const scheme = SCHEMES[algorithm];
  if (!scheme) throw new Error('Unknown shadow-key algorithm');
  const keys = scheme.keygen(seed);
  try {
    const public_key = base64url(concat(scheme.prefix, keys.publicKey));
    return {
      public_key,
      key_id: keyId(public_key),
      wallet_id: 'wal_' + sha384Hex(concat(utf8('QPROOF/WALLET/v1\0'), decode64url(public_key))),
      algorithm,
    };
  } finally {
    keys.secretKey.fill(0);
  }
}

export function shadowSign(seed: Uint8Array, value: unknown, context: string, algorithm: ShadowAlgorithm = DEFAULT_SHADOW_ALGORITHM): string {
  if (seed.length !== 32) throw new Error('A 32-byte shadow-key seed is required');
  const scheme = SCHEMES[algorithm];
  if (!scheme) throw new Error('Unknown shadow-key algorithm');
  const keys = scheme.keygen(seed);
  try {
    return base64url(scheme.sign(utf8(canonical(value)), keys.secretKey, utf8(context)));
  } finally {
    keys.secretKey.fill(0);
  }
}

/**
 * True only for a valid signature by `publicKey` over canonical(value) under `context`, in the algorithm the
 * key itself names. Never throws.
 */
export function shadowVerify(value: unknown, signature: string, publicKey: string, context: string): boolean {
  try {
    const { algorithm, raw } = parseKey(publicKey);
    return SCHEMES[algorithm].verify(decode64url(signature), utf8(canonical(value)), raw, utf8(context));
  } catch {
    return false;
  }
}
