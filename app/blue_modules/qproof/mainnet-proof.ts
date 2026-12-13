import AsyncStorage from '@react-native-async-storage/async-storage';
import { Transaction, address } from 'bitcoinjs-lib';
import * as electrum from '../BlueElectrum';
import { type WalletSigner } from './bitcoin';
import { binding, contextFor, issuedNow, receiptDigest, receiptStamp, verifyMainnetReceipt, type MainnetClaimV5, type MainnetReceipt } from './mainnet-receipt';
import { deriveSalt } from './core';
import { protectedSince, readWalletKey, withWalletKey } from './wallet-key';
import { sign } from './crypto';
import { onVerifiedAnchor, syncRegistry } from './registry';
import { activeNetwork, btcNetwork, storageKey } from './network';
import { getSealed, setSealed } from './sealed-store';

/** Native SegWit v0 address prefix on this network: bc1q on the main network, tb1q on test networks. */
const segwitPrefix = () => btcNetwork().bech32 + '1q';

/**
 * Receipts are kept per output. One stored record per transaction holds the
 * transaction once and a receipt for each output this device committed, so a second output in the same
 * transaction never overwrites the first. Records written before this change ({receipt, hex}) still read.
 */
type TxRecord = { hex: string; receipts: MainnetReceipt[] };
type StoredRecord = TxRecord | { receipt: MainnetReceipt; hex: string };
// Each network keeps its own receipts (network.ts, storageKey); main-network keys are unchanged.
const keyFor = (walletId: string, txid: string) => storageKey('qproof-mainnet-receipt-v1:' + walletId + ':' + txid);
const sharedKeyFor = (txid: string) => storageKey('qproof-mainnet-shared-receipt-v1:' + txid);
const results = new Map<string, MainnetReceipt[]>(); // storage key -> verified receipts, lowest vout first
const listeners = new Set<() => void>();
const signedPart = (r: MainnetReceipt) => ({ claim: r.claim, bitcoin_signature: r.bitcoin_signature, qproof_signature: r.qproof_signature });

