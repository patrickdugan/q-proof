/**
 * Test and development helper only: the server never reads or verifies receipts (it accepts only a 64-hex
 * fingerprint, lib/registry.ts). This copy builds and checks the older v1, v2 and v4 receipts for the tests and
 * the local dev server. The receipt formats the wallets make now (v5, two-hash salted fingerprints) are defined
 * in core/src/receipt.ts; a v5 receipt reaches the registry as its stamp digest, SHA-256 of its 64-byte fingerprint.
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { sha256 } from '@noble/hashes/sha256';
import ecc from '../noble_ecc';
import bitcoinMessage from 'bitcoinjs-message';
import { canonical, keyId, verify } from './crypto';

export const RECEIPT_CONTEXT = 'QPROOF/MAINNET-OUTPUT/v1';

/**
 * What a receipt proves (see docs/RECEIPTS.md): the holder of this output's secp256k1 key bound it to the
 * named ML-DSA key. Ownership still rests on that ECDSA (BIP-322) signature. Anyone who recovers the
 * secp256k1 key, including a future quantum attacker, can sign a new claim naming their own ML-DSA key and
 * get an equally valid receipt. Only an anchor showing which receipt existed first separates the two.
 */
interface MainnetClaimBase {
  network: 'mainnet';
  txid: string;
  vout: number;
  address: string;
  value_sats: number;
  qproof_key: string;
}
export interface MainnetClaimV1 extends MainnetClaimBase { format: 'qproof-mainnet-output-v1' }
/** v2 adds the issue time, UTC to the second (YYYY-MM-DDTHH:MM:SSZ). */
export interface MainnetClaimV2 extends MainnetClaimBase { format: 'qproof-mainnet-output-v2'; issued_at: string }
/**
 * v4 (same as the core's 'qproof-output-v4'): the Bitcoin key signs a short line carrying a hash of the
 * key by its fingerprint, with the wallet's own "sign message" (BIP-137). The Q-Proof code never holds the
 * Bitcoin key; it receives only the signature.
 */
export interface MainnetClaimV4 extends MainnetClaimBase { format: 'qproof-output-v4'; issued_at: string }
export type MainnetClaim = MainnetClaimV1 | MainnetClaimV2 | MainnetClaimV4;
export const RECEIPT_CONTEXT_V4 = 'QPROOF/OUTPUT/v4';
export const contextFor = (claim: MainnetClaim) => (claim.format === 'qproof-output-v4' ? RECEIPT_CONTEXT_V4 : RECEIPT_CONTEXT);

/**
 * Proof that the receipt existed at a point in Bitcoin's history. It is attached after signing and is
 * not covered by the signatures; it commits to `receiptDigest(receipt)`.
 */
export interface ReceiptAnchor {
  type: 'opentimestamps';
  digest: string; // lowercase hex SHA-256 of the canonical signed receipt (claim + both signatures)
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

/** The bytes an anchor commits to: everything that is signed, never the anchor itself. */
export const receiptDigest = (receipt: MainnetReceipt) => Buffer.from(sha256(Buffer.from(canonical({
  claim: receipt.claim, bitcoin_signature: receipt.bitcoin_signature, qproof_signature: receipt.qproof_signature,
}), 'utf8'))).toString('hex');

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
  if (claim.format !== 'qproof-output-v4') return 'Q-Proof Bitcoin mainnet output v1\n' + canonical(claim);
  // Same as the core: "Q-Proof v4 " + SHA-256 hex of the domain-separated canonical claim (75 ASCII characters,
  // within Coldcard's 240-character message limit).
  return 'Q-Proof v4 ' + Buffer.from(sha256(Buffer.from('QPROOF/OUTPUT/v4/BIND\n' + canonical(claim), 'utf8'))).toString('hex');
};

const HALF_N = BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0');

/**
 * Mirrors the core's INV 5 clauses (b') and (c'): a canonical base64 65-byte signed-message signature with a
 * compressed-key header (31-34 or 39-42) and low S, whose recovered key is the P2WPKH key of claim.address.
 */
function verifyV4BitcoinSignature(claim: MainnetClaimV4, sig: string, outScript: Uint8Array): boolean {
  if (!/^[A-Za-z0-9+/]{86}[A-Za-z0-9+/=]{2}$/.test(sig)) return false;
  const b = Buffer.from(sig, 'base64');
  if (b.length !== 65 || b.toString('base64') !== sig) return false;
  const h = b[0];
  if (!((h >= 31 && h <= 34) || (h >= 39 && h <= 42))) return false;
  if (BigInt('0x' + Buffer.from(b.subarray(33)).toString('hex')) > HALF_N) return false;
  const payment = bitcoin.payments.p2wpkh({ address: claim.address });
  if (!payment.output || !Buffer.from(outScript).equals(Buffer.from(payment.output))) return false;
  return bitcoinMessage.verify(binding(claim), claim.address, sig, undefined, true) === true;
}

