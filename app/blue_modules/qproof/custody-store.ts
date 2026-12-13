import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import { Transaction, address as btcAddress } from 'bitcoinjs-lib';
import { confirmations, deriveSalt, keyId, shadowSign, shadowVerify, stampDigest, verifyAnchor, verifyReceiptSignatures, type Receipt } from './core';
import {
  buildTransfer,
  bundleSource,
  collectPredecessors,
  custodyContext,
  custodyDigest,
  proofDigest,
  verifyCustody,
  type CustodyBundle,
  type CustodyGrant,
  type CustodyLink,
  type CustodyReport,
  type OwnedInput,
  type Proof,
} from './custody';
import { anchorHeaderSource, appChainSource, appPolicy, appPolicyNow, rememberTransactionHex, transactionHex } from './core-chain';
import { issuedNow, receiptStamp, type MainnetReceipt } from './mainnet-receipt';
import { btcNetwork, storageKey } from './network';
import { readMainnetProofs, storedReceiptsFor } from './mainnet-proof';
import { onVerifiedAnchor, syncFingerprint, syncRegistry } from './registry';
import { readWalletKey, withWalletKey } from './wallet-key';
import { getSealed, setSealed } from './sealed-store';

/**
 * Device side of Type C proofs: remembers the shadow key a payment request named, signs a custody link after
 * sending, fetches and verifies links for incoming transactions, and answers "how much of this output is
 * Q-Proof, and back to which root".
 */

// Each network keeps its own proofs (network.ts, storageKey); main-network keys are unchanged.
const PROOF = (d: string) => storageKey('qproof-proof-v1:' + d);
const TX = (txid: string) => storageKey('qproof-custody-tx-v1:' + txid);
const RECEIPTS = (txid: string, vout: number) => storageKey('qproof-receipts-for-v1:' + txid + ':' + vout);
/** Every distinct timestamped copy of a receipt held for an output, sealed (receipts hold public keys). */
const EVIDENCE = (txid: string, vout: number) => storageKey('qproof-receipt-evidence-v1:' + txid + ':' + vout);
const anchorTag = (r: Receipt) => {
  const a = r?.anchor as { type?: unknown; digest?: unknown; proof?: unknown } | undefined;
  return a ? JSON.stringify([a.type ?? null, a.digest ?? null, a.proof ?? null]) : '';
};
const RECIPIENTS_KEY = () => storageKey('qproof-recipient-keys-v1');
const KEY_ID = /^key_[a-f0-9]{96}$/;
const TXID = /^[a-f0-9]{64}$/;

// ------------------------------------------------------------------ payment requests

/** BIP21 parameter that carries the recipient's shadow key fingerprint. */
export const QPROOF_URI_PARAM = 'qproof';
const recipients = new Map<string, string>();
let recipientsLoaded = false;

async function loadRecipients() {
  if (recipientsLoaded) return;
  recipientsLoaded = true;
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(RECIPIENTS_KEY())) ?? '{}') as Record<string, string>;
    for (const [a, k] of Object.entries(saved)) if (KEY_ID.test(k) && !recipients.has(a)) recipients.set(a, k);
  } catch {
    /* start empty */
  }
}

/** Called when a payment request with a `qproof=` parameter is read (scanned, pasted or opened as a link). */
export function rememberRecipientKey(address: string, key: unknown) {
  if (typeof key !== 'string' || !KEY_ID.test(key) || !address) return;
  const normalized = address.toLowerCase();
  recipients.set(normalized, key);
  void (async () => {
    await loadRecipients();
    await AsyncStorage.setItem(RECIPIENTS_KEY(), JSON.stringify(Object.fromEntries([...recipients.entries()].slice(-200))));
  })().catch(() => undefined);
}

/** Appends the wallet's shadow key fingerprint to a BIP21 URI, so a Q-Proof sender can pass the chain on. */
export function withShadowKey(uri: string, key: string | null | undefined): string {
  if (!uri || !key || !KEY_ID.test(key) || uri.includes(QPROOF_URI_PARAM + '=')) return uri;
  return uri + (uri.includes('?') ? '&' : '?') + QPROOF_URI_PARAM + '=' + key;
}

// ------------------------------------------------------------------ storage

