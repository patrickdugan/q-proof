/**
 * Q-Proof companion app: the logic behind its screens, with no user interface and no
 * Bitcoin keys. The phone app holds one thing, the shadow key, and talks to the user's own Bitcoin wallet
 * (Coldcard, Sparrow, BlueWallet, any wallet with "Sign Message") by QR code or copy and paste.
 *
 * Screens and the functions they call:
 *   A. Shadow key     newShadowSeed, seedToWords, wordsToSeed, shadowIdentity
 *   B. Commit a coin  coinFromFunding, startCommitment, finishCommitment
 *   C. Coin moves     signSpend
 *   D. Check          checkReceipt, checkBundle
 *   Transport         toQrParts, fromQrParts
 *
 * Every check is the Q-Proof core's (../core): the companion adds no cryptography of its own.
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import {
  addressTypeOf,
  bindingText,
  bitcoinParams,
  buildTransfer,
  bundleSource,
  confirmations,
  custodyContext,
  defaultPolicy,
  keyId,
  deriveSalt,
  policyProblem,
  proofDigest,
  receiptContext,
  shadowIdentity,
  shadowSign,
  verifyAnchor,
  verifyCustody,
  verifyReceiptSignatures,
  type ChainSource,
  type CustodyBundle,
  type CustodyLink,
  type CustodyReport,
  type HeaderSource,
  type TxInclusion,
  type Network,
  type OutputClaim,
  type Policy,
  type Proof,
  type Receipt,
} from '../../core/src/index';

export { shadowIdentity, type CustodyBundle, type Network, type Proof, type Receipt };

// ------------------------------------------------------------------ A. shadow key

/** A new 32-byte shadow-key seed from the phone's secure random source. */
export function newShadowSeed(random: (n: number) => Uint8Array = n => globalThis.crypto.getRandomValues(new Uint8Array(n))): Uint8Array {
  const s = random(32);
  if (!(s instanceof Uint8Array) || s.length !== 32 || s.every(b => b === s[0])) throw new Error('The random source failed');
  return s;
}

/**
 * The seed as 24 English BIP-39 words: the backup the user writes down, kept apart from the Bitcoin seed. The
 * same encoding as the wallet app's Q-Proof recovery words (app wallet-key.ts), so either app restores it.
 */
export const seedToWords = (seed: Uint8Array): string[] => {
  if (seed.length !== 32) throw new Error('A 32-byte shadow-key seed is required');
  return entropyToMnemonic(seed, wordlist).split(' ');
};

export function wordsToSeed(words: string | string[]): Uint8Array {
  const phrase = (Array.isArray(words) ? words.join(' ') : words).trim().toLowerCase().split(/\s+/).join(' ');
  if (phrase.split(' ').length !== 24 || !validateMnemonic(phrase, wordlist)) throw new Error('These are not 24 valid recovery words');
  return mnemonicToEntropy(phrase, wordlist);
}

/** Three word positions to ask back (1-based), so the user shows the words were written down. */
export function wordsToCheck(random: (n: number) => Uint8Array = n => globalThis.crypto.getRandomValues(new Uint8Array(n))): number[] {
  const picked = new Set<number>();
  while (picked.size < 3) picked.add((random(1)[0] % 24) + 1);
  return [...picked].sort((a, b) => a - b);
}

// ------------------------------------------------------------------ B. commit a coin

export interface Coin {
  network: Network;
  txid: string;
  vout: number;
  address: string;
  value_sats: number;
  /** The funding transaction's bytes: the core checks the claim against them. */
  funding_hex: string;
}

/**
 * A coin from its funding transaction (public chain data, fetched by txid or scanned from the wallet). Single-key
 * outputs can be committed today: native SegWit (bc1q… / tb1q…), legacy (1… / m… or n…) and SegWit wrapped in
 * P2SH (3… / 2…). A P2SH output is accepted here because its address cannot show whether it wraps one key; the
 * core refuses the receipt if it does not (receipt.ts, messageOutputPayment).
 */
