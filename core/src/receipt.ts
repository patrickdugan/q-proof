/**
 * Type B receipts: the owner of a Bitcoin output binds it to a shadow key.
 *
 * A receipt carries a claim (which output, its value and address, which shadow key) and two signatures
 * over it:
 *   1. a BIP-322 "simple" signature by the output's own secp256k1 key over a text binding of the claim;
 *   2. a shadow-key signature (SLH-DSA-SHA2-128f, or ML-DSA-65 for older keys) by the named shadow key over the claim and the first signature.
 *
 * What a valid receipt proves, and no more: at the time it was made, whoever held the output's secp256k1
 * key chose this shadow key. Anyone who later recovers that secp256k1 key, a quantum attacker included,
 * can make another valid receipt for the same output naming their own shadow key. Signatures alone can
 * never tell the two apart; only evidence of time can. That is why this module only checks signatures,
 * and why standing.ts, never this module, decides which receipt counts.
 *
 * INV 5 (signature validity). verifyReceiptSignatures returns ok only if
 *   (a) the claim is well formed, names the configured network, and its txid, vout, value and address
 *       match an output of the supplied transaction bytes, whose txid recomputes to claim.txid;
 *   (b) the witness public key hashes (HASH160) to that output's P2WPKH program;
 *   (c) the BIP-322 signature verifies under that public key over this claim's binding text;
 *   or, for formats v4 and v5 only, in place of (b) and (c):
 *   (b') the Bitcoin signature is a 65-byte signed-message signature (BIP-137, or the Electrum form) with
 *        low S and a header allowed for the output's type (messageOutputPayment), and
 *   (c') the output is single-key P2WPKH, P2PKH or P2SH-wrapped P2WPKH, and the public key the signature
 *        recovers over this claim's binding text, in the form its header names, builds exactly that output's
 *        script and the claimed address;
 *   (d) the shadow-key signature verifies under claim.qproof_key over {claim, bitcoin_signature} with the
 *       receipt context for the claim's format.
 *
 * Informal proof. Each clause is checked in order and any failure returns early (code below, comments
 * (a) to (d)). The BIP-322 sighash commits to the binding text through the tagged message hash and to the
 * output script through to_spend, so (c) ties the claim to the key that controls this exact output.
 * Clause (d) covers bitcoin_signature as well as the claim, so a receipt's two signatures cannot be
 * recombined across receipts.
 *
 * For v4 and v5, (c') holds exactly when the signature verifies under the recovered key: ECDSA recovery
 * returns the key under which the signature is valid for that digest, and the digest commits to the binding
 * text, which commits to every claim field, the full shadow key (and for v5 the salt) included: for v4
 * through the SHA-256 of the domain-separated canonical claim (collision resistance of SHA-256), for v5
 * through its SHA-256 and SHA3-256 side by side (collision resistance of the stronger of the two). A signed-message signature has more than one encoding
 * (the 31-34 and 39-42 headers); that cannot be used to make a new valid receipt, because (d) signs the
 * exact bitcoin_signature string. The v4 and v5 texts are each one short ASCII line, so a wallet's message box cannot
 * alter it by changing line endings or character encoding.
 *
 * Why v4 and v5 exist: any wallet's "sign message" can produce (b'), so the Q-Proof code never holds or sees
 * the Bitcoin key; the wallet signs and returns only the signature.
 *
 * The anchor field (an OpenTimestamps proof) is not covered by either signature and is never trusted
 * here: its contents are checked from first principles in anchor.ts. Its optional bitcoin_block_height is
 * a hint for display; no decision in the core reads it (INV 9).
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { canonical, hasExactKeys } from './canonical';
import { addressTypeOf } from './address-types';
import { recoverMessageKey, verifyCompact } from './ecc';
import { bytesEqual, concat, dualHex, fingerprintHex, fromHex, HEX64, sha256, sha256Hex, utf8 } from './hash';
import { bitcoinParams, isNetwork, type Network } from './network';
import { keyId, shadowVerify } from './shadow-key';

export type ClaimFormat = 'qproof-mainnet-output-v1' | 'qproof-mainnet-output-v2' | 'qproof-output-v3' | 'qproof-output-v4' | 'qproof-output-v5';

export interface OutputClaim {
  format: ClaimFormat;
  network: Network;
  txid: string;
  vout: number;
  address: string;
  value_sats: number;
  qproof_key: string;
  /** v2 to v5. The signer's own clock: shown to people, never used to decide anything (INV 9). */
  issued_at?: string;
  /** v5. The owner's secret 32-byte salt (hex), deriveSalt(seed, 'receipt', txid:vout), hashed first into the receipt's fingerprint (hash.ts). */
  salt?: string;
}