const proofs = new Map<string, Proof>();
async function saveProof(p: Proof) {
  const d = proofDigest(p);
  // A stored copy that carries a timestamp is never replaced by another copy of the same record;
  // every distinct timestamped copy of a receipt is kept as evidence for its output (receiptsFor).
  const had = await loadProof(d);
  const keepOld = had?.type === 'B' && p.type === 'B' && !!had.receipt.anchor && anchorTag(had.receipt) !== anchorTag(p.receipt);
  if (!keepOld) {
    proofs.set(d, p);
    await setSealed(PROOF(d), JSON.stringify(p));
  }
  if (p.type === 'B') {
    await saveEvidence(p.receipt);
    const key = RECEIPTS(p.receipt.claim.txid, p.receipt.claim.vout);
    const list: string[] = JSON.parse((await AsyncStorage.getItem(key)) ?? '[]');
    // Never truncated; an attacker flooding an output could otherwise push the honest receipt out.
    // The core refuses more candidates than it checks with conflicts-unknown, never with a smaller set.
    if (!list.includes(d)) await AsyncStorage.setItem(key, JSON.stringify([...list, d]));
  }
  return d;
}
/** An output's stored evidence; 'unreadable' when a record exists but can't be opened or parsed. */
async function readEvidence(txid: string, vout: number): Promise<Receipt[] | 'unreadable'> {
  const key = EVIDENCE(txid, vout);
  if ((await AsyncStorage.getItem(key)) === null) return [];
  try {
    const raw = await getSealed(key);
    if (raw === null) return 'unreadable';
    const list = JSON.parse(raw);
    return Array.isArray(list) ? (list as Receipt[]) : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** Adds a receipt copy to its output's evidence, unless a copy with the same record and timestamp is there. */
async function saveEvidence(r: Receipt) {
  if (r.anchor === undefined) return; // an untimestamped copy adds nothing the record itself does not give
  const key = EVIDENCE(r.claim.txid, r.claim.vout);
  // Evidence that can't be read is never overwritten with a shorter list.
  const list = await readEvidence(r.claim.txid, r.claim.vout);
  if (list === 'unreadable') return;
  let d: string;
  try { d = proofDigest({ type: 'B', receipt: r }); } catch { return; }
  const tag = anchorTag(r);
  if (list.some(x => { try { return proofDigest({ type: 'B', receipt: x }) === d && anchorTag(x) === tag; } catch { return false; } })) return;
  await setSealed(key, JSON.stringify([...list, r]));
}
async function loadProof(d: string): Promise<Proof | null> {
  if (proofs.has(d)) return proofs.get(d)!;
  try {
    const raw = await getSealed(PROOF(d));
    if (!raw) return null;
    const p = JSON.parse(raw) as Proof;
    if (proofDigest(p) !== d) return null;
    proofs.set(d, p);
    return p;
  } catch {
    return null;
  }
}
async function linksFor(txid: string): Promise<string[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(TX(txid))) ?? '[]');
  } catch {
    return [];
  }
}
async function indexLink(link: CustodyLink) {
  const d = custodyDigest(link);
  const list = await linksFor(link.transfer.txid);
  if (!list.includes(d)) await AsyncStorage.setItem(TX(link.transfer.txid), JSON.stringify([...list, d])); // never truncated
}

/** What this device holds, for the core's ChainSource (core-chain.ts). */
const local = {
  proof: loadProof,
  async receiptsFor(txid: string, vout: number): Promise<Receipt[]> {
    // Every receipt this device holds for the output: imported ones and the wallets' own.
    const out: Receipt[] = [...(await storedReceiptsFor(txid, vout).catch(() => []))];
    // Evidence that exists but can't be opened is not "no evidence": the check fails closed.
    const ev = await readEvidence(txid, vout);
    if (ev === 'unreadable') throw new Error('Stored evidence for this output cannot be opened');
    out.push(...ev);
    try {
      for (const d of JSON.parse((await AsyncStorage.getItem(RECEIPTS(txid, vout))) ?? '[]') as string[]) {
        const p = await loadProof(d);
        if (p?.type === 'B') out.push(p.receipt);
      }
    } catch {
      /* none */
    }
    return out;
  },
  async linksFor(txid: string): Promise<CustodyLink[]> {
    const out: CustodyLink[] = [];
    for (const d of await linksFor(txid)) {
      const p = await loadProof(d);
      if (p?.type === 'C') out.push(p.link);
    }
    return out;
  },
};
const chain = () => appChainSource(local);