export function coinFromFunding(fundingHex: string, vout: number, network: Network): Coin {
  const tx = bitcoin.Transaction.fromHex(fundingHex);
  const out = tx.outs[vout];
  if (!out) throw new Error('That output is not in the transaction');
  const params = bitcoinParams(network);
  const singleKey = addressTypeOf(out.script) !== undefined; // the core's address-type modules
  let address: string | undefined;
  try { address = bitcoin.address.fromOutputScript(Buffer.from(out.script), params); } catch { /* no address */ }
  if (!singleKey || !address)
    throw new Error('Only single-key outputs (addresses starting ' + (network === 'mainnet' ? '1, 3 or bc1q' : 'm, n, 2 or tb1q') + ') can be committed today');
  if (out.value <= 0n) throw new Error('The output holds no bitcoin');
  return { network, txid: tx.getId(), vout, address, value_sats: Number(out.value), funding_hex: fundingHex };
}

/** Shown before signing (screen B). */
export const PUBLIC_KEY_NOTE = 'Signing reveals this coin\'s public key early, as any spend later would.';

export interface PreparedCommitment {
  coin: Coin;
  claim: OutputClaim;
  /** The 139-character line the user's wallet signs with Sign Message. */
  line: string;
}

/** Step 1: the claim and the line for the wallet to sign. */
export function startCommitment(coin: Coin, seed: Uint8Array, issuedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')): PreparedCommitment {
  const claim: OutputClaim = {
    format: 'qproof-output-v5',
    network: coin.network,
    txid: coin.txid,
    vout: coin.vout,
    address: coin.address,
    value_sats: coin.value_sats,
    qproof_key: shadowIdentity(seed).public_key,
    issued_at: issuedAt,
    salt: deriveSalt(seed, 'receipt', coin.txid + ':' + coin.vout),
  };
  return { coin, claim, line: bindingText(claim) };
}

/**
 * Step 2: the wallet's signature comes back (QR code or paste); the shadow key signs, and the core checks the
 * whole receipt against the funding transaction before it is kept.
 */
export function finishCommitment(p: PreparedCommitment, signature: string, seed: Uint8Array): Receipt {
  const bitcoin_signature = signature.trim();
  if (shadowIdentity(seed).public_key !== p.claim.qproof_key) throw new Error('The shadow key changed; start again');
  const receipt: Receipt = {
    claim: p.claim,
    bitcoin_signature,
    qproof_signature: shadowSign(seed, { claim: p.claim, bitcoin_signature }, receiptContext(p.claim)),
  };
  const check = verifyReceiptSignatures(receipt, p.coin.funding_hex, p.coin.network);
  if (!check.ok) throw new Error('That signature is not from this coin\'s address key, or the line was changed (' + check.reason + ')');
  return receipt;
}

// ------------------------------------------------------------------ C. a committed coin moves

export interface Held {
  txid: string;
  vout: number;
  value_sats: number;
  /** The Q-Proof value held at this outpoint: all of it for a receipt, the grant for a custody link. */
  qproof_sats: number;
  proof: Proof;
}

/**
 * When the user pays from a committed coin in their wallet, they bring the signed transaction here. The shadow
 * key signs the custody link. The result stays on this device: its predecessors include receipts that reveal
 * the coin's Bitcoin public key, so releaseBundle hands it to the payee only once the payment is confirmed
 *.
 * `recipientKey` returns the payee's shadow-key fingerprint for an output (from their payment request), this
 * app's own for change, or null.
 */
export function signSpend(
  spendHex: string,
  seed: Uint8Array,
  network: Network,
  held: readonly Held[],
  recipientKey: (vout: number) => string | null,
  lookup: (digest: string) => Proof | null,
  issuedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
): SignedSpend | null {
  const me = shadowIdentity(seed);
  const txid = bitcoin.Transaction.fromHex(spendHex).getId();
  // Each held proof must be for the outpoint it is held for, and granted to this key, so a
  // bookkeeping mistake can never put an unrelated coin's receipt (and its public key) into a bundle.
  for (const h of held) {
    const p = h.proof;
    const ok = p?.type === 'B'
      ? p.receipt?.claim?.txid === h.txid && p.receipt?.claim?.vout === h.vout && keyId(p.receipt.claim.qproof_key) === me.key_id
      : p?.type === 'C'
        ? p.link?.transfer?.txid === h.txid && p.link.transfer.outputs?.[h.vout]?.recipient_key_id === me.key_id
        : false;
    if (!ok) throw new Error('A held proof is not for its coin, or not for this key');
  }
  const transfer = buildTransfer(spendHex, me.public_key, network, held, recipientKey, issuedAt, deriveSalt(seed, 'link', txid));
  if (!transfer) return null;
  const link: CustodyLink = { transfer, signature: shadowSign(seed, transfer, custodyContext(transfer)) };
  const predecessors = new Map<string, Proof>();
  const walk = (l: CustodyLink, depth: number) => {
    if (depth > 64) throw new Error('Chain too long');
    for (const input of l.transfer.inputs) {
      if (predecessors.has(input.proof)) continue;
      const p = held.find(h => proofDigest(h.proof) === input.proof)?.proof ?? lookup(input.proof);
      if (!p) throw new Error('Missing proof ' + input.proof);
      predecessors.set(input.proof, p);
      if (p.type === 'C') walk(p.link, depth + 1);
    }
  };
  walk(link, 0);
  return { private: { link, predecessors: [...predecessors.values()] } };
}