export interface ReceiptAnchor {
  type: 'opentimestamps';
  /** The digest the proof starts from: stampDigest(receiptDigest(receipt)), 64 lowercase hex. */
  digest: string;
  /** Standard base64 of a detached .ots proof for that digest. */
  proof: string;
  /** Display hint only. Never trusted (INV 9). */
  bitcoin_block_height?: number;
}

export interface Receipt {
  claim: OutputClaim;
  bitcoin_signature: string;
  qproof_signature: string;
  anchor?: ReceiptAnchor;
}

/** Per format: claim keys, shadow-key signing context, BIP-322 binding prefix. v1 and v2 exist on mainnet already. */
const FORMATS: Record<ClaimFormat, { keys: string[]; context: string; prefix: string; mainnetOnly: boolean }> = {
  'qproof-mainnet-output-v1': {
    keys: ['format', 'network', 'txid', 'vout', 'address', 'value_sats', 'qproof_key'],
    context: 'QPROOF/MAINNET-OUTPUT/v1', prefix: 'Q-Proof Bitcoin mainnet output v1\n', mainnetOnly: true,
  },
  'qproof-mainnet-output-v2': {
    keys: ['format', 'network', 'txid', 'vout', 'address', 'value_sats', 'qproof_key', 'issued_at'],
    context: 'QPROOF/MAINNET-OUTPUT/v1', prefix: 'Q-Proof Bitcoin mainnet output v1\n', mainnetOnly: true,
  },
  'qproof-output-v3': {
    keys: ['format', 'network', 'txid', 'vout', 'address', 'value_sats', 'qproof_key', 'issued_at'],
    context: 'QPROOF/OUTPUT/v3', prefix: 'Q-Proof Bitcoin output v3\n', mainnetOnly: false,
  },
  // v4: the Bitcoin key signs a short line carrying a hash of the claim, so any wallet's "sign message"
  // can sign it and the Q-Proof code never needs the Bitcoin key (see INV 5).
  'qproof-output-v4': {
    keys: ['format', 'network', 'txid', 'vout', 'address', 'value_sats', 'qproof_key', 'issued_at'],
    context: 'QPROOF/OUTPUT/v4', prefix: 'Q-Proof v4 ', mainnetOnly: false,
  },
  // v5: as v4, with a salt in the claim, SHA-256 and SHA3-256 of the claim side by side in the signed line,
  // and a two-hash salted fingerprint (hash.ts).
  'qproof-output-v5': {
    keys: ['format', 'network', 'txid', 'vout', 'address', 'value_sats', 'qproof_key', 'issued_at', 'salt'],
    context: 'QPROOF/OUTPUT/v5', prefix: 'Q-Proof v5 ', mainnetOnly: false,
  },
};
/** Formats the Bitcoin key signs as one short line with a wallet's "sign message" (or BIP-322). */
const LINE_FORMATS: readonly ClaimFormat[] = ['qproof-output-v4', 'qproof-output-v5'];
const ISSUED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const BIP322_TAG = sha256(utf8('BIP0322-signed-message'));

export const receiptContext = (claim: OutputClaim): string => FORMATS[claim.format].context;
/**
 * The text the output's secp256k1 key signs. v1 to v3 sign the whole claim. v4 signs one short ASCII line,
 * "Q-Proof v4 " followed by the SHA-256 (hex) of the domain-separated canonical claim, 75 characters in all,
 * so every wallet's "sign message" can sign it, Coldcard's 240-character limit included. The hash covers every
 * claim field, the full shadow key among them; collision resistance of SHA-256 makes the short line bind the
 * whole claim (INV 5).
 */
export const V4_BIND_DOMAIN = 'QPROOF/OUTPUT/v4/BIND\n';
/**
 * v5 signs "Q-Proof v5 " followed by SHA-256 and SHA3-256 (hex, side by side) of the claim's 32 salt bytes
 * followed by the domain-separated canonical claim (salt first, as every Q-Proof two-hash is):
 * 139 ASCII characters, within Coldcard's 240. The line binds the whole claim, salt included, unless both
 * hashes collide at once (INV 5).
 */
export const V5_BIND_DOMAIN = 'QPROOF/OUTPUT/v5/BIND\n';
export const bindingText = (claim: OutputClaim): string =>
  claim.format === 'qproof-output-v5'
    ? FORMATS[claim.format].prefix + dualHex(concat(fromHex(claim.salt as string), utf8(V5_BIND_DOMAIN + canonical(claim))))
    : claim.format === 'qproof-output-v4'
      ? FORMATS[claim.format].prefix + sha256Hex(utf8(V4_BIND_DOMAIN + canonical(claim)))
      : FORMATS[claim.format].prefix + canonical(claim);

