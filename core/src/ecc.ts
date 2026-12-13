/**
 * The secp256k1 operations the core needs, from @noble/secp256k1 (audited, pure TypeScript).
 *
 * Verification follows Bitcoin's standardness rules for BIP-322 "simple" proofs: the 32-byte message is
 * already the sighash (no second hash), and signatures with a high S value are rejected, as Bitcoin Core's
 * policy rejects them, so a receipt has one signature form only.
 */
import * as necc from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';

necc.hashes.sha256 = sha256 as NonNullable<typeof necc.hashes.sha256>;
necc.hashes.hmacSha256 = ((key: Uint8Array, msg: Uint8Array) => hmac(sha256, key, msg)) as NonNullable<typeof necc.hashes.hmacSha256>;

/** compact64: r||s. Never throws. */
export function verifyCompact(sighash: Uint8Array, pubkey: Uint8Array, compact64: Uint8Array): boolean {
  try {
    return necc.verify(compact64, sighash, pubkey, { prehash: false, lowS: true });
  } catch {
    return false;
  }
}

/** For wallets and tests: a low-S compact signature over a 32-byte sighash. */
export function signCompact(sighash: Uint8Array, privateKey: Uint8Array): Uint8Array {
  return necc.sign(sighash, privateKey, { prehash: false, lowS: true });
}

export function publicKeyOf(privateKey: Uint8Array): Uint8Array {
  return necc.getPublicKey(privateKey, true);
}

/**
 * Bitcoin "signed message" signatures (BIP-137 and the Electrum form): 65 bytes, a header byte then r||s.
 * The header carries the recovery id (header - 27) & 3 and says which kind of key signed:
 *   27-30 uncompressed key (P2PKH only), 31-34 compressed key (Electrum and many wallets use these for every
 *   single-key address type), 35-38 P2SH-wrapped P2WPKH, 39-42 native P2WPKH.
 * The header is a claim about the address type, never trusted on its own: receipt.ts accepts a header only
 * for the output types it can sign for, and always checks that the recovered key controls the output.
 *
 * Returns the recovered public key (65-byte uncompressed for 27-30, else 33-byte compressed) and the header,
 * or null. High-S signatures are rejected, so each (key, message, header) has one accepted r||s. Never throws.
 */
export function recoverMessageKey(sig65: Uint8Array, digest32: Uint8Array): { pubkey: Uint8Array; header: number } | null {
  try {
    if (sig65.length !== 65 || digest32.length !== 32) return null;
    const h = sig65[0];
    if (h < 27 || h > 42) return null;
    const recovery = (h - 27) & 3;
    const rs = sig65.subarray(1);
    const sig = necc.Signature.fromBytes(rs, 'compact');
    if (sig.hasHighS()) return null;
    const recovered = Uint8Array.of(recovery, ...rs);
    const pub = necc.recoverPublicKey(recovered, digest32, { prehash: false });
    return { pubkey: necc.Point.fromBytes(pub).toBytes(h >= 31), header: h };
  } catch {
    return null;
  }
}

/** The compressed key for headers 31-34 and 39-42 (the native P2WPKH headers), as before; null otherwise. */
export function recoverMessageSigner(sig65: Uint8Array, digest32: Uint8Array): Uint8Array | null {
  const r = recoverMessageKey(sig65, digest32);
  return r && ((r.header >= 31 && r.header <= 34) || r.header >= 39) ? r.pubkey : null;
}

/** For wallets and tests: a BIP-137 message signature (header + recovery id; 39 is P2WPKH) over a 32-byte digest. */
export function signMessageCompact(digest32: Uint8Array, privateKey: Uint8Array, header = 39): Uint8Array {
  const rec = necc.sign(digest32, privateKey, { prehash: false, lowS: true, format: 'recovered' });
  return Uint8Array.of(header + rec[0], ...rec.subarray(1));
}
