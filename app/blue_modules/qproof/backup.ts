import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { canonical, keyId as keyIdOf } from './core';
import { activeNetwork, storageKey } from './network';
import { isSealedKey, openValue, sealValue } from './sealed-store';
import { spendConfirmed } from './custody-store';

/**
 * Backup of this device's Q-Proof database for the current network: receipts, custody links, their indexes and
 * the payment-request keys. It lets a user keep a copy elsewhere (cloud drive, another phone, paper storage of
 * the file) and restore it onto a new device.
 *
 * Encrypted with a key derived from a wallet's shadow-key seed (HKDF-SHA256, domain-separated), so the one
 * secret a user already keeps (that shadow key's 24 recovery words, wallet-key.ts) is all that opens it.
 * Callers derive the key inside withWalletKey (backupKey) and pass only the derived key here, since the seed is
 * wiped as soon as that callback returns. XChaCha20-Poly1305 with a random 24-byte nonce; any change to the file makes it fail to open.
 *
 * Never in a backup: the shadow seed itself (it stays in the Keychain), the mainnet sending acknowledgment
 * (it must be typed on each device), the network choice and the header cache (rebuilt from the network).
 * Restored proofs are verified again by the core whenever they are used, so a backup can add nothing that the
 * verifier would not accept from any other source.
 */

const FORMAT = 'qproof-backup-v1';
const MAGIC = 'QPROOF-BACKUP-1:';
const DOMAIN = 'QPROOF/BACKUP/v1';
// A backup carries evidence, never authority. Send approvals and the declared Q-Day are settings a
// user makes on each device, so they are never restored from a file.
const EXCLUDED = [/^qproof-mainnet-sending-unlocked-/, /^qproof-network-choice-/, /^qproof-headers-/, /^qproof-approval-v1:/, /^qproof-qday-cutoff-v1/];
// One wallet's own receipts go into its own backup only, under a placeholder for its wallet ID, and
// come back under the ID of the wallet that restores it; other wallets' records are left out.
const OWN = 'qproof-mainnet-receipt-v1:';
const SELF = '@wallet';
function forWallet(bare: string, walletId: string | undefined, toFile: boolean, value?: string, keyId?: string): string | null {
  if (walletId === undefined || !bare.startsWith(OWN)) return bare;
  const rest = bare.slice(OWN.length);
  const owner = rest.slice(0, rest.indexOf(':'));
  if (toFile) return owner === walletId ? OWN + SELF + rest.slice(owner.length) : null;
  if (owner === SELF) return OWN + walletId + rest.slice(owner.length);
  // A backup made before per-wallet scoping names the old wallet ID. Its record comes back under
  // the restoring wallet when every receipt in it names the backup's own shadow key; otherwise it stays out.
  try {
    const rs = JSON.parse(value ?? '').receipts;
    if (Array.isArray(rs) && rs.length && rs.every((r: any) => keyIdOf(r.claim.qproof_key) === keyId)) return OWN + walletId + rest.slice(owner.length);
  } catch { /* not a receipt record */ }
  return null;
}
const MAX_BYTES = 20_000_000;

/** Keys that belong in a backup for this session's network, in today's storage form. */
function inScope(fullKey: string): string | null {
  const prefix = storageKey('');
  if (!fullKey.startsWith(prefix)) return null;
  const bare = fullKey.slice(prefix.length);
  if (!bare.startsWith('qproof-') || EXCLUDED.some(r => r.test(bare))) return null;
  // On the main network the prefix is empty, so skip keys that belong to a test network.
  if (prefix === '' && /^(signet|testnet4):/.test(fullKey)) return null;
  return bare;
}

export function backupKey(seed: Uint8Array, keyId: string): Uint8Array {
  if (seed.length !== 32) throw new Error('A 32-byte shadow-key seed is required');
  return hkdf(sha256, seed, Buffer.from(DOMAIN, 'utf8'), Buffer.from(keyId, 'utf8'), 32);
}

interface Envelope {
  format: typeof FORMAT;
  network: string;
  key_id: string;
  nonce: string;
  ciphertext: string;
}

