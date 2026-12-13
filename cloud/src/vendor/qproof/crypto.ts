import { Buffer } from 'buffer';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128f } from '@noble/post-quantum/slh-dsa.js';
import { sha384 } from '@noble/hashes/sha512';
import { sha256 } from '@noble/hashes/sha256';
import { hkdf } from '@noble/hashes/hkdf';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Document = { [key: string]: any };
export interface Trust {
  algorithm: 'ML-DSA-65';
  service_id: string;
  public_key: string;
}
/** Shadow keys made from now on are SLH-DSA-SHA2-128f; earlier ones are ML-DSA-65 (core/shadow-key.ts). */
export type KeyAlgorithm = 'SLH-DSA-SHA2-128f' | 'ML-DSA-65';
export interface Identity {
  public_key: string;
  key_id: string;
  wallet_id: string;
  algorithm?: KeyAlgorithm;
}

export function canonical(value: unknown, depth = 0): string {
  if (depth > 12) throw new Error('JSON nesting exceeds limit');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) throw new Error('Only safe JSON integers are accepted');
    return String(value);
  }
  if (typeof value === 'string') {
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) throw new Error('Invalid Unicode');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (value.length > 256) throw new Error('Array exceeds limit');
    return '[' + value.map(v => canonical(v, depth + 1)).join(',') + ']';
  }
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const keys = Object.keys(value).sort();
    if (keys.length > 64 || keys.some(k => ['__proto__', 'constructor', 'prototype'].includes(k))) throw new Error('Invalid object keys');
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonical((value as Document)[k], depth + 1)).join(',') + '}';
  }
  throw new Error('Unsupported canonical value');
}