export function subscribeToProofs(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A receipt for any output of the transaction (the list shield), or for one output when vout is given. */
export function cachedMainnetProof(walletId: string, txid: string, vout?: number): MainnetReceipt | null {
  const pick = (list?: MainnetReceipt[]) => (vout === undefined ? list?.[0] : list?.find(r => r.claim.vout === vout)) ?? null;
  return pick(results.get(keyFor(walletId, txid))) ?? pick(results.get(sharedKeyFor(txid)));
}

/**
 * Adds receipts, keeping every distinct receipt: a rival receipt for the same output, for example
 * an imported one naming another shadow key, is evidence the core must see, so nothing is replaced by output.
 * A copy of the same receipt keeps the one with a timestamp. Sorted by output so cached snapshots stay stable.
 */
function mergeReceipts(list: MainnetReceipt[], add: MainnetReceipt[]): MainnetReceipt[] {
  // Copies are kept per distinct timestamp, never overwritten by a newer copy. An anchor object is
  // not proof of a good timestamp, so a copy with one never displaces a copy with another; the core checks each
  // (standing.ts). A copy without a timestamp is kept only while no timestamped copy of the same receipt exists.
  const out: MainnetReceipt[] = [];
  const seen = new Set<string>();
  const proofOf = (r: MainnetReceipt) => (typeof r.anchor?.proof === 'string' ? r.anchor.proof : '');
  for (const r of [...list, ...add]) {
    const d = receiptDigest(signedPart(r));
    const tag = d + '|' + proofOf(r);
    if (seen.has(tag)) continue;
    if (proofOf(r) === '' && [...seen].some(t => t.startsWith(d + '|') && !t.endsWith('|'))) continue;
    if (proofOf(r) !== '') {
      const bare = out.findIndex(x => proofOf(x) === '' && receiptDigest(signedPart(x)) === d);
      if (bare >= 0) { out.splice(bare, 1); seen.delete(d + '|'); }
    }
    seen.add(tag);
    out.push(r);
  }
  return out.sort((a, b) => a.claim.vout - b.claim.vout);
}

/** Every receipt stored on this device for one output, from all wallets and imports (for the core's rival check). */
export async function storedReceiptsFor(txid: string, vout: number): Promise<MainnetReceipt[]> {
  const keys = (await AsyncStorage.getAllKeys()).filter(
    k => k.endsWith(':' + txid) && (k.includes('qproof-mainnet-receipt-v1:') || k.includes('qproof-mainnet-shared-receipt-v1:')) &&
      k.startsWith(storageKey('qproof-mainnet-')),
  );
  const lists = await Promise.all(keys.map(k => readVerifiedRecord(k, txid)));
  return lists.flat().filter(r => r.claim.vout === vout);
}

function cache(key: string, receipts: MainnetReceipt[]) {
  if (receipts.length === 0) return;
  results.set(key, receipts);
  const shared = sharedKeyFor(receipts[0].claim.txid);
  if (key !== shared) results.set(shared, mergeReceipts(results.get(shared) ?? [], receipts));
  for (const listener of listeners) listener();
}

function parseRecord(stored: string): TxRecord {
  const saved: StoredRecord = JSON.parse(stored);
  return 'receipts' in saved ? saved : { hex: saved.hex, receipts: [saved.receipt] };
}

/** Adds receipts to the record stored under key (one per output) and caches the result. */
async function storeReceipts(key: string, hex: string, add: MainnetReceipt[]): Promise<void> {
  let receipts = add;
  try {
    const stored = await getSealed(key);
    if (stored) receipts = mergeReceipts(parseRecord(stored).receipts.filter(r => verifyMainnetReceipt(r, hex)), add);
  } catch { /* an unreadable record is replaced */ }
  await setSealed(key, JSON.stringify({ hex, receipts } satisfies TxRecord));
  cache(key, receipts);
}

/**
 * Once the registry's timestamp for a receipt is verified against this device's
 * headers, it is written into the stored receipt, so custody proofs built from it carry the timestamp.
 */
onVerifiedAnchor((digest, anchor) => {
  void (async () => {
    // Every stored record is searched, not only receipts in memory, and a timestamp is replaced
    // only by an earlier verified one (never downgraded).
    const keys = (await AsyncStorage.getAllKeys()).filter(
      k => k.startsWith(storageKey('qproof-mainnet-')) && (k.includes('qproof-mainnet-receipt-v1:') || k.includes('qproof-mainnet-shared-receipt-v1:')),
    );
    for (const key of keys) {
      const stored = await getSealed(key);
      if (!stored) continue;
      const saved = parseRecord(stored);
      const hit = saved.receipts.find(r => receiptStamp(signedPart(r)) === digest);
      // A stored copy's anchor (and its height hint) may never have been verified, so it never
      // blocks this verified one. A copy with no timestamp is replaced; a copy with another timestamp is kept beside
      // the verified copy, which goes first; the core checks every copy.
      if (!hit || hit.anchor?.proof === anchor.proof) continue;
      const verified = { ...signedPart(hit), anchor } as MainnetReceipt;
      const receipts = hit.anchor
        ? saved.receipts.flatMap(r => (r === hit ? [verified, r] : [r]))
        : saved.receipts.map(r => (r === hit ? verified : r));
      await setSealed(key, JSON.stringify({ hex: saved.hex, receipts } satisfies TxRecord));
      cache(key, receipts);
    }
  })().catch(() => undefined);
});

async function readVerifiedRecord(key: string, txid: string): Promise<MainnetReceipt[]> {
  const cached = results.get(key);
  if (cached) return cached;
  try {
    const stored = await getSealed(key);
    if (!stored) return [];
    const saved = parseRecord(stored);
    const receipts = saved.receipts.filter(r => r.claim.txid === txid && verifyMainnetReceipt(r, saved.hex))
      .sort((a, b) => a.claim.vout - b.claim.vout);
    cache(key, receipts);
    return receipts;
  } catch {
    return [];
  }
}

/** Every verified receipt this device holds for a transaction's outputs, from this wallet, imports and related wallets. */
export async function readMainnetProofs(walletId: string, txid: string, relatedWalletIds: readonly string[] = []): Promise<MainnetReceipt[]> {
  const ids = [walletId, ...relatedWalletIds.filter(id => id !== walletId)];
  const lists = await Promise.all([...ids.map(id => keyFor(id, txid)), sharedKeyFor(txid)].map(k => readVerifiedRecord(k, txid)));
  return lists.reduce((all, list) => mergeReceipts(list, all), [] as MainnetReceipt[]);
}

/** A receipt for the transaction (any output), or for output vout when given. */
export async function readMainnetProof(walletId: string, txid: string, relatedWalletIds: readonly string[] = [], vout?: number): Promise<MainnetReceipt | null> {
  const all = await readMainnetProofs(walletId, txid, relatedWalletIds);
  return (vout === undefined ? all[0] : all.find(r => r.claim.vout === vout)) ?? null;
}

export async function importMainnetProof(txid: string, json: string): Promise<MainnetReceipt> {
  let receipt: MainnetReceipt;
  try {
    // Room for a receipt carrying a 64 KiB timestamp proof as base64, pretty-printed.
    if (json.length > 160_000) throw new Error('Receipt too large');
    receipt = JSON.parse(json);
    if (!/^[a-f0-9]{64}$/.test(txid) || receipt?.claim?.txid !== txid) throw new Error('Transaction does not match');
  } catch {
    throw new Error('Copy a Q-Proof receipt for this transaction and try again');
  }
  if (!(await electrum.ensureConnected())) throw new Error('Connect to the Bitcoin network and try again');
  if (!(await electrum.getConfirmedBlockHeight(txid))) throw new Error('Wait for a Bitcoin confirmation before importing the receipt');
  const hex = (await electrum.multiGetTransactionByTxid([txid], false))[txid];
  if (!hex || !verifyMainnetReceipt(receipt, hex)) throw new Error('The receipt could not be verified against this Bitcoin transaction');
  await storeReceipts(sharedKeyFor(txid), hex, [receipt]);
  return receipt;
}

/**
 * The wallet's own "sign message" (BlueWallet's signMessage, BIP-137 for native SegWit). Q-Proof code passes
 * it the commitment text and gets back only the signature; it never reads the Bitcoin key.
 */
export type MessageSigner = { signMessage(message: string, address: string, useSegwit?: boolean): string };

type ProvingWallet = WalletSigner & MessageSigner & { weOwnAddress(address: string): boolean };

export async function proveMainnetOutput(wallet: ProvingWallet, txid: string): Promise<MainnetReceipt> {
  return (await proveOutputs(wallet, txid)).receipt;
}

/** Receipts for every output of txid this wallet controls; `made` counts the new ones. */
async function proveOutputs(wallet: ProvingWallet, txid: string): Promise<{ receipt: MainnetReceipt; made: number }> {
  if (!/^[a-f0-9]{64}$/.test(txid)) throw new Error('Invalid Bitcoin transaction ID');
  const key = keyFor(wallet.getID(), txid);
  const previous = await readVerifiedRecord(key, txid);
  if (!(await electrum.ensureConnected())) {
    if (previous.length) return { receipt: previous[0], made: 0 };
    throw new Error('Connect to the Bitcoin network and try again');
  }
  const block = await electrum.getConfirmedBlockHeight(txid);
  if (!block) throw new Error('Wait for a Bitcoin confirmation before creating the proof');
  const hex = (await electrum.multiGetTransactionByTxid([txid], false))[txid];
  if (!hex) throw new Error('The Bitcoin transaction is unavailable');
  const tx = Transaction.fromHex(hex);
  if (tx.getId() !== txid) throw new Error('The Bitcoin transaction ID does not match');
  const outputs = tx.outs.map((out, vout) => {
    try { return { vout, address: address.fromOutputScript(out.script, btcNetwork()), sats: Number(out.value) }; } catch { return null; }
  });
  // Every native SegWit output this wallet controls gets its own receipt.
  const owned = outputs.filter((out): out is NonNullable<typeof out> =>
    !!out && out.sats > 0 && out.address.startsWith(segwitPrefix()) && wallet.weOwnAddress(out.address));
  if (owned.length === 0) {
    if (previous.length) return { receipt: previous[0], made: 0 };
    throw new Error('This wallet does not control a native SegWit output in this transaction');
  }
  const missing = owned.filter(out => !previous.some(r => r.claim.vout === out.vout));
  if (missing.length === 0) return { receipt: previous[0], made: 0 };
  const made = await withWalletKey(wallet.getID(), (seed, identity) => missing.map(output => {
    const claim: MainnetClaimV5 = { format: 'qproof-output-v5', network: activeNetwork(),
      txid, vout: output.vout, address: output.address, value_sats: output.sats, qproof_key: identity.public_key, issued_at: issuedNow(), salt: deriveSalt(seed, 'receipt', txid + ':' + output.vout) };
    const bitcoin_signature = wallet.signMessage(binding(claim), output.address, true);
    const qproof_signature = sign(seed, { claim, bitcoin_signature }, contextFor(claim), identity.algorithm);
    return { claim, bitcoin_signature, qproof_signature };
  }));
  for (const receipt of made) if (!verifyMainnetReceipt(receipt, hex)) throw new Error('The new receipt failed verification');
  await storeReceipts(key, hex, made);
  for (const receipt of made) void syncRegistry(receipt, true).catch(() => undefined);
  return { receipt: mergeReceipts(previous, made)[0], made: made.length };
}

/**
 * Committing a coin with a signature from another wallet (Sparrow, Electrum, a hardware wallet...).
 * Step 1 returns the one-line text to sign there; step 2 takes the signature back. The Bitcoin key never
 * enters this app. The signature reveals the coin's public key, so it stays on this device: only the
 * receipt's fingerprint ever leaves it (registry.ts).
 */
export async function prepareExternalCommitment(walletId: string, txid: string, owns: (address: string) => boolean): Promise<{ claim: MainnetClaimV5; text: string; hex: string }> {
  if (!/^[a-f0-9]{64}$/.test(txid)) throw new Error('Invalid Bitcoin transaction ID');
  if (!(await electrum.ensureConnected())) throw new Error('Connect to the Bitcoin network and try again');
  if (!(await electrum.getConfirmedBlockHeight(txid))) throw new Error('Wait for a Bitcoin confirmation before committing');
  const hex = (await electrum.multiGetTransactionByTxid([txid], false))[txid];
  if (!hex) throw new Error('The Bitcoin transaction is unavailable');
  const tx = Transaction.fromHex(hex);
  if (tx.getId() !== txid) throw new Error('The Bitcoin transaction ID does not match');
  const found = tx.outs.map((o, i) => {
    try { return { vout: i, out: o, addr: address.fromOutputScript(o.script, btcNetwork()) }; } catch { return null; }
  }).filter(o => o && o.out.value > 0n && o.addr.startsWith(segwitPrefix()) && owns(o.addr));
  if (found.length === 0) throw new Error('This wallet has no native SegWit (' + segwitPrefix() + ') output in this transaction');
  // One output per signature; outputs that already have a receipt are skipped.
  const done = await readVerifiedRecord(keyFor(walletId, txid), txid);
  const next = found.find(o => !done.some(r => r.claim.vout === o!.vout));
  if (!next) throw new Error('Every output of this wallet in this transaction is already committed');
  const { vout, out, addr } = next!;
  const identity = await readWalletKey(walletId);
  if (!identity) throw new Error('Create this wallet\'s shadow key first');
  // The salt comes from the shadow seed (KMAC256, core/hash.ts), so the 24 words regenerate it.
  const salt = await withWalletKey(walletId, seed => deriveSalt(seed, 'receipt', txid + ':' + vout));
  const claim: MainnetClaimV5 = { format: 'qproof-output-v5', network: activeNetwork(), txid, vout, address: addr,
    value_sats: Number(out.value), qproof_key: identity.public_key, issued_at: issuedNow(), salt };
  return { claim, text: binding(claim), hex };
}

export async function finishExternalCommitment(walletId: string, prepared: { claim: MainnetClaimV5; hex: string }, signature: string): Promise<MainnetReceipt> {
  const bitcoin_signature = signature.trim();
  const { claim, hex } = prepared;
  const receipt = await withWalletKey(walletId, (seed, identity) => {
    if (identity.public_key !== claim.qproof_key) throw new Error('The shadow key changed; start again');
    return { claim, bitcoin_signature, qproof_signature: sign(seed, { claim, bitcoin_signature }, contextFor(claim), identity.algorithm) };
  });
  if (!verifyMainnetReceipt(receipt, hex)) throw new Error('That signature is not from the key of this coin\'s address, or the text was changed');
  await storeReceipts(keyFor(walletId, claim.txid), hex, [receipt]);
  void syncRegistry(receipt, true).catch(() => undefined);
  return receipt;
}

type AutoProofWallet = WalletSigner & MessageSigner & {
  weOwnAddress(address: string): boolean;
  getTransactions(): { hash?: string; txid?: string; value?: number; confirmations?: number; timestamp?: number }[];
};
const autoRunning = new Set<string>();
const autoTried = new Set<string>();

/**
 * Once a wallet is Q-proofed, every incoming output confirmed after that moment gets a receipt without the
 * user asking. Receipts stay on this device. Each transaction is tried once per app session; failures (no
 * confirmation yet, offline) are retried next session.
 */
export async function autoProveIncoming(wallet: AutoProofWallet): Promise<number> {
  const walletId = wallet.getID();
  if (autoRunning.has(walletId)) return 0;
  autoRunning.add(walletId);
  let created = 0;
  try {
    const since = await protectedSince(walletId);
    if (!since || !(await readWalletKey(walletId))) return 0;
    const candidates = wallet.getTransactions().filter(tx => {
      const txid = tx.hash ?? tx.txid;
      const when = (tx.timestamp ?? 0) * 1000;
      return txid && /^[a-f0-9]{64}$/.test(txid) && (tx.value ?? 0) > 0 && (tx.confirmations ?? 0) >= 1 &&
        when >= since && !autoTried.has(walletId + ':' + txid);
    });
    for (const tx of candidates) {
      const txid = (tx.hash ?? tx.txid)!;
      autoTried.add(walletId + ':' + txid);
      try {
        // Also covers a transaction that already has a receipt for one output but not another.
        created += (await proveOutputs(wallet, txid)).made;
      } catch {
        autoTried.delete(walletId + ':' + txid);
      }
    }
  } finally {
    autoRunning.delete(walletId);
  }
  return created;
}
