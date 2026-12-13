import { bindingText, receiptDigest as coreReceiptDigest, stampDigest, verifyReceiptSignatures, type Network, type OutputClaim, type Receipt } from './core';
import { canonical } from './crypto';
import { activeNetwork } from './network';

export const RECEIPT_CONTEXT = 'QPROOF/MAINNET-OUTPUT/v1';

/**
 * What a receipt proves (see docs/RECEIPTS.md): the holder of this output's secp256k1 key bound it to the
 * named ML-DSA key. Ownership still rests on that ECDSA (BIP-322) signature. Anyone who recovers the
 * secp256k1 key, including a future quantum attacker, can sign a new claim naming their own ML-DSA key and
 * get an equally valid receipt. Only an anchor showing which receipt existed first separates the two.
 */
interface MainnetClaimBase {
  /** The network the wallet runs on (network.ts). Older v1 and v2 claims exist on the main network only. */
  network: Network;
  txid: string;
  vout: number;
  address: string;
  value_sats: number;
  qproof_key: string;
}
export interface MainnetClaimV1 extends MainnetClaimBase {
  format: 'qproof-mainnet-output-v1';
}
/** v2 adds the issue time, UTC to the second (YYYY-MM-DDTHH:MM:SSZ). */
export interface MainnetClaimV2 extends MainnetClaimBase {
  format: 'qproof-mainnet-output-v2';
  issued_at: string;
}
/**
 * v4 (same as the core's 'qproof-output-v4'): the Bitcoin key signs a short line carrying a hash of the
 * key by its fingerprint, with the wallet's own "sign message" (BIP-137). The Q-Proof code never holds the
 * Bitcoin key; it receives only the signature.
 */
export interface MainnetClaimV4 extends MainnetClaimBase {
  format: 'qproof-output-v4';
  issued_at: string;
}
/**
 * v5 (the core's 'qproof-output-v5'): as v4, plus a fresh secret
 * random 32-byte salt. The signed line carries SHA-256 and SHA3-256 of the claim side by side, and the
 * receipt's fingerprint is SHA-256 and SHA3-256 of the salt and the signed receipt (core/hash.ts).
 */
export interface MainnetClaimV5 extends MainnetClaimBase {
  format: 'qproof-output-v5';
  issued_at: string;
  salt: string;
}
export type MainnetClaim = MainnetClaimV1 | MainnetClaimV2 | MainnetClaimV4 | MainnetClaimV5;
export const RECEIPT_CONTEXT_V4 = 'QPROOF/OUTPUT/v4';
export const RECEIPT_CONTEXT_V5 = 'QPROOF/OUTPUT/v5';
export const contextFor = (claim: MainnetClaim) =>
  claim.format === 'qproof-output-v5' ? RECEIPT_CONTEXT_V5 : claim.format === 'qproof-output-v4' ? RECEIPT_CONTEXT_V4 : RECEIPT_CONTEXT;

/**
 * Proof that the receipt existed at a point in Bitcoin's history. It is attached after signing and is
 * not covered by the signatures; it commits to `receiptDigest(receipt)`.
 */
export interface ReceiptAnchor {
  type: 'opentimestamps';
  digest: string; // the stamp digest, receiptStamp(receipt): 64 lowercase hex
  proof: string; // standard base64 of the serialized .ots proof
  bitcoin_block_height?: number; // filled in once the proof is upgraded to a Bitcoin attestation
}

export interface MainnetReceipt {
  claim: MainnetClaim;
  bitcoin_signature: string;
  qproof_signature: string;
  anchor?: ReceiptAnchor;
}

const ISSUED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const issuedNow = (now = new Date()) => now.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The receipt's fingerprint, over everything that is signed and never the anchor (the core's receiptDigest):
 * two-hash and salted for v5 (128 hex), SHA-256 for older formats (64 hex). Custody links name receipts by it.
 */
export const receiptDigest = (receipt: MainnetReceipt) =>
  coreReceiptDigest({ claim: receipt.claim, bitcoin_signature: receipt.bitcoin_signature, qproof_signature: receipt.qproof_signature } as Receipt);
/** What gets timestamped and what the registry records: SHA-256 of a two-hash fingerprint (core stampDigest). */
export const receiptStamp = (receipt: MainnetReceipt) => stampDigest(receiptDigest(receipt));

/**
 * Picks the receipt that wins when two valid receipts claim the same output: the earliest Bitcoin anchor.
 * An anchored receipt beats an unanchored one; equal heights fall back to the earlier issue time, then to the
 * smaller digest so every verifier picks the same one. Callers must only pass anchors whose proofs they have
 * verified against Bitcoin block headers; an unverified anchor must be dropped first.
 */
export function earlierReceipt(a: MainnetReceipt, b: MainnetReceipt): MainnetReceipt {
  const height = (r: MainnetReceipt) => r.anchor?.bitcoin_block_height ?? Number.POSITIVE_INFINITY;
  if (height(a) !== height(b)) return height(a) < height(b) ? a : b;
  const issued = (r: MainnetReceipt) => (r.claim.format !== 'qproof-mainnet-output-v1' ? r.claim.issued_at : '9999');
  if (issued(a) !== issued(b)) return issued(a) < issued(b) ? a : b;
  return receiptDigest(a) <= receiptDigest(b) ? a : b;
}

export const binding = (claim: MainnetClaim) => {
  if (claim.format !== 'qproof-output-v4' && claim.format !== 'qproof-output-v5') return 'Q-Proof Bitcoin mainnet output v1\n' + canonical(claim);
  // The core's own line: "Q-Proof v5 " + SHA-256 and SHA3-256 hex of the domain-separated canonical claim
  // (139 ASCII characters; v4: SHA-256 only, 75), within Coldcard's 240-character message limit.
  return bindingText(claim as OutputClaim);
};

/**
 * Checks a receipt's signatures against the funding transaction with the Q-Proof core (core/receipt.ts,
 * INV 5), on this session's network. An attached anchor must commit to this exact signed receipt; whether its
 * proof reaches a Bitcoin block is checked by the core's anchor and standing checks (core-chain.ts).
 */
export function verifyMainnetReceipt(receipt: MainnetReceipt, txHex: string): boolean {
  try {
    const { anchor } = receipt;
    if (
      anchor !== undefined &&
      (anchor.type !== 'opentimestamps' ||
        anchor.digest !== receiptStamp(receipt) ||
        typeof anchor.proof !== 'string' ||
        (anchor.bitcoin_block_height !== undefined && !Number.isSafeInteger(anchor.bitcoin_block_height)))
    )
      return false;
    return verifyReceiptSignatures(receipt as Receipt, txHex, activeNetwork()).ok;
  } catch {
    return false;
  }
}