/** Everything in scope, as a plain object (bare key → stored string). */
/**
 * One wallet's backup is that wallet's records and the evidence they rest on, not the device's
 * storage namespace. Kept: the wallet's own receipt records; proofs that are its receipts, links it sent or
 * received, and every proof those links reach; index entries pointing at kept proofs; and the timestamp evidence
 * for the outputs of its receipts. Everything else (other wallets' records, caches, payment-request keys) stays out.
 */
/** The payments behind links from this device's other wallets that are in a block on this device's headers. */
async function confirmedLocalLinks(items: Record<string, string>, otherLocalKeys: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!otherLocalKeys.length) return out;
  for (const [k, v] of Object.entries(items)) {
    if (!k.startsWith('qproof-proof-v1:')) continue;
    try {
      const p = JSON.parse(v);
      if (p?.type !== 'C' || !otherLocalKeys.includes(keyIdOf(p.link.transfer.sender_key))) continue;
      const txid = p.link.transfer.txid;
      if (typeof txid === 'string' && !out.has(txid) && (await spendConfirmed(txid))) out.add(txid);
    } catch { /* not a proof */ }
  }
  return out;
}

function scopeToWallet(items: Record<string, string>, keyId: string, otherLocalKeys: readonly string[] = [], confirmed: ReadonlySet<string> = new Set()): Record<string, string> {
  const out: Record<string, string> = {};
  const proofs = new Map<string, any>();
  for (const [k, v] of Object.entries(items)) if (k.startsWith('qproof-proof-v1:')) { try { proofs.set(k.slice('qproof-proof-v1:'.length), JSON.parse(v)); } catch { /* skip */ } }
  const mine = (p: any): boolean => {
    try {
      if (p?.type === 'B') return keyIdOf(p.receipt.claim.qproof_key) === keyId;
      if (p?.type === 'C') {
        const sender = keyIdOf(p.link.transfer.sender_key);
        if (sender === keyId) return true;
        return p.link.transfer.outputs.some((o: any) => o?.recipient_key_id === keyId);
      }
    } catch { /* not a proof */ }
    return false;
  };
  const keep = new Set<string>();
  // A link received from another wallet on this same device is kept, so the payment is not
  // lost, but the records behind it (whose receipts reveal that wallet's public keys) are that wallet's and stay
  // in its own backup.
  // Once that payment is in a block it has been handed over, so this wallet keeps the link and every
  // record behind it (they are its evidence now, and a restore on another phone needs them). Before then the link is
  // not this wallet's to back up at all: being named in it is not receiving it.
  const fromOtherLocal = (p: any) => { try { return p?.type === 'C' && otherLocalKeys.includes(keyIdOf(p.link.transfer.sender_key)); } catch { return false; } };
  const follow = (d: string, depth: number) => {
    if (keep.has(d) || depth > 64) return;
    const p = proofs.get(d);
    if (!p) return;
    if (fromOtherLocal(p) && !confirmed.has(p.link.transfer.txid)) return;
    keep.add(d);
    if (p.type === 'C') for (const i of p.link.transfer.inputs ?? []) follow(i?.proof, depth + 1);
  };
  for (const [d, p] of proofs) if (mine(p)) follow(d, 0);
  const outpoints = new Set<string>();
  for (const [k, v] of Object.entries(items)) {
    if (k.startsWith(OWN + SELF + ':')) {
      out[k] = v;
      try { for (const r of JSON.parse(v).receipts ?? []) outpoints.add(r.claim.txid + ':' + r.claim.vout); } catch { /* skip */ }
    }
  }
  for (const d of keep) {
    const p = proofs.get(d);
    out['qproof-proof-v1:' + d] = items['qproof-proof-v1:' + d];
    if (p.type === 'B') outpoints.add(p.receipt.claim.txid + ':' + p.receipt.claim.vout);
  }
  const index = (k: string) => {
    try {
      const list = (JSON.parse(items[k]) as string[]).filter(d => keep.has(d));
      if (list.length) out[k] = JSON.stringify(list);
    } catch { /* skip */ }
  };
  for (const k of Object.keys(items)) {
    if (k.startsWith('qproof-custody-tx-v1:') || k.startsWith('qproof-receipts-for-v1:')) index(k);
    else if (k.startsWith('qproof-receipt-evidence-v1:') && outpoints.has(k.slice('qproof-receipt-evidence-v1:'.length))) out[k] = items[k];
  }
  return out;
}

