/**
 * Ordinary P2TR (BIP322 simple key-path profile) and MuSig2 (BIP327 public KeyAgg + n-of-n
 * participant consent) enrollment verification adapters.
 *
 * Reuses @noble/secp256k1, core/src/taproot/adjunct.ts, canonical JSON, dual fingerprints,
 * and Q-Proof's SLH-DSA-SHA2-128f shadow verifier.
 *
 * Scope boundaries:
 *  - BIP322 simple key-path proves authorization under the output key at signing time only;
 *    it cannot determine whether a hidden script tree exists or how many people control the key.
 *  - BIP327 KeyAgg + participant policy enforces 2..16 distinct BIP340 x-only identities and
 *    requires individual participant consent signatures; one aggregate signature never proves
 *    the participant identity mapping.
 *  - No MuSig2 signing sessions, secret nonces, or mainnet spend authorization.
 */
import { Buffer } from 'buffer';
import { Point, schnorr } from '@noble/secp256k1';
import '../../ecc';
import { canonical, hasExactKeys } from '../../canonical';
import { bytesEqual, concat, dualHex, fromHex, sha256, toHex, utf8 } from '../../hash';
import { keyId, shadowVerify } from '../../shadow-key';
import { taprootPublicOutput } from '../../taproot/adjunct';
import { hexOf, normalizeSlhPublicKey, safeIntInRange } from '../range';
import { MAX_SATS, MAX_SEQ, SLH_SIG_B64URL_LEN, SLH_SIG_BYTES } from '../types';
import type { AdapterVerdictBase } from './interface';

export const P2TR_ENROLLMENT_CONTEXT = 'QPROOF/P2TR-ENROLLMENT/v1';
export const MUSIG2_ENROLLMENT_CONTEXT = 'QPROOF/MUSIG2-ENROLLMENT/v1';
const MUSIG2_CONSENT_DOMAIN = 'QPROOF/MUSIG2-CONSENT/v1\n';
const P2TR_CLAIM_DOMAIN = 'QPROOF/P2TR-CLAIM/v1\n';

const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function taggedHash(tag: string, data: Uint8Array): Uint8Array {
  const t = sha256(utf8(tag));
  return sha256(concat(t, t, data));
}

function bytesToBigInt(b: Uint8Array): bigint {
  return BigInt('0x' + toHex(b));
}

/**
 * BIP322 simple virtual transaction TapSighash digest for a P2TR output script (`5120 || xonly`).
 * Supports hashType 0 (SIGHASH_DEFAULT) and 1 (SIGHASH_ALL) only.
 */
export function bip322SimpleDigest(scriptPubKey: Uint8Array, message: Uint8Array, hashType: 0 | 1): Uint8Array {
  if (scriptPubKey.length !== 34 || scriptPubKey[0] !== 0x51 || scriptPubKey[1] !== 0x20) {
    throw new Error('Unsupported BIP322 scriptPubKey (requires 34-byte P2TR)');
  }
  const zero4 = new Uint8Array(4);
  const zero8 = new Uint8Array(8);
  const zero32 = new Uint8Array(32);
  const challenge = concat(Uint8Array.of(0x00, 0x20), taggedHash('BIP0322-signed-message', message));
  const toSpend = concat(
    zero4,
    Uint8Array.of(0x01),
    zero32,
    Uint8Array.of(0xff, 0xff, 0xff, 0xff),
    Uint8Array.of(challenge.length),
    challenge,
    zero4,
    Uint8Array.of(0x01),
    zero8,
    Uint8Array.of(scriptPubKey.length),
    scriptPubKey,
    zero4,
  );
  const toSpendTxid = sha256(sha256(toSpend));
  const outpoint = concat(toSpendTxid, zero4);
  const output = concat(zero8, Uint8Array.of(0x01, 0x6a));
  return taggedHash(
    'TapSighash',
    concat(
      Uint8Array.of(0x00, hashType),
      zero4,
      zero4,
      sha256(outpoint),
      sha256(zero8),
      sha256(concat(Uint8Array.of(scriptPubKey.length), scriptPubKey)),
      sha256(zero4),
      sha256(output),
      Uint8Array.of(0x00),
      zero4,
    ),
  );
}