/** Bitcoin signed-message digest (BIP-137): double SHA-256 of the magic prefix and the message, each length-prefixed. */
export function messageDigest(text: string): Uint8Array {
  const varint = (n: number) => n < 0xfd ? Uint8Array.of(n) : n <= 0xffff ? Uint8Array.of(0xfd, n & 0xff, n >> 8) : (() => { throw new Error('Message too long'); })();
  const magic = utf8('Bitcoin Signed Message:\n');
  const msg = utf8(text);
  return sha256(sha256(concat(varint(magic.length), magic, varint(msg.length), msg)));
}

/**
 * The receipt's fingerprint, over canonical {claim, bitcoin_signature, qproof_signature}: for v5, the
 * two-hash salted fingerprint (128 hex, hash.ts), salted with claim.salt; for older formats, SHA-256 (64 hex).
 * It excludes the anchor, so the anchor can be attached after signing; it includes both signatures, so a
 * timestamp dates this exact receipt and no other (INV 2). A timestamp starts from stampDigest of it.
 */
export function receiptDigest(r: Receipt): string {
  const signed = utf8(canonical({ claim: r.claim, bitcoin_signature: r.bitcoin_signature, qproof_signature: r.qproof_signature }));
  return r.claim?.format === 'qproof-output-v5' ? fingerprintHex(r.claim.salt as string, signed) : sha256Hex(signed);
}

/** The BIP-322 sighash for a binding text and a P2WPKH output script (for signing in wallets and tests). */
export function bip322Sighash(text: string, outputScript: Uint8Array, pubkey: Uint8Array): Uint8Array {
  const message = sha256(concat(BIP322_TAG, BIP322_TAG, utf8(text)));
  const toSpend = new bitcoin.Transaction();
  toSpend.version = 0;
  toSpend.addInput(new Uint8Array(32), 0xffffffff, 0, bitcoin.script.compile([bitcoin.opcodes.OP_0, message]));
  toSpend.addOutput(outputScript, 0n);
  const toSign = new bitcoin.Transaction();
  toSign.version = 0;
  toSign.addInput(toSpend.getHash(), 0, 0);
  toSign.addOutput(Uint8Array.of(bitcoin.opcodes.OP_RETURN), 0n);
  const scriptCode = bitcoin.payments.p2pkh({ pubkey }).output!;
  return toSign.hashForWitnessV0(0, scriptCode, 0n, bitcoin.Transaction.SIGHASH_ALL);
}

export type ReceiptCheck =
  | { ok: true; digest: string; outpoint: string; key_id: string; value_sats: number }
  | { ok: false; reason: string };

/** Structural check of a claim, without the transaction. Never throws. */
export function claimProblem(claim: unknown, network: Network): string | null {
  if (claim === null || typeof claim !== 'object') return 'Claim is not an object';
  const c = claim as OutputClaim;
  const f = typeof c.format === 'string' && Object.prototype.hasOwnProperty.call(FORMATS, c.format) ? FORMATS[c.format] : undefined;
  if (!f) return 'Unknown claim format';
  if (!hasExactKeys(c, f.keys)) return 'Claim has unexpected fields';
  if (!isNetwork(c.network) || c.network !== network) return 'Claim is for another network';
  if (f.mainnetOnly && c.network !== 'mainnet') return 'This claim format is mainnet only';
  if (!HEX64.test(c.txid)) return 'Bad txid';
  if (!Number.isSafeInteger(c.vout) || c.vout < 0 || c.vout > 0xffff) return 'Bad vout';
  if (!Number.isSafeInteger(c.value_sats) || c.value_sats <= 0) return 'Bad value';
  if (typeof c.address !== 'string' || c.address.length > 100) return 'Bad address';
  if (c.issued_at !== undefined && (typeof c.issued_at !== 'string' || !ISSUED_AT.test(c.issued_at) || Number.isNaN(Date.parse(c.issued_at))))
    return 'Bad issued_at';
  if (c.salt !== undefined && (typeof c.salt !== 'string' || !HEX64.test(c.salt))) return 'Bad salt';
  try {
    keyId(c.qproof_key);
  } catch {
    return 'Bad shadow key';
  }
  return null;
}

/**
 * For (b') and (c'): the single-key payment a recovered message key would make for this output, from the output's
 * address-type module (address-types.ts), or why not: 'type' if no module covers the output, 'header' if the
 * signature's header does not fit the type.
 */
export function messageOutputPayment(script: Uint8Array, pubkey: Uint8Array, header: number, network: Network): bitcoin.Payment | 'type' | 'header' {
  const m = addressTypeOf(script);
  if (!m) return 'type';
  if (!m.header(header)) return 'header';
  return m.payment(pubkey, network);
}