/** The core's verdict for one output of a link. */
const check = async (link: CustodyLink, vout: number, recipient?: string, source = chain(), payeeScripts?: string[]): Promise<CustodyReport> =>
  verifyCustody(link, source, await appPolicyNow(), {
    txid: link.transfer.txid,
    vout,
    ...(recipient ? { recipient_key_id: recipient } : {}),
    ...(payeeScripts ? { payee_scripts: payeeScripts } : {}),
  });

/** How a wallet's addresses are recognized; the app registers it (tests inject one). */
type Owns = (address: string) => boolean;
let ownsResolver: (walletId: string) => Owns | null = walletId => {
  try {
    // Loaded lazily: the wallet registry is not a dependency of the proof store.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { BlueApp } = require('../../class/blue-app');
    const w = BlueApp.getInstance()
      .getWallets()
      .find((x: { getID(): string }) => x.getID() === walletId);
    return w && typeof w.weOwnAddress === 'function' ? (a: string) => !!w.weOwnAddress(a) : null;
  } catch {
    return null;
  }
};
export function setOwnershipResolverForTests(r: (walletId: string) => Owns | null) {
  ownsResolver = r;
}

/**
 * INV 23: the output script of txid:vout if this wallet controls it, else null. A grant
 * counts as received only for such an output; the script is also handed to the core, which checks it again.
 */
async function ownedScript(walletId: string, txid: string, vout: number): Promise<string | null> {
  const owns = ownsResolver(walletId);
  const hex = owns ? await transactionHex(txid).catch(() => null) : null;
  if (!owns || !hex) return null;
  try {
    const out = Transaction.fromHex(hex).outs[vout];
    if (!out) return null;
    return owns(btcAddress.fromOutputScript(out.script, btcNetwork())) ? Buffer.from(out.script).toString('hex') : null;
  } catch {
    return null;
  }
}

// The public half of a wallet's shadow key, kept in memory so list rows do not re-derive it from the Keychain.
const publicKeys = new Map<string, { key_id: string; public_key: string }>();
async function publicKeyOf(walletId: string) {
  if (publicKeys.has(walletId)) return publicKeys.get(walletId)!;
  const k = await readWalletKey(walletId);
  if (k) publicKeys.set(walletId, { key_id: k.key_id, public_key: k.public_key });
  return k;
}

// ------------------------------------------------------------------ registry

/**
 * Publishes only the link's fingerprint, so the registry dates it without seeing it. The bundle itself goes from
 * payer to payee directly (Share on the transaction screen); any surviving copy of it is enough to check it.
 */
export async function publishCustody(bundle: CustodyBundle): Promise<boolean> {
  const state = await syncFingerprint(stampDigest(custodyDigest(bundle.link)), true);
  return state.status === 'pending' || state.status === 'recorded';
}