/** A signed custody link with its predecessors, not yet safe to share. */
export type SignedSpend = { private: CustodyBundle };

/**
 * The bundle for the payee, released only when the payment transaction is confirmed on the headers this device
 * checks (an SPV proof of the exact transaction). Before that, the receipts it rests on would reveal a coin's
 * public key while the coin may still be unspent.
 */
export async function releaseBundle(
  signed: SignedSpend,
  spend: { hex: string; inclusion?: TxInclusion },
  headers: HeaderSource,
): Promise<CustodyBundle> {
  const txid = signed.private.link.transfer.txid;
  // On the main network only headers this device validated (proof of work from a checkpoint)
  // can release a bundle; a trusted header source is for test networks.
  if (signed.private.link.transfer.network === 'mainnet' && headers?.kind !== 'validated') throw new Error('Mainnet needs validated block headers');
  const conf = await confirmations(spend.hex, txid, spend.inclusion, headers).catch(() => 0);
  if (conf < 1) throw new Error('Share the bundle after the payment is confirmed');
  return signed.private;
}

// ------------------------------------------------------------------ D. check

export type ReceiptView =
  | { ok: false; reason: string }
  | { ok: true; key_id: string; value_sats: number; anchor: 'none' | 'confirmed' | 'pending' | 'unchecked' | 'failed'; anchor_height?: number; anchor_reason?: string };
/* anchor: 'pending' = no Bitcoin attestation deep enough yet; 'unchecked' = names a block these
   headers cannot check; 'failed' = malformed, for another receipt, or contradicted by the headers. */

/** A receipt: signatures against the funding transaction, then its timestamp against block headers. */
export async function checkReceipt(r: Receipt, fundingHex: string, network: Network, headers: HeaderSource, policy: Policy = defaultPolicy(network)): Promise<ReceiptView> {
  // A timestamp decision uses only a policy for this network and a header source it accepts
  // (on the main network, validated headers). A receipt without a timestamp needs no headers.
  if (r?.anchor) {
    const pp = policy?.network !== network ? 'Policy is for another network' : policyProblem(policy, headers);
    if (pp) return { ok: false, reason: 'Policy: ' + pp };
  }
  const sig = verifyReceiptSignatures(r, fundingHex, network);
  if (!sig.ok) return { ok: false, reason: sig.reason };
  const base = { ok: true as const, key_id: keyId(r.claim.qproof_key), value_sats: r.claim.value_sats };
  if (!r.anchor) return { ...base, anchor: 'none' };
  const a = await verifyAnchor(r, headers, policy.minAnchorDepth);
  if (a.ok) return { ...base, anchor: 'confirmed', anchor_height: a.height };
  const state = a.unchecked !== null ? 'unchecked' : a.reason === 'Timestamp does not reach a confirmed block' ? 'pending' : 'failed';
  return { ...base, anchor: state, anchor_reason: a.reason };
}

/** A custody bundle someone hands over, for one output (usually the one paying this app's key). */
/**
 * `payeeScripts`: the output scripts this payee controls (hex). When given, the grant counts only if the output
 * pays one of them (INV 23); a payee should always give them.
 */
/**
 * `expectedTxid`: the payment the user is checking, from the user's own wallet or invoice, never
 * from the bundle. A payment-facing caller should always give it, with the recipient key and payee scripts.
 */