export async function collectBackupItems(walletId?: string, keyId?: string, otherLocalKeys: readonly string[] = []): Promise<Record<string, string>> {
  const items: Record<string, string> = {};
  const keys = await AsyncStorage.getAllKeys();
  const wanted = keys.map(k => [k, inScope(k)] as const).filter((x): x is readonly [string, string] => x[1] !== null);
  for (const [full, bare] of wanted) {
    const stored = await AsyncStorage.getItem(full);
    if (typeof stored !== 'string') continue;
    // Sealed values go into the backup opened (sealed-store.ts, S4); the whole file is encrypted below.
    const v = isSealedKey(bare) ? await openValue(full, stored) : stored;
    const name = forWallet(bare, walletId, true);
    if (v !== null && name !== null) items[name] = v;
  }
  return walletId !== undefined && keyId !== undefined ? scopeToWallet(items, keyId, otherLocalKeys, await confirmedLocalLinks(items, otherLocalKeys)) : items;
}

/** The backup file's text. `key` is backupKey(seed, keyId); `keyId` names the shadow key whose seed opens it. */
export async function exportBackup(key: Uint8Array, keyId: string, createdAt = new Date().toISOString(), walletId?: string, otherLocalKeys: readonly string[] = []): Promise<string> {
  // Plain JSON with sorted keys: canonical JSON caps objects at 64 keys, and a database holds
  // many more entries. The file's integrity comes from the AEAD, not from the encoding.
  const items = await collectBackupItems(walletId, walletId === undefined ? undefined : keyId, otherLocalKeys);
  const sorted: Record<string, string> = {};
  for (const k of Object.keys(items).sort()) sorted[k] = items[k];
  const plain = Buffer.from(JSON.stringify({ format: FORMAT, network: activeNetwork(), created_at: createdAt, items: sorted }), 'utf8');
  if (plain.length > MAX_BYTES) throw new Error('The Q-Proof database is too large to back up in one file');
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const envelope: Envelope = { format: FORMAT, network: activeNetwork(), key_id: keyId, nonce: '', ciphertext: '' };
  const aad = Buffer.from(canonical({ format: FORMAT, network: envelope.network, key_id: keyId }), 'utf8');
  const sealed = xchacha20poly1305(key, nonce, aad).encrypt(plain);
  envelope.nonce = Buffer.from(nonce).toString('base64');
  envelope.ciphertext = Buffer.from(sealed).toString('base64');
  return MAGIC + JSON.stringify(envelope);
}

/** The key ID a backup file names, so the app can ask for the right wallet. Throws if it is not a backup. */
export function backupKeyId(text: string): { key_id: string; network: string } {
  const e = parseEnvelope(text);
  return { key_id: e.key_id, network: e.network };
}

function parseEnvelope(text: string): Envelope {
  const t = text.trim();
  if (!t.startsWith(MAGIC) || t.length > MAX_BYTES * 2) throw new Error('This is not a Q-Proof backup');
  const e = JSON.parse(t.slice(MAGIC.length)) as Envelope;
  if (
    e?.format !== FORMAT ||
    typeof e.network !== 'string' ||
    !/^key_[a-f0-9]{96}$/.test(e.key_id) ||
    typeof e.nonce !== 'string' ||
    typeof e.ciphertext !== 'string'
  )
    throw new Error('This is not a Q-Proof backup');
  return e;
}

/**
 * Opens a backup with the named shadow key's seed and restores its items onto this device. Existing entries are
 * kept; the backup's entries are added beside them (index lists are merged). Returns how many entries changed.
 */