/**
 * Strict BIP322 simple (`smp`) P2TR key-path verifier.
 * Accepts ONLY `smp` + canonical standard base64 of a single-item witness containing either:
 *  - 64-byte Schnorr signature (`0140 || sig64`), or
 *  - 65-byte Schnorr signature ending in SIGHASH_ALL (`0141 || sig64 || 01`).
 * Rejects prefixless signatures, full/proof-of-funds variants, script-path witnesses, and annexes.
 */
export function verifyBip322SimpleP2tr(
  scriptPubKey: Uint8Array,
  message: Uint8Array,
  encodedSignature: string,
): boolean {
  try {
    if (
      typeof encodedSignature !== 'string' ||
      encodedSignature.length > 100 ||
      !encodedSignature.startsWith('smp') ||
      message.length > 4096 ||
      scriptPubKey.length !== 34 ||
      scriptPubKey[0] !== 0x51 ||
      scriptPubKey[1] !== 0x20
    ) {
      return false;
    }
    const b64 = encodedSignature.slice(3);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false;
    const witness = Uint8Array.from(Buffer.from(b64, 'base64'));
    if (Buffer.from(witness).toString('base64') !== b64) return false;

    let hashType: 0 | 1;
    if (witness.length === 66 && witness[0] === 0x01 && witness[1] === 0x40) {
      hashType = 0;
    } else if (witness.length === 67 && witness[0] === 0x01 && witness[1] === 0x41 && witness[66] === 0x01) {
      hashType = 1;
    } else {
      return false;
    }
    const sig = witness.subarray(2, 66);
    const digest = bip322SimpleDigest(scriptPubKey, message, hashType);
    return schnorr.verify(sig, digest, scriptPubKey.subarray(2));
  } catch {
    return false;
  }
}

/** Parse a 33-byte compressed secp256k1 public key strictly (prefix 0x02 or 0x03). */
function parseCompressedPoint(key: Uint8Array): ReturnType<typeof Point.fromBytes> {
  if (!(key instanceof Uint8Array) || key.length !== 33 || (key[0] !== 0x02 && key[0] !== 0x03)) {
    throw new Error('Invalid 33-byte compressed secp256k1 public key');
  }
  return Point.fromBytes(key);
}

/**
 * BIP327 KeyAgg over an ordered list of 1..16 compressed 33-byte public keys.
 * Returns the compressed 33-byte aggregate point (preserving parity for subsequent tweaks)
 * and its 32-byte x-only representation.
 */
export function musig2KeyAgg(compressedKeys: readonly Uint8Array[]): {
  compressed: Uint8Array;
  xonly: Uint8Array;
} {
  if (!Array.isArray(compressedKeys) || compressedKeys.length < 1 || compressedKeys.length > 16) {
    throw new Error('MuSig2 KeyAgg requires 1..16 compressed public keys');
  }
  const points = compressedKeys.map(parseCompressedPoint);
  const first = compressedKeys[0];
  let second: Uint8Array = new Uint8Array(33);
  for (const k of compressedKeys) {
    if (!bytesEqual(k, first)) {
      second = k;
      break;
    }
  }
  const L = taggedHash('KeyAgg list', concat(...compressedKeys));
  let acc: ReturnType<typeof Point.fromBytes> | null = null;
  for (let i = 0; i < compressedKeys.length; i++) {
    const k = compressedKeys[i];
    const coeff = bytesEqual(k, second)
      ? 1n
      : bytesToBigInt(taggedHash('KeyAgg coefficient', concat(L, k))) % SECP256K1_ORDER;
    if (coeff === 0n) continue;
    const term = points[i].multiply(coeff);
    if (acc === null) {
      acc = term;
    } else {
      const sum: ReturnType<typeof Point.fromBytes> = acc.add(term);
      acc = sum.equals(Point.ZERO) ? null : sum;
    }
  }
  if (acc === null || acc.equals(Point.ZERO)) {
    throw new Error('MuSig2 aggregate key is point at infinity');
  }
  const comp = acc.toBytes(true);
  return { compressed: comp, xonly: comp.subarray(1) };
}