export function checkBundle(bundle: CustodyBundle, vout: number, source: ChainSource, policy: Policy, recipientKeyId?: string, payeeScripts?: string[], expectedTxid?: string): Promise<CustodyReport> {
  // A plain object, so sources written as classes keep their methods through bundleSource's spread.
  const base: ChainSource = {
    headers: source.headers,
    // The test network's main-chain timestamp headers pass through too.
    ...(source.anchorHeaders ? { anchorHeaders: source.anchorHeaders } : {}),
    transaction: id => source.transaction(id),
    proof: d => source.proof(d),
    receiptsFor: (id, v) => source.receiptsFor(id, v),
    linksFor: id => source.linksFor(id),
  };
  return verifyCustody(bundle.link, bundleSource(bundle, base), policy, {
    txid: expectedTxid ?? bundle.link.transfer.txid,
    vout,
    ...(recipientKeyId ? { recipient_key_id: recipientKeyId } : {}),
    ...(payeeScripts ? { payee_scripts: payeeScripts } : {}),
  });
}

/** The words a check result is shown with, matching the explorer. */
export function verdictText(r: CustodyReport): string {
  switch (r.verdict) {
    case 'standing': return 'Standing: confirmed and timestamped back to its receipt' + (r.as_of_height ? ' (as of block ' + r.as_of_height + ')' : '') + '.';
    case 'partial': return 'Partly standing: some of this value traces to a timestamped receipt.';
    case 'signed': return 'Signed, not yet confirmed and timestamped back to its receipt.';
    case 'invalid': return 'Does not check: ' + (r.reason ?? 'unknown reason') + '.';
  }
}

// ------------------------------------------------------------------ transport by QR code

const QR_PREFIX = 'QP1';

/**
 * Splits text into QR-sized parts, "QP1/<k>/<n>/<sha256 prefix>/<data>", so a custody bundle can travel as a
 * series of QR codes (shown one after another). A 139-character commitment line fits in one plain QR code and
 * needs none of this.
 */
export function toQrParts(text: string, maxData = 800): string[] {
  if (!Number.isSafeInteger(maxData) || maxData < 16 || maxData > 2000) throw new Error('Bad QR part size');
  const id = Buffer.from(bitcoin.crypto.sha256(Buffer.from(text, 'utf8'))).toString('hex').slice(0, 8);
  // base64url: its alphabet has no '/', the field separator.
  // Spelled out with replace: the Buffer polyfill the phone engines bundle has no 'base64url' encoding.
  const data = Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const n = Math.max(1, Math.ceil(data.length / maxData));
  if (n > MAX_QR_PARTS) throw new Error('Too large for QR transfer');
  return Array.from({ length: n }, (_, i) => [QR_PREFIX, i + 1, n, id, data.slice(i * maxData, (i + 1) * maxData)].join('/'));
}
const MAX_QR_PARTS = 400;
/**
 * Joins QR parts in any order. Refuses parts of different proofs or counts, an index out of range, and a
 * duplicate index carrying different data; the checksum catches misreads. The joined proof is still verified
 * by the core like any other input.
 */
export function fromQrParts(parts: readonly string[]): string | null {
  const got = new Map<number, string>();
  let total = 0;
  let id = '';
  for (const p of parts) {
    const fields = p.split('/');
    if (fields.length !== 5) throw new Error('Not a Q-Proof QR code');
    const [prefix, k, n, pid, data] = fields;
    const index = Number(k), count = Number(n);
    if (prefix !== QR_PREFIX || !data || !/^[A-Za-z0-9_-]+$/.test(data) || !/^[a-f0-9]{8}$/.test(pid) ||
      !Number.isSafeInteger(count) || count < 1 || count > MAX_QR_PARTS || !Number.isSafeInteger(index) || index < 1 || index > count)
      throw new Error('Not a Q-Proof QR code');
    if (id && (pid !== id || count !== total)) throw new Error('These QR codes belong to different proofs');
    id = pid;
    total = count;
    const had = got.get(index);
    if (had !== undefined && had !== data) throw new Error('A QR code was misread; scan again');
    got.set(index, data);
  }
  if (!total || got.size < total) return null;
  const joined = [...Array(total)].map((_, i) => got.get(i + 1)!).join('');
  if (!/^[A-Za-z0-9_-]*$/.test(joined)) throw new Error('A QR code was misread; scan again');
  const text = Buffer.from(joined.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  if (Buffer.from(bitcoin.crypto.sha256(Buffer.from(text, 'utf8'))).toString('hex').slice(0, 8) !== id) throw new Error('A QR code was misread; scan again');
  return text;
}