const utf8 = (s: string) => Buffer.from(s, 'utf8');
const digest = (b: Uint8Array) => Buffer.from(sha384(b)).toString('hex');
export const hash = (o: unknown) => digest(utf8(canonical(o)));
export const base64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/[=]+$/, '');
export function decode64(s: string): Uint8Array {
  if (typeof s !== 'string' || s.length > 24000 || !/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('Invalid base64url');
  const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (base64url(b) !== s) throw new Error('Noncanonical base64url');
  return b;
}
const prefix = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');
export const keyId = (key: string) => 'key_' + digest(decode64(key));
export function validTrust(trust: Trust): boolean {
  try {
    const b = Buffer.from(decode64(trust.public_key));
    return (
      trust.algorithm === 'ML-DSA-65' &&
      b.length === 1974 &&
      prefix.every((byte, index) => b[index] === byte) &&
      keyId(trust.public_key) === trust.service_id
    );
  } catch {
    return false;
  }
}
// SLH-DSA-SHA2-128f: OID 2.16.840.1.101.3.4.3.21; DER is an 18-byte prefix and the 32-byte key. Must match core/shadow-key.ts.
const slhPrefix = Buffer.from('3030300b0609608648016503040315032100', 'hex');
const SLH_SEED_DOMAIN = 'QPROOF/SHADOW-KEY/SLH-DSA-SHA2-128f/v1';
function keypair(seed: Uint8Array, algorithm: KeyAlgorithm) {
  if (seed.length !== 32) throw new Error('A 32-byte identity seed is required');
  if (algorithm === 'ML-DSA-65') return { der: prefix, keys: ml_dsa65.keygen(seed) };
  if (algorithm !== 'SLH-DSA-SHA2-128f') throw new Error('Unknown key algorithm');
  const seed48 = hkdf(sha256, seed, Buffer.from(SLH_SEED_DOMAIN, 'utf8'), undefined, 48);
  try {
    return { der: slhPrefix, keys: slh_dsa_sha2_128f.keygen(seed48) };
  } finally {
    seed48.fill(0);
  }
}
/** The algorithm a DER public key names, or null. */
export function keyAlgorithm(publicKey: string): KeyAlgorithm | null {
  try {
    const b = Buffer.from(decode64(publicKey));
    if (b.length === 50 && slhPrefix.every((byte, index) => b[index] === byte)) return 'SLH-DSA-SHA2-128f';
    if (b.length === 1974 && prefix.every((byte, index) => b[index] === byte)) return 'ML-DSA-65';
  } catch {
    /* not a key */
  }
  return null;
}
export function identity(seed: Uint8Array, algorithm: KeyAlgorithm = 'ML-DSA-65'): Identity {
  const { der, keys } = keypair(seed, algorithm);
  try {
    const public_key = base64url(Buffer.concat([der, keys.publicKey]));
    return {
      public_key,
      key_id: keyId(public_key),
      wallet_id: 'wal_' + digest(Buffer.concat([utf8('QPROOF/WALLET/v1\0'), decode64(public_key)])),
      algorithm,
    };
  } finally {
    keys.secretKey.fill(0);
  }
}
export function sign(seed: Uint8Array, value: unknown, context: string, algorithm: KeyAlgorithm = 'ML-DSA-65'): string {
  const { keys } = keypair(seed, algorithm);
  try {
    const msg = utf8(canonical(value));
    const opts = { context: utf8(context), extraEntropy: false as const };
    return base64url(
      algorithm === 'ML-DSA-65' ? ml_dsa65.sign(msg, keys.secretKey, opts) : slh_dsa_sha2_128f.sign(msg, keys.secretKey, opts),
    );
  } finally {
    keys.secretKey.fill(0);
  }
}
/** Verifies in the algorithm the public key itself names. Never throws. */
export function verify(value: unknown, signature: string, publicKey: string, context: string): boolean {
  try {
    const algorithm = keyAlgorithm(publicKey);
    const b = Buffer.from(decode64(publicKey));
    const msg = utf8(canonical(value));
    const opts = { context: utf8(context) };
    if (algorithm === 'ML-DSA-65') return ml_dsa65.verify(decode64(signature), msg, b.subarray(22), opts);
    if (algorithm === 'SLH-DSA-SHA2-128f') return slh_dsa_sha2_128f.verify(decode64(signature), msg, b.subarray(18), opts);
    return false;
  } catch {
    return false;
  }
}
export function verifyReceipt(r: Document, publicKey: string): boolean {
  try {
    if (r.format !== 'qproof-receipt-v1' || r.algorithm !== 'ML-DSA-65' || r.hash_algorithm !== 'SHA-384') return false;
    const { block, event, inclusion } = r;
    const h = block.header;
    const authorization = event.authorization;
    if (
      !authorization ||
      event.service_id !== keyId(publicKey) ||
      authorization.request.audience !== event.service_id ||
      authorization.request.wallet_id !== event.wallet_id ||
      authorization.request.path !== '/v1/' + event.kind ||
      authorization.request.key_id !== keyId(event.author_public_key) ||
      !verify(authorization.request, authorization.signature, event.author_public_key, 'QPROOF/REQUEST/v1')
    )
      return false;
    if (h.signing_key_id !== keyId(publicKey) || h.service_id !== keyId(publicKey) || block.hash !== hash(h)) return false;
    if (!verify(h, block.signature, publicKey, 'QPROOF/BLOCK/v1')) return false;
    if (!Number.isSafeInteger(h.event_count) || h.event_count < 1 || h.event_count > 256) return false;
    if (!Number.isSafeInteger(inclusion.index) || inclusion.index < 0 || inclusion.index >= h.event_count) return false;
    if (event.sequence !== h.first_sequence + inclusion.index || h.last_sequence - h.first_sequence + 1 !== h.event_count) return false;
    if (inclusion.path.length !== Math.ceil(Math.log2(h.event_count))) return false;
    let node = digest(Buffer.concat([Buffer.from([0]), utf8(canonical(event))]));
    let index = inclusion.index;
    let width = h.event_count;
    for (const step of inclusion.path) {
      if (!/^[a-f0-9]{96}$/.test(step.hash) || step.side !== (index % 2 ? 'left' : 'right')) return false;
      if (!(index % 2) && index + 1 >= width && step.hash !== node) return false;
      const pair = step.side === 'left' ? [step.hash, node] : [node, step.hash];
      node = digest(Buffer.concat([Buffer.from([1]), ...pair.map(v => Buffer.from(v, 'hex'))]));
      index = Math.floor(index / 2);
      width = Math.ceil(width / 2);
    }
    return node === h.merkle_root;
  } catch {
    return false;
  }
}