/** BIP327 ApplyTweak on a public key point (plain or x-only Taproot tweak). */
export function musig2PublicTweak(
  compressedKey: Uint8Array,
  tweak: Uint8Array,
  isXOnly: boolean,
): { compressed: Uint8Array; xonly: Uint8Array } {
  if (!(tweak instanceof Uint8Array) || tweak.length !== 32) {
    throw new Error('Tweak must be 32 bytes');
  }
  const t = bytesToBigInt(tweak);
  if (t >= SECP256K1_ORDER) throw new Error('Tweak out of secp256k1 order range');
  let p = parseCompressedPoint(compressedKey);
  if (isXOnly && compressedKey[0] === 0x03) {
    p = p.negate();
  }
  const out = t === 0n ? p : p.add(Point.BASE.multiply(t));
  if (out.equals(Point.ZERO)) throw new Error('Tweaked public key is point at infinity');
  const comp = out.toBytes(true);
  return { compressed: comp, xonly: comp.subarray(1) };
}

/**
 * Q-Proof participant policy for MuSig2 enrollment:
 * Requires 2..16 distinct BIP340 x-only identities (refuses repeated keys AND
 * opposite-parity encodings of the same x-coordinate as separate participants).
 */
export function enrolledMusig2InternalKey(compressedKeys: readonly Uint8Array[]): Uint8Array {
  if (!Array.isArray(compressedKeys) || compressedKeys.length < 2 || compressedKeys.length > 16) {
    throw new Error('Enrolled MuSig2 policy requires 2..16 participants');
  }
  const xCoords = new Set<string>();
  for (const k of compressedKeys) {
    parseCompressedPoint(k);
    const xHex = toHex(k.subarray(1));
    if (xCoords.has(xHex)) {
      throw new Error('Duplicate BIP340 x-only identity in MuSig2 participant list');
    }
    xCoords.add(xHex);
  }
  return musig2KeyAgg(compressedKeys).xonly;
}

export interface OrdinaryP2trEnrollmentClaim {
  format: 'qproof-p2tr-enrollment-v1';
  network: string;
  txid: string;
  vout: number;
  value_sats: number;
  script_pubkey: string;
  shadow_key_id: string;
  nonce: string;
}

export interface OrdinaryP2trEnrollment {
  claim: OrdinaryP2trEnrollmentClaim;
  bip322_signature: string;
  shadow_public_key: string;
  shadow_signature: string;
}

export type OrdinaryP2trVerdict =
  | (AdapterVerdictBase<'ordinary-p2tr-enrollment'> & {
      status: 'output-key-authenticated';
      authority_scope: 'output-key-only';
      claim_digest: string;
      shadow_key_id: string;
      script_pubkey: string;
    })
  | (AdapterVerdictBase<'ordinary-p2tr-enrollment'> & {
      status: 'rejected';
      reason: string;
    });

export function p2trClaimMessage(claim: OrdinaryP2trEnrollmentClaim): Uint8Array {
  return utf8(P2TR_CLAIM_DOMAIN + canonical(claim));
}