export function verifyMainnetReceipt(receipt: MainnetReceipt, txHex: string): boolean {
  try {
    const { claim, bitcoin_signature, qproof_signature, anchor } = receipt;
    const v4 = claim.format === 'qproof-output-v4';
    const v2 = claim.format === 'qproof-mainnet-output-v2' || v4;
    if ((claim.format !== 'qproof-mainnet-output-v1' && !v2) || claim.network !== 'mainnet' ||
      (v2 && (typeof claim.issued_at !== 'string' || !ISSUED_AT.test(claim.issued_at) || Number.isNaN(Date.parse(claim.issued_at)))) ||
      !/^[a-f0-9]{64}$/.test(claim.txid) || !Number.isSafeInteger(claim.vout) || claim.vout < 0 ||
      !Number.isSafeInteger(claim.value_sats) || claim.value_sats <= 0 ||
      Object.keys(claim).length !== (v2 ? 8 : 7) || Object.keys(receipt).length !== (anchor === undefined ? 3 : 4) ||
      typeof bitcoin_signature !== 'string' || (!v4 && !/^smp[A-Za-z0-9+/=]{1,200}$/.test(bitcoin_signature))) return false;
    // An attached anchor must commit to this exact signed receipt. Whether its proof reaches a Bitcoin block
    // is checked separately; a mismatched digest makes the whole receipt invalid.
    if (anchor !== undefined && (anchor.type !== 'opentimestamps' || anchor.digest !== receiptDigest(receipt) ||
      typeof anchor.proof !== 'string' || (anchor.bitcoin_block_height !== undefined && !Number.isSafeInteger(anchor.bitcoin_block_height)))) return false;
    keyId(claim.qproof_key);
    // Recomputing the txid only proves these raw bytes match the id. That the transaction is confirmed is
    // taken from the Electrum server the wallet is connected to; no Merkle inclusion proof is checked here.
    const tx = bitcoin.Transaction.fromHex(txHex);
    const out = tx.outs[claim.vout];
    if (tx.getId() !== claim.txid || !out || out.value !== BigInt(claim.value_sats)) return false;
    if (v4 && !bitcoin_signature.startsWith('smp')) {
      if (!verifyV4BitcoinSignature(claim as MainnetClaimV4, bitcoin_signature, out.script)) return false;
      return verify({ claim, bitcoin_signature }, qproof_signature, claim.qproof_key, RECEIPT_CONTEXT_V4);
    }
    const witness = Buffer.from(bitcoin_signature.slice(3), 'base64');
    if ('smp' + witness.toString('base64') !== bitcoin_signature ||
        witness[0] !== 2 || witness[1] < 9 || witness[1] > 73 || witness[2 + witness[1]] !== 33 ||
        witness.length !== 36 + witness[1]) return false;
    const pubkey = witness.subarray(3 + witness[1]);
    // HASH160(witness public key) must equal the 20-byte program of this output's P2WPKH script.
    const payment = bitcoin.payments.p2wpkh({ pubkey });
    if (payment.address !== claim.address || !payment.output || !Buffer.from(out.script).equals(Buffer.from(payment.output))) return false;
    const { signature, hashType } = bitcoin.script.signature.decode(witness.subarray(2, 2 + witness[1]));
    if (hashType !== bitcoin.Transaction.SIGHASH_ALL) return false;
    const tag = sha256(Buffer.from('BIP0322-signed-message'));
    const message = sha256(Buffer.concat([tag, tag, Buffer.from(binding(claim), 'utf8')]));
    const toSpend = new bitcoin.Transaction();
    toSpend.version = 0;
    toSpend.addInput(new Uint8Array(32), 0xffffffff, 0, bitcoin.script.compile([bitcoin.opcodes.OP_0, message]));
    toSpend.addOutput(payment.output, 0n);
    const toSign = new bitcoin.Transaction();
    toSign.version = 0;
    toSign.addInput(toSpend.getHash(), 0, 0);
    toSign.addOutput(Uint8Array.of(bitcoin.opcodes.OP_RETURN), 0n);
    const scriptCode = bitcoin.payments.p2pkh({ pubkey }).output;
    if (!scriptCode || !ecc.verify(toSign.hashForWitnessV0(0, scriptCode, 0n, hashType), pubkey, signature)) return false;
    return verify({ claim, bitcoin_signature }, qproof_signature, claim.qproof_key, contextFor(claim));
  } catch {
    return false;
  }
}
