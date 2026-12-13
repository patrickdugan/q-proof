import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import {
  DEFAULT_SHADOW_ALGORITHM, decode64url, keyAlgorithm, keyId, shadowIdentity, shadowSign, shadowVerify,
} from '../src/shadow-key';
import { seed } from './fixtures';

// SLH-DSA-SHA2-128f signing takes tens of milliseconds here (seconds on a phone without a JIT), so this file signs only a handful of times.

test('new shadow keys are SLH-DSA-SHA2-128f, 50-byte DER, with the FIPS 205 OID', () => {
  assert.equal(DEFAULT_SHADOW_ALGORITHM, 'SLH-DSA-SHA2-128f');
  const id = shadowIdentity(seed(41));
  assert.equal(id.algorithm, 'SLH-DSA-SHA2-128f');
  const der = decode64url(id.public_key);
  assert.equal(der.length, 50);
  // 2.16.840.1.101.3.4.3.21 = id-slh-dsa-sha2-128f
  assert.equal(Buffer.from(der.subarray(0, 18)).toString('hex'), '3030300b0609608648016503040315032100');
  assert.equal(keyAlgorithm(id.public_key), 'SLH-DSA-SHA2-128f');
  assert.equal(id.key_id, keyId(id.public_key));
  assert.equal(shadowIdentity(seed(41)).public_key, id.public_key, 'keys are deterministic from the seed');
  assert.notEqual(shadowIdentity(seed(41), 'ML-DSA-65').public_key, id.public_key, 'the two algorithms give different keys');
});

test('SLH-DSA signatures are deterministic, verify, and keep contexts and keys apart (INV 3)', () => {
  const id = shadowIdentity(seed(42));
  const value = { a: 1, b: 'x' };
  const sig = shadowSign(seed(42), value, 'QPROOF/TEST/A');
  assert.equal(decode64url(sig).length, 17088);
  assert.equal(shadowSign(seed(42), value, 'QPROOF/TEST/A'), sig, 'deterministic');
  assert.equal(shadowVerify(value, sig, id.public_key, 'QPROOF/TEST/A'), true);
  assert.equal(shadowVerify(value, sig, id.public_key, 'QPROOF/TEST/B'), false, 'another context');
  assert.equal(shadowVerify({ a: 2, b: 'x' }, sig, id.public_key, 'QPROOF/TEST/A'), false, 'another value');
  assert.equal(shadowVerify(value, sig, shadowIdentity(seed(43)).public_key, 'QPROOF/TEST/A'), false, 'another key');
  // An ML-DSA-65 key with the same seed never accepts the SLH-DSA signature, and the reverse.
  const ml = shadowIdentity(seed(42), 'ML-DSA-65');
  assert.equal(shadowVerify(value, sig, ml.public_key, 'QPROOF/TEST/A'), false);
  const mlSig = shadowSign(seed(42), value, 'QPROOF/TEST/A', 'ML-DSA-65');
  assert.equal(shadowVerify(value, mlSig, ml.public_key, 'QPROOF/TEST/A'), true);
  assert.equal(shadowVerify(value, mlSig, id.public_key, 'QPROOF/TEST/A'), false);
});

// The whole suite runs with SLH-DSA keys too: QPROOF_TEST_ALG=SLH-DSA-SHA2-128f npm test (slow).