export function verifyOrdinaryP2trEnrollment(enrollment: unknown): OrdinaryP2trVerdict {
  try {
    if (
      !hasExactKeys(enrollment, ['claim', 'bip322_signature', 'shadow_public_key', 'shadow_signature'])
    ) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'malformed-envelope', settlement: 'not-evaluated' };
    }
    const e = enrollment as unknown as OrdinaryP2trEnrollment;
    if (
      !hasExactKeys(e.claim, [
        'format',
        'network',
        'txid',
        'vout',
        'value_sats',
        'script_pubkey',
        'shadow_key_id',
        'nonce',
      ])
    ) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'malformed-claim', settlement: 'not-evaluated' };
    }
    const c = e.claim;
    if (
      c.format !== 'qproof-p2tr-enrollment-v1' ||
      !hexOf(c.network, 64) ||
      !hexOf(c.txid, 64) ||
      !safeIntInRange(c.vout, 0, MAX_SEQ) ||
      !safeIntInRange(c.value_sats, 1, MAX_SATS) ||
      !hexOf(c.script_pubkey, 68) ||
      !c.script_pubkey.startsWith('5120') ||
      !hexOf(c.nonce, 64)
    ) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'invalid-claim-values', settlement: 'not-evaluated' };
    }
    const normPub = normalizeSlhPublicKey(e.shadow_public_key);
    if (keyId(normPub) !== c.shadow_key_id) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'shadow-key-mismatch', settlement: 'not-evaluated' };
    }
    if (typeof e.shadow_signature !== 'string' || e.shadow_signature.length !== SLH_SIG_B64URL_LEN) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'invalid-shadow-sig-length', settlement: 'not-evaluated' };
    }
    const msg = p2trClaimMessage(c);
    if (!verifyBip322SimpleP2tr(fromHex(c.script_pubkey), msg, e.bip322_signature)) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'invalid-bip322-signature', settlement: 'not-evaluated' };
    }
    if (
      !shadowVerify(
        { claim: c, bip322_signature: e.bip322_signature },
        e.shadow_signature,
        normPub,
        P2TR_ENROLLMENT_CONTEXT,
      )
    ) {
      return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'invalid-shadow-acceptance', settlement: 'not-evaluated' };
    }
    return {
      adapter: 'ordinary-p2tr-enrollment',
      status: 'output-key-authenticated',
      authority_scope: 'output-key-only',
      claim_digest: dualHex(msg),
      shadow_key_id: c.shadow_key_id,
      script_pubkey: c.script_pubkey,
      settlement: 'not-evaluated',
    };
  } catch {
    return { adapter: 'ordinary-p2tr-enrollment', status: 'rejected', reason: 'verification-error', settlement: 'not-evaluated' };
  }
}

export interface Musig2Participant {
  id: string;
  compressed_key: string;
}

export interface Musig2Agreement {
  format: 'qproof-musig2-enrollment-v1';
  network: string;
  nonce: string;
  participants: Musig2Participant[];
  taproot_root: string; // '' for key-only, or 64-char hex 32-byte Merkle root
  value_sats: number;
  shadow_key_id: string;
  application_digest: string;
}

export interface Musig2Enrollment {
  agreement: Musig2Agreement;
  /** Individual BIP340 Schnorr consent from EVERY participant in exact participant order. */
  participant_consents: string[];
  shadow_public_key: string;
  shadow_signature: string;
}

export type Musig2EnrollmentVerdict =
  | (AdapterVerdictBase<'musig2-enrollment'> & {
      status: 'musig2-enrollment-authenticated';
      participant_count: number;
      internal_key: string;
      script_pubkey: string;
      agreement_digest: string;
      shadow_key_id: string;
    })
  | (AdapterVerdictBase<'musig2-enrollment'> & {
      status: 'rejected';
      reason: string;
    });

export function musig2ConsentDigest(agreement: Musig2Agreement): Uint8Array {
  return fromHex(dualHex(utf8(MUSIG2_CONSENT_DOMAIN + canonical(agreement))));
}

/**
 * Verify n-of-n MuSig2 contract enrollment:
 *  - Validates 2..16 distinct participant IDs and distinct BIP340 x-only identities.
 *  - Recomputes BIP327 aggregate internal key and BIP341 P2TR scriptPubKey.
 *  - Independently verifies EVERY participant's individual BIP340 Schnorr signature.
 *  - Verifies the shadow authority SLH-DSA countersignature over `{ agreement, participant_consents }`.
 */
