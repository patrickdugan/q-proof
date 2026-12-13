/**
 * The hash functions the core uses, in one place.
 *
 * SHA-256 is used where Bitcoin or OpenTimestamps require it: BIP-322 tagged hashes, transaction ids,
 * block Merkle roots, the digest an OpenTimestamps proof starts from, and the Q-Proof receipt and custody
 * digests that are timestamped. Changing any of these would break compatibility with Bitcoin or with the
 * standard `ots` tools. Their generic security against quantum attackers: forging a value that hashes to
 * a fixed existing digest (second preimage) costs about 2^128 work with Grover's algorithm; finding two
 * fresh values with equal digests (collision) costs about 2^85 in the best known generic attacks.
 *
 * SHA-384 is used for identifiers the core defines itself and that need a wider margin: shadow-key ids
 * (key_…) and wallet ids (wal_…), and the registry's ledger tree (in registry.ts). Collision search on
 * SHA-384 costs about 2^128 for quantum attackers.
 *
 * INV 2 (domain separation), stated as built. Every signature the core checks is over a
 * message prefixed by a context string unique to its purpose (receipt, custody link, registry head), or is
 * fixed by an outside standard (Bitcoin, BIP-137, BIP-322, OpenTimestamps). The two fingerprints, receiptDigest
 * and custodyDigest, carry no prefix: each is SHA-256 of canonical JSON of an object whose top-level keys
 * differ by type ({bitcoin_signature, claim, qproof_signature} against {signature, transfer}), so by INV 1
 * the two never hash the same bytes. Fingerprints are only ever compared with fingerprints of the same type.
 * The two-hash fingerprints (receipt v5, custody v3, below) hash a 32-byte salt and then the same canonical
 * objects, so the same argument applies after the salt; their claim and transfer formats also differ.
 */
import { Buffer } from 'buffer';
import { sha256 } from '@noble/hashes/sha256';
import { sha384 } from '@noble/hashes/sha512';
import { sha3_256 } from '@noble/hashes/sha3';
import { kmac256 } from '@noble/hashes/sha3-addons';

export const utf8 = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'utf8'));
export const toHex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
export const fromHex = (s: string): Uint8Array => {
  if (!/^(?:[a-f0-9]{2})*$/.test(s)) throw new Error('Invalid lowercase hex');
  return Uint8Array.from(Buffer.from(s, 'hex'));
};
export const concat = (...parts: Uint8Array[]): Uint8Array => Uint8Array.from(Buffer.concat(parts.map(p => Buffer.from(p))));
export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export const sha256Hex = (b: Uint8Array): string => toHex(sha256(b));
export const sha384Hex = (b: Uint8Array): string => toHex(sha384(b));
export { sha256, sha384 };

export const HEX64 = /^[a-f0-9]{64}$/;
export const HEX96 = /^[a-f0-9]{96}$/;

/**
 * Two-hash fingerprints (receipt format v5, custody format v3). The fingerprint of a record is SHA-256 and
 * SHA3-256 of the same bytes, kept side by side: 64 bytes, 128 hex characters. Collision resistance is at
 * least that of the stronger of the two hashes, because a collision of the pair is a collision of each.
 * SHA-256 and SHA3-256 are unrelated designs (Merkle-Damgard against a Keccak sponge), so one cryptanalytic
 * break does not carry over to the other. Both are NIST standards (FIPS 180-4, FIPS 202). The two halves are
 * never XORed or otherwise mixed.
 *
 * Salt. A receipt or link fingerprint covers a secret 32-byte salt first, then the record:
 * fingerprint = SHA-256(salt || record) || SHA3-256(salt || record). The salt has a fixed length, so the
 * boundary between salt and record is unambiguous. The salt is a field of the signed record itself, so it
 * travels and is backed up with the record; anyone holding only the fingerprint (the registry server, a
 * calendar, a block explorer) cannot test guesses about the record against it.
 *
 * Salt derivation (deriveSalt). The salt is KMAC256 (NIST SP 800-185, built on Keccak) keyed with the
 * shadow-key seed, over the kind of record and its output or transaction, with the customization string
 * QPROOF/SALT/v1. So the 24 recovery words regenerate every salt, no device random number generator is
 * trusted for it, and, KMAC256 being a pseudorandom function, a salt (published with its record when the
 * record is shared) reveals nothing about the seed, and no salt reveals another. The seed's protection rests
 * on Keccak, not on SHA-256.
 *
 * Timestamping. OpenTimestamps starts from a 32-byte SHA-256 file digest. A two-hash fingerprint is
 * timestamped as a 64-byte file, so its stamp digest is SHA-256 of the 64 fingerprint bytes (stampDigest);
 * the standard `ots` tools verify it unchanged. The path from there into Bitcoin rests on SHA-256, as all
 * Bitcoin timestamps do.
 */
export const DIGEST = /^[a-f0-9]{64}(?:[a-f0-9]{64})?$/;
export const dualHex = (b: Uint8Array): string => toHex(sha256(b)) + toHex(sha3_256(b));
export const fingerprintHex = (saltHex: string, record: Uint8Array): string => {
  if (!HEX64.test(saltHex)) throw new Error('Bad salt');
  return dualHex(concat(fromHex(saltHex), record));
};
/** The 32-byte digest an OpenTimestamps proof starts from: the fingerprint itself for older one-hash fingerprints. */
export const stampDigest = (fingerprint: string): string => {
  if (HEX64.test(fingerprint)) return fingerprint;
  if (/^[a-f0-9]{128}$/.test(fingerprint)) return sha256Hex(fromHex(fingerprint));
  throw new Error('Bad fingerprint');
};
export const SALT_CUSTOMIZATION = 'QPROOF/SALT/v1';
/** The salt for a receipt (ref "txid:vout") or a custody link (ref "txid"), derived from the shadow-key seed. */
export function deriveSalt(seed: Uint8Array, kind: 'receipt' | 'link', ref: string): string {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('Bad seed');
  if (kind === 'receipt' ? !/^[a-f0-9]{64}:\d{1,5}$/.test(ref) : !HEX64.test(ref)) throw new Error('Bad salt reference');
  return toHex(kmac256(seed, utf8(kind + '\n' + ref), { dkLen: 32, personalization: utf8(SALT_CUSTOMIZATION) }));
}
export { sha3_256 };