export async function restoreBackup(text: string, key: Uint8Array, keyId: string, walletId?: string, otherLocalKeys: readonly string[] = []): Promise<number> {
  const e = parseEnvelope(text);
  if (e.network !== activeNetwork()) throw new Error('This backup is for ' + e.network + '; switch to that network in Settings first');
  if (e.key_id !== keyId) throw new Error("This backup was made with a different wallet's shadow key");
  const aad = Buffer.from(canonical({ format: FORMAT, network: e.network, key_id: e.key_id }), 'utf8');
  let plain: Uint8Array;
  try {
    plain = xchacha20poly1305(key, Buffer.from(e.nonce, 'base64'), aad).decrypt(Buffer.from(e.ciphertext, 'base64'));
  } catch {
    throw new Error('The backup could not be opened: wrong key, or the file was changed');
  }
  const body = JSON.parse(Buffer.from(plain).toString('utf8'));
  if (body?.format !== FORMAT || body.network !== e.network || typeof body.items !== 'object') throw new Error('The backup is damaged');
  let changed = 0;
  // Restore applies the same per-wallet scope as export, whatever the file holds.
  let incoming = body.items as Record<string, unknown>;
  if (walletId !== undefined) {
    const mapped: Record<string, string> = {};
    for (const [named, value] of Object.entries(incoming)) {
      if (typeof value !== 'string') continue;
      const bare = forWallet(named, walletId, false, value, keyId);
      if (bare !== null) mapped[bare.startsWith(OWN + walletId + ':') ? OWN + SELF + bare.slice((OWN + walletId).length) : bare] = value;
    }
    incoming = scopeToWallet(mapped, keyId, otherLocalKeys, await confirmedLocalLinks(mapped, otherLocalKeys));
  }
  for (const [named, value] of Object.entries(incoming)) {
    const bare = forWallet(named, walletId, false, typeof value === 'string' ? value : undefined, keyId);
    if (bare === null || typeof value !== 'string' || inScope(storageKey(bare)) !== bare) continue;
    const key = storageKey(bare);
    const sealed = isSealedKey(bare);
    const stored = await AsyncStorage.getItem(key);
    const existing = stored === null ? null : sealed ? await openValue(key, stored) : stored;
    const merged = existing === null ? value : mergeLists(existing, value);
    if (merged !== existing) {
      // Sealed values are sealed again with this device's store key (sealed-store.ts, S4).
      await AsyncStorage.setItem(key, sealed ? await sealValue(key, merged) : merged);
      changed++;
    }
  }
  return changed;
}

/**
 * Index entries are JSON lists of digests; keep both sides' entries. Receipt records keep every receipt from
 * both sides, preferring a copy that carries a timestamp. Other entries keep the device's value.
 */
function mergeLists(existing: string, incoming: string): string {
  try {
    const a = JSON.parse(existing);
    const b = JSON.parse(incoming);
    const receiptsOf = (r: any): any[] | null => (Array.isArray(r?.receipts) ? r.receipts : r?.receipt ? [r.receipt] : null);
    const ra = receiptsOf(a);
    const rb = receiptsOf(b);
    if (ra && rb && typeof a.hex === 'string' && a.hex === b.hex) {
      const byKey = new Map<string, any>();
      const keyOf = (r: any) => JSON.stringify([r?.claim, r?.bitcoin_signature, r?.qproof_signature]);
      for (const r of [...ra, ...rb]) {
        const had = byKey.get(keyOf(r));
        if (!had || (!had.anchor && r.anchor)) byKey.set(keyOf(r), r);
      }
      const merged = [...byKey.values()].sort((x, y) => (x?.claim?.vout ?? 0) - (y?.claim?.vout ?? 0));
      const out = JSON.stringify({ hex: a.hex, receipts: merged });
      return out === JSON.stringify({ hex: a.hex, receipts: ra }) ? existing : out;
    }
    if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every(x => typeof x === 'string')) {
      return JSON.stringify([...new Set([...a, ...b])]);
    }
    // Receipt evidence (custody-store EVIDENCE) is a list of receipt copies; keep every distinct
    // record-and-timestamp pair from both sides, so a restore never drops a rival or a timestamp.
    if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every(x => x && typeof x === 'object' && x.claim)) {
      const keyOf = (r: any) => JSON.stringify([r.claim, r.bitcoin_signature, r.qproof_signature, r.anchor ?? null]);
      const seen = new Set(a.map(keyOf));
      const add = b.filter((r: any) => !seen.has(keyOf(r)));
      return add.length ? JSON.stringify([...a, ...add]) : existing;
    }
  } catch {
    /* not a list */
  }
  return existing;
}