export function verifyMusig2ContractEnrollment(
  enrollment: unknown,
  expectedScriptPubKey?: string,
): Musig2EnrollmentVerdict {
  try {
    if (
      !hasExactKeys(enrollment, ['agreement', 'participant_consents', 'shadow_public_key', 'shadow_signature'])
    ) {
      return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'malformed-envelope', settlement: 'not-evaluated' };
    }
    const e = enrollment as unknown as Musig2Enrollment;
    const a = e.agreement;
    if (
      !hasExactKeys(a, [
        'format',
        'network',
        'nonce',
        'participants',
        'taproot_root',
        'value_sats',
        'shadow_key_id',
        'application_digest',
      ])
    ) {
      return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'malformed-agreement', settlement: 'not-evaluated' };
    }
    if (
      a.format !== 'qproof-musig2-enrollment-v1' ||
      !hexOf(a.network, 64) ||
      !hexOf(a.nonce, 64) ||
      !(a.taproot_root === '' || hexOf(a.taproot_root, 64)) ||
      !safeIntInRange(a.value_sats, 1, MAX_SATS) ||
      !hexOf(a.application_digest, 128) ||
      !Array.isArray(a.participants) ||
      a.participants.length < 2 ||
      a.participants.length > 16 ||
      !Array.isArray(e.participant_consents) ||
      e.participant_consents.length !== a.participants.length
    ) {
      return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'invalid-agreement-values', settlement: 'not-evaluated' };
    }
    const ids = new Set<string>();
    const compressedKeys: Uint8Array[] = [];
    for (const p of a.participants) {
      if (!hasExactKeys(p, ['id', 'compressed_key']) || !hexOf(p.id, 64) || ids.has(p.id) || !hexOf(p.compressed_key, 66)) {
        return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'invalid-participant', settlement: 'not-evaluated' };
      }
      ids.add(p.id);
      compressedKeys.push(fromHex(p.compressed_key));
    }
    const internal = enrolledMusig2InternalKey(compressedKeys);
    const derived = taprootPublicOutput(internal, a.taproot_root === '' ? undefined : fromHex(a.taproot_root));
    const scriptHex = toHex(derived.script);
    if (expectedScriptPubKey !== undefined && scriptHex !== expectedScriptPubKey) {
      return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'script-pubkey-mismatch', settlement: 'not-evaluated' };
    }

    const digest = musig2ConsentDigest(a);
    for (let i = 0; i < a.participants.length; i++) {
      const sigHex = e.participant_consents[i];
      if (!hexOf(sigHex, 128)) {
        return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'malformed-participant-sig', settlement: 'not-evaluated' };
      }
      const xonlyPub = compressedKeys[i].subarray(1);
      if (!schnorr.verify(fromHex(sigHex), digest, xonlyPub)) {
        return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'invalid-participant-consent', settlement: 'not-evaluated' };
      }
    }

    const normPub = normalizeSlhPublicKey(e.shadow_public_key);
    if (keyId(normPub) !== a.shadow_key_id) {
      return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'shadow-key-mismatch', settlement: 'not-evaluated' };
    }
    if (
      typeof e.shadow_signature !== 'string' ||
      e.shadow_signature.length !== SLH_SIG_B64URL_LEN ||
      !shadowVerify(
        { agreement: a, participant_consents: e.participant_consents },
        e.shadow_signature,
        normPub,
        MUSIG2_ENROLLMENT_CONTEXT,
      )
    ) {
      return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'invalid-shadow-acceptance', settlement: 'not-evaluated' };
    }

    return {
      adapter: 'musig2-enrollment',
      status: 'musig2-enrollment-authenticated',
      participant_count: a.participants.length,
      internal_key: toHex(internal),
      script_pubkey: scriptHex,
      agreement_digest: toHex(digest),
      shadow_key_id: a.shadow_key_id,
      settlement: 'not-evaluated',
    };
  } catch {
    return { adapter: 'musig2-enrollment', status: 'rejected', reason: 'verification-error', settlement: 'not-evaluated' };
  }
}

export { SLH_SIG_BYTES };