/** Stores a bundle after verifying it completely. Returns the link's digest. */
export async function importCustodyBundle(json: string, expectedTxid: string): Promise<string> {
  let bundle: CustodyBundle;
  try {
    if (json.length > 1_000_000) throw new Error('too large');
    bundle = JSON.parse(json);
    if (!bundle?.link?.transfer || !Array.isArray(bundle.predecessors)) throw new Error('shape');
  } catch {
    throw new Error('This is not a Q-Proof custody proof');
  }
  // The transaction comes from the screen the user is on, never from the proof itself.
  if (!/^[a-f0-9]{64}$/.test(expectedTxid) || bundle.link.transfer.txid !== expectedTxid) throw new Error('This custody proof is for another transaction');
  const outputs = Array.isArray(bundle.link.transfer.outputs) ? bundle.link.transfer.outputs : [];
  const vout = Math.max(
    0,
    outputs.findIndex(o => o?.qproof_sats > 0),
  );
  const report = await check(bundle.link, vout, undefined, bundleSource(bundle, chain()));
  if (report.verdict === 'invalid') {
    // A rejected link that is nevertheless validly signed is evidence of a conflict (two links
    // claiming the same inputs). It is kept and indexed, never as this wallet's own, so a later check of the link it
    // conflicts with sees the equivocation.
    try {
      const t = bundle.link.transfer;
      // Only a second link from a sender this device already holds a link from, for the same transaction: that is
      // equivocation. A stranger's link is not stored, so an imported file can't put this wallet's coins in doubt.
      let sameSender = false;
      for (const d of await linksFor(t.txid)) {
        const p = await loadProof(d);
        if (p?.type === 'C' && p.link.transfer.sender_key === t.sender_key) sameSender = true;
      }
      if (sameSender && shadowVerify(t, bundle.link.signature, t.sender_key, custodyContext(t))) {
        await saveProof({ type: 'C', link: bundle.link });
        await indexLink(bundle.link);
      }
    } catch { /* not a well-formed link: nothing to keep */ }
    throw new Error('The custody proof did not verify: ' + (report.reason ?? 'unknown reason'));
  }
  // Only the proofs the link actually rests on (its dependency closure) become local records;
  // anything else in the bundle was evidence for this check only and is not stored.
  const byDigest = new Map<string, Proof>();
  for (const p of bundle.predecessors.slice(0, 4096)) {
    try { const d = proofDigest(p); if (!byDigest.has(d)) byDigest.set(d, p); } catch { /* not a well-formed proof */ }
  }
  const keep: Proof[] = [];
  const visit = (l: CustodyLink, depth: number) => {
    if (depth > 64 || !Array.isArray(l?.transfer?.inputs)) return;
    for (const i of l.transfer.inputs) {
      const p = byDigest.get(i?.proof);
      if (!p) continue;
      byDigest.delete(i.proof);
      keep.push(p);
      if (p.type === 'C') visit(p.link, depth + 1);
    }
  };
  visit(bundle.link, 0);
  // A signature-valid rival receipt for an output this link rests on was evidence for the verdict;
  // it is kept as evidence for that output (never as a dependency or as this wallet's own), so a later check sees it.
  const rootOutputs = new Set(keep.flatMap(p => (p.type === 'B' ? [p.receipt.claim.txid + ':' + p.receipt.claim.vout] : [])));
  // Every copy is looked at, not the first per record, so a rival's timestamped copy is kept even
  // when an untimestamped copy of the same rival comes first in the bundle.
  const verified = new Map<string, boolean>();
  for (const p of bundle.predecessors.slice(0, 4096)) {
    try {
      if (p?.type !== 'B' || !rootOutputs.has(p.receipt?.claim?.txid + ':' + p.receipt?.claim?.vout)) continue;
      const d = proofDigest(p);
      if (keep.some(k => proofDigest(k) === d)) continue; // the link's own receipts: kept with their copies below
      if (!verified.has(d)) {
        const funding = await chain().transaction(p.receipt.claim.txid).catch(() => null);
        verified.set(d, !!funding && verifyReceiptSignatures(p.receipt, funding.hex, p.receipt.claim.network).ok);
      }
      if (verified.get(d)) await saveEvidence(p.receipt);
    } catch { /* malformed */ }
  }
  // Every copy of each kept receipt (they may carry different timestamps) is kept as evidence too.
  for (const p of bundle.predecessors.slice(0, 4096)) {
    try { if (p?.type === 'B' && rootOutputs.has(p.receipt.claim.txid + ':' + p.receipt.claim.vout) && keep.some(k => proofDigest(k) === proofDigest(p))) await saveEvidence(p.receipt); } catch { /* malformed */ }
  }
  for (const p of keep) {
    await saveProof(p);
    if (p.type === 'C') await indexLink(p.link);
  }
  const d = await saveProof({ type: 'C', link: bundle.link });
  await indexLink(bundle.link);
  return d;
}

/** A bounded parse and an exact check of the top-level link's format, every supported version. */
export const looksLikeCustodyBundle = (text: string): boolean => {
  if (typeof text !== 'string' || text.length > 1_000_000) return false;
  try {
    const b = JSON.parse(text);
    return /^qproof-custody-v[123]$/.test(b?.link?.transfer?.format) && Array.isArray(b?.predecessors);
  } catch {
    return false;
  }
};