/** INV 5. Never throws. */
export function verifyReceiptSignatures(r: Receipt, txHex: string, network: Network): ReceiptCheck {
  const fail = (reason: string): ReceiptCheck => ({ ok: false, reason });
  try {
    if (!hasExactKeys(r, r.anchor === undefined ? ['claim', 'bitcoin_signature', 'qproof_signature'] : ['claim', 'bitcoin_signature', 'qproof_signature', 'anchor']))
      return fail('Receipt has unexpected fields');
    // (a) claim and transaction output
    const problem = claimProblem(r.claim, network);
    if (problem) return fail(problem);
    const c = r.claim;
    const tx = bitcoin.Transaction.fromHex(txHex);
    if (tx.getId() !== c.txid) return fail('Transaction bytes do not match the claimed txid');
    const out = tx.outs[c.vout];
    if (!out || out.value !== BigInt(c.value_sats)) return fail('Claimed output or value not in the transaction');
    if (typeof r.bitcoin_signature !== 'string') return fail('Bad Bitcoin signature encoding');
    if (r.bitcoin_signature.startsWith('smp')) {
      // (b) witness public key controls this P2WPKH output
      if (!/^smp[A-Za-z0-9+/=]{1,200}$/.test(r.bitcoin_signature)) return fail('Bad BIP-322 signature encoding');
      const w = Uint8Array.from(Buffer.from(r.bitcoin_signature.slice(3), 'base64'));
      if ('smp' + Buffer.from(w).toString('base64') !== r.bitcoin_signature) return fail('Noncanonical BIP-322 encoding');
      // Witness stack: 2 items, <DER signature + sighash byte> <33-byte compressed key>.
      if (w[0] !== 2 || w[1] < 9 || w[1] > 73 || w[2 + w[1]] !== 33 || w.length !== 36 + w[1]) return fail('Witness is not a P2WPKH stack');
      const pubkey = w.subarray(3 + w[1]);
      const payment = bitcoin.payments.p2wpkh({ pubkey, network: bitcoinParams(network) });
      if (!payment.output || payment.address !== c.address || !Buffer.from(out.script).equals(Buffer.from(payment.output)))
        return fail('Witness key does not control the claimed output');
      // (c) BIP-322 signature over the binding text
      const { signature, hashType } = bitcoin.script.signature.decode(w.subarray(2, 2 + w[1]));
      if (hashType !== bitcoin.Transaction.SIGHASH_ALL) return fail('BIP-322 signature must use SIGHASH_ALL');
      if (!verifyCompact(bip322Sighash(bindingText(c), payment.output, pubkey), pubkey, signature)) return fail('BIP-322 signature does not verify');
    } else {
      // (b') v4 and v5 only: a Bitcoin signed-message signature (BIP-137 or Electrum form, 65 bytes, base64).
      if (!LINE_FORMATS.includes(c.format)) return fail('This claim format needs a BIP-322 signature');
      if (!/^[A-Za-z0-9+/]{86}[A-Za-z0-9+/=]{2}$/.test(r.bitcoin_signature)) return fail('Bad message signature encoding');
      const sig = Uint8Array.from(Buffer.from(r.bitcoin_signature, 'base64'));
      if (sig.length !== 65 || Buffer.from(sig).toString('base64') !== r.bitcoin_signature) return fail('Noncanonical message signature');
      // (c') the key recovered from the signature over this claim's binding text controls this single-key output
      const recovered = recoverMessageKey(sig, messageDigest(bindingText(c)));
      if (!recovered) return fail('Message signature does not verify');
      const payment = messageOutputPayment(out.script, recovered.pubkey, recovered.header, network);
      if (payment === 'type') return fail('Only single-key outputs (P2WPKH, P2PKH, P2SH-wrapped P2WPKH) can be committed');
      if (payment === 'header') return fail('Message signature header does not fit the output type');
      if (!payment.output || payment.address !== c.address || !bytesEqual(out.script, payment.output))
        return fail('Message signature key does not control the claimed output');
    }
    // (d) shadow-key signature by the named shadow key (its algorithm is fixed by the key)
    if (!shadowVerify({ claim: c, bitcoin_signature: r.bitcoin_signature }, r.qproof_signature, c.qproof_key, receiptContext(c)))
      return fail('Shadow-key signature does not verify');
    return { ok: true, digest: receiptDigest(r), outpoint: c.txid + ':' + c.vout, key_id: keyId(c.qproof_key), value_sats: c.value_sats };
  } catch {
    return fail('Receipt could not be parsed');
  }
}