// The registry holds fingerprints only, so there is nothing to fetch from it: a recipient gets the bundle from
// the payer (pasted or opened on the transaction screen) and verifies it here.
async function fetchFromRegistry(_txid: string) {}

// ------------------------------------------------------------------ verified state, for the UI

export type CustodyState =
  | {
      kind: 'received';
      grant: CustodyGrant;
      /** The core's verdict: 'standing' (confirmed and timestamped back to its roots), 'partial' or 'signed'. */
      verdict: CustodyReport['verdict'];
      standing_sats: number;
      depth: number;
      roots: CustodyReport['roots'];
      digest: string;
    }
  | { kind: 'sent'; outputs: CustodyGrant[]; digest: string; bundle: CustodyBundle | null; passedOn: boolean; kept?: boolean }
  | { kind: 'none' };

const states = new Map<string, CustodyState>();
const listeners = new Set<() => void>();
export const subscribeToCustody = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const cachedCustody = (walletId: string, txid: string) => states.get(walletId + ':' + txid) ?? null;
function setState(walletId: string, txid: string, s: CustodyState) {
  states.set(walletId + ':' + txid, s);
  for (const l of listeners) l();
}

/**
 * Works out this wallet's Type C state for a transaction from stored links (imported from the payer). Every link
 * is verified to its roots before it counts.
 */
export async function refreshCustody(walletId: string, txid: string, fetchRemote = true): Promise<CustodyState> {
  if (!TXID.test(txid)) return { kind: 'none' };
  if (fetchRemote) await fetchFromRegistry(txid).catch(() => undefined);
  const digests = await linksFor(txid);
  const me = digests.length ? await publicKeyOf(walletId) : null;
  if (!me) {
    setState(walletId, txid, { kind: 'none' });
    return { kind: 'none' };
  }
  for (const d of digests) {
    const p = await loadProof(d);
    if (!p || p.type !== 'C') continue;
    const outputs = p.link.transfer.outputs;
    if (keyId(p.link.transfer.sender_key) === me.key_id) {
      if ((await check(p.link, 0)).verdict === 'invalid') continue;
      // The bundle's receipts reveal the spent coins' public keys, so it is offered for sharing only
      // once this device has proven the payment confirmed (SPV against its own headers).
      // The await stays outside the object literal: Hermes compiles `cond ? { a, b: await c } : null` in an async function
      // to an empty object, so the shared custody proof was "{}" (qproof-hermes-await.test.ts).
      let bundle: CustodyBundle | null = null;
      if (await spendConfirmed(txid)) {
        const predecessors = await collectPredecessors(p.link, loadProof);
        bundle = { link: p.link, predecessors };
      }
      const passedOn = outputs.some(o => o.qproof_sats > 0 && !!o.recipient_key_id && o.recipient_key_id !== me.key_id);
      // A payment to this wallet's own addresses keeps the Q-Proof under its own key: nothing ends.
      const kept = outputs.length > 0 && outputs.every(o => o.recipient_key_id === me.key_id);
      const s: CustodyState = { kind: 'sent', outputs, digest: d, bundle, passedOn, kept };
      setState(walletId, txid, s);
      return s;
    }
    const grant = outputs.find(o => o.recipient_key_id === me.key_id && o.qproof_sats > 0);
    const script = grant ? await ownedScript(walletId, txid, grant.vout) : null;
    if (grant && script) {
      const report = await check(p.link, grant.vout, me.key_id, chain(), [script]);
      if (report.verdict === 'invalid') continue;
      const s: CustodyState = {
        kind: 'received',
        grant,
        verdict: report.verdict,
        standing_sats: report.output?.standing_sats ?? 0,
        depth: report.depth,
        roots: report.roots,
        digest: d,
      };
      setState(walletId, txid, s);
      return s;
    }
  }
  setState(walletId, txid, { kind: 'none' });
  return { kind: 'none' };
}

/** Whether a payment is in a block on this device's headers (also used by backup.ts). */
export async function spendConfirmed(txid: string): Promise<boolean> {
  try {
    const src = chain();
    const t = await src.transaction(txid);
    return !!t && (await confirmations(t.hex, txid, t.inclusion, src.headers)) >= 1;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ sending

type SendingWallet = { getID(): string; weOwnAddress(address: string): boolean };

/** Proofs this wallet holds for the outpoints a transaction spends. */
async function ownedInputs(walletId: string, myKeyId: string, tx: Transaction): Promise<OwnedInput[]> {
  const owned: OwnedInput[] = [];
  for (const input of tx.ins) {
    const prevTxid = Buffer.from(input.hash).reverse().toString('hex');
    const vout = input.index;
    // An inherited grant (Type C) is checked first. Its standing is older than any receipt this
    // wallet made itself later for the same output, so a fresh Type B must not displace it.
    const before = owned.length;
    // Type C: an earlier link that granted this output to this wallet's shadow key.
    for (const d of await linksFor(prevTxid)) {
      const p = await loadProof(d);
      if (!p || p.type !== 'C') continue;
      const grant = p.link.transfer.outputs[vout];
      if (
        grant &&
        grant.recipient_key_id === myKeyId &&
        grant.qproof_sats > 0 &&
        (await check(p.link, vout, myKeyId)).verdict !== 'invalid'
      ) {
        owned.push({ txid: prevTxid, vout, value_sats: grant.value_sats, qproof_sats: grant.qproof_sats, proof: p });
        break;
      }
    }
    if (owned.length > before) continue;
    // Type B: a receipt for this output, bound to this wallet's shadow key.
    // A rival receipt for the same output may be stored too: pick this wallet's own.
    const receipt: MainnetReceipt | null =
      (await readMainnetProofs(walletId, prevTxid).catch(() => [] as MainnetReceipt[])).find(
        r => r.claim.vout === vout && keyId(r.claim.qproof_key) === myKeyId,
      ) ?? null;
    if (receipt) {
      const { claim, bitcoin_signature, qproof_signature } = receipt;
      owned.push({
        txid: prevTxid,
        vout,
        value_sats: claim.value_sats,
        qproof_sats: claim.value_sats,
        proof: {
          type: 'B',
          receipt: { claim, bitcoin_signature, qproof_signature, ...(receipt.anchor ? { anchor: receipt.anchor } : {}) },
        },
      });
    }
  }
  return owned;
}

/** One receipt behind a custody chain: settled if any copy's timestamp, or the registry's current one, checks. */
async function rootSettled(txid: string, vout: number, digest: string): Promise<boolean> {
  const receipts = await local.receiptsFor(txid, vout);
  for (const r of receipts) {
    if (proofDigest({ type: 'B', receipt: r }) !== digest) continue;
    if (r.anchor && (await verifyAnchor(r, anchorHeaderSource(), appPolicy().minAnchorDepth)).ok) return true;
    const state = await syncRegistry(r as MainnetReceipt).catch(() => null);
    if (state?.status === 'recorded' && state.anchor && (await verifyAnchor({ ...r, anchor: state.anchor }, anchorHeaderSource(), appPolicy().minAnchorDepth)).ok)
      return true;
  }
  return false;
}

/** True once the timestamp behind a held proof is in a block this device has checked: for a receipt its own, for a
 * custody link every receipt the chain goes back to. The companion calls such a coin Protected. */
async function timestampSettled(o: OwnedInput, myKeyId: string): Promise<boolean> {
  if (o.proof.type === 'C') {
    const { roots } = await check(o.proof.link, o.vout, myKeyId);
    // vout -1 stands for a transfer that is not deep enough yet (core/custody.ts), not for a receipt's timestamp.
    const receipts = roots.filter(r => r.vout >= 0);
    if (receipts.length === 0) return false;
    // A received coin: the sender's copy of a receipt may carry a timestamp that was still pending when the bundle
    // was handed over, and on a test network the timestamp names a main-chain block. So each root not yet anchored
    // is looked up again, by its fingerprint, and checked against the timestamp headers (anchorHeaderSource); the
    // receiver needs nothing more from the sender.
    for (const root of receipts) {
      if (root.anchor_height !== null) continue;
      if (!(await rootSettled(root.txid, root.vout, root.digest))) return false;
    }
    return true;
  }
  // Copies of the receipt may carry different timestamps; one that checks is enough.
  const copies = [o.proof.receipt, ...(await local.receiptsFor(o.txid, o.vout))];
  for (const r of copies) {
    if (proofDigest({ type: 'B', receipt: r }) !== proofDigest(o.proof)) continue;
    if ((await verifyAnchor(r, anchorHeaderSource(), appPolicy().minAnchorDepth)).ok) return true;
  }
  // The timestamp may have settled since this device last looked: the same refresh as opening the transaction, which
  // asks nobody while publishing is off. Only a timestamp checked against this device's headers is passed on here.
  const stamp = receiptStamp(o.proof.receipt as MainnetReceipt);
  let settled = false;
  const stop = onVerifiedAnchor(digest => {
    if (digest === stamp) settled = true;
  });
  try {
    const state = await syncRegistry(o.proof.receipt as MainnetReceipt);
    if (!settled && state.status === 'recorded' && state.anchor)
      settled = (await verifyAnchor({ ...o.proof.receipt, anchor: state.anchor }, anchorHeaderSource(), appPolicy().minAnchorDepth)).ok;
  } finally {
    stop();
  }
  return settled;
}

/**
 * How many Q-Proof coins a transaction spends before their timestamp is settled (timestampSettled), so the send
 * screens can warn first. Coins without a Q-Proof never count. A Q-Proof coin whose timestamp cannot be checked,
 * or not within timeoutMs, counts as not settled.
 */
export async function unsettledInputs(walletId: string, hex: string, timeoutMs = 15_000): Promise<number> {
  const me = await readWalletKey(walletId);
  if (!me) return 0;
  const owned = await ownedInputs(walletId, me.key_id, Transaction.fromHex(hex));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>(resolve => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    const settled = await Promise.all(owned.map(o => Promise.race([timestampSettled(o, me.key_id).catch(() => false), late])));
    return settled.filter(s => !s).length;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * After a transaction is broadcast: if it spends Q-Proof outputs, sign the custody link that passes their Q-Proof
 * value on (to the recipient's shadow key from the payment request, and to this wallet's own key for change),
 * keep it, and publish its fingerprint; the payer shares the bundle itself with the recipient. Returns the bundle, or null if nothing to pass on.
 */
/**
 * Makes sure a transaction this wallet sent carries its custody link. Confirm issues it right after broadcast;
 * this covers a send where that did not finish (app closed, Keychain busy, offline). It does nothing when this
 * wallet already issued a link for the transaction, or when none of the spent outputs carried Q-Proof.
 */
const ensuring = new Set<string>();
const APPROVAL = (walletId: string, txid: string) => storageKey('qproof-approval-v1:' + walletId + ':' + txid);
type Approval = { wallet: string; txid: string; recipients: (string | null)[] };

/**
 * The approval of a send, made when the user confirms it in this app (Confirm) and kept unchanged after
 *. It names the wallet, the exact transaction and, for each output,
 * the shadow key that output's Q-Proof value goes to, as the user reviewed them. A custody link is signed only
 * for an approved transaction and only to those keys, never to whatever the address book says later.
 */
export async function approveSend(wallet: SendingWallet, hex: string): Promise<void> {
  const walletId = wallet.getID();
  const me = await readWalletKey(walletId);
  if (!me) return;
  await loadRecipients();
  const tx = Transaction.fromHex(hex);
  const txid = tx.getId();
  const key = APPROVAL(walletId, txid);
  if (await AsyncStorage.getItem(key)) return; // made once, never rewritten
  const recipientsByVout = tx.outs.map(o => {
    try {
      const a = btcAddress.fromOutputScript(o.script, btcNetwork());
      return wallet.weOwnAddress(a) ? me.key_id : recipients.get(a.toLowerCase()) ?? null;
    } catch {
      return null;
    }
  });
  rememberTransactionHex(txid, hex);
  await AsyncStorage.setItem(key, JSON.stringify({ wallet: walletId, txid, recipients: recipientsByVout } satisfies Approval));
}
async function approvalFor(walletId: string, txid: string): Promise<Approval | null> {
  try {
    const a = JSON.parse((await AsyncStorage.getItem(APPROVAL(walletId, txid))) ?? 'null') as Approval | null;
    return a && a.wallet === walletId && a.txid === txid && Array.isArray(a.recipients) ? a : null;
  } catch {
    return null;
  }
}
/** @deprecated kept for callers of the round 3 API: Confirm now calls approveSend. */
export async function sentHere(walletId: string, txid: string): Promise<boolean> {
  return /^[a-f0-9]{64}$/.test(txid) && (await approvalFor(walletId, txid)) !== null;
}
export async function ensureCustody(wallet: SendingWallet, txid: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(txid) || ensuring.has(txid)) return;
  if (!(await approvalFor(wallet.getID(), txid))) return; // never for a spend not approved in this app
  ensuring.add(txid);
  try {
    const me = await readWalletKey(wallet.getID());
    if (!me) return;
    for (const d of await linksFor(txid)) {
      const p = await loadProof(d);
      // A stored link counts as this wallet's own only if this wallet's key signed it.
      if (p?.type === 'C' && p.link.transfer.sender_key === me.public_key) {
        let mine = false;
        try { mine = shadowVerify(p.link.transfer, p.link.signature, me.public_key, custodyContext(p.link.transfer)); } catch { /* malformed */ }
        if (mine) return;
      }
    }
    const hex = await transactionHex(txid);
    if (hex) await issueCustody(wallet, hex);
  } catch (e) {
    console.warn('Q-Proof custody: could not issue for ' + txid + ': ' + (e as Error)?.message);
  } finally {
    ensuring.delete(txid);
  }
}

export async function issueCustody(wallet: SendingWallet, hex: string): Promise<CustodyBundle | null> {
  const walletId = wallet.getID();
  const me = await readWalletKey(walletId);
  if (!me) return null;
  const tx = Transaction.fromHex(hex);
  const txid = tx.getId();
  // Sign only an approved transaction, to the keys approved for it, and only once.
  const approval = await approvalFor(walletId, txid);
  if (!approval || approval.recipients.length !== tx.outs.length) return null;
  for (const d of await linksFor(txid)) {
    const p = await loadProof(d);
    // A stored link is this wallet's own only if its signature verifies under this wallet's key.
    if (p?.type === 'C' && p.link.transfer.sender_key === me.public_key &&
      shadowVerify(p.link.transfer, p.link.signature, me.public_key, custodyContext(p.link.transfer)))
      return releasable(p.link);
  }
  rememberTransactionHex(txid, hex);
  const owned = await ownedInputs(walletId, me.key_id, tx);
  // An approved send that spends no committed coin has no custody to issue. Return before the key is
  // opened, so this is never reported as a missing wallet key.
  const spent = new Set(tx.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index));
  if (!owned.some(o => spent.has(o.txid + ':' + o.vout))) return null;
  // The link's salt comes from the shadow seed (KMAC256, core/hash.ts), so the 24 words regenerate it.
  const link = await withWalletKey(walletId, (seed, id): CustodyLink | null => {
    const transfer = buildTransfer(
      hex,
      me.public_key,
      owned,
      // Each output gets the recipient approved for that very output, so two outputs paying the
      // same script can't swap or share an approval.
      (_script, vout) => approval.recipients[vout] ?? null,
      issuedNow(),
      deriveSalt(seed, 'link', txid),
    );
    return transfer ? { transfer, signature: shadowSign(seed, transfer, custodyContext(transfer), id.algorithm) } : null;
  });
  if (!link) return null;
  const { transfer } = link;
  for (const o of owned) await saveProof(o.proof);
  await saveProof({ type: 'C', link });
  await indexLink(link);
  const full: CustodyBundle = { link, predecessors: await collectPredecessors(link, loadProof) };
  void publishCustody(full).catch(() => undefined);
  void refreshCustody(walletId, transfer.txid, false).catch(() => undefined);
  return releasable(link);
}

/**
 * The bundle issueCustody hands back carries its receipts (which reveal the spent coins' public keys)
 * only once this device has proven the payment confirmed, the same gate as sharing (refreshCustody). Before that it
 * carries the signed link alone.
 */
async function releasable(link: CustodyLink): Promise<CustodyBundle> {
  if (!(await spendConfirmed(link.transfer.txid))) return { link, predecessors: [] };
  const predecessors = await collectPredecessors(link, loadProof);
  return { link, predecessors };
}
