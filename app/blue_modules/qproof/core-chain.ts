import AsyncStorage from '@react-native-async-storage/async-storage';
import * as electrum from '../BlueElectrum';
import {
  confirmations,
  defaultPolicy,
  MAINNET_EPOCH_HASHES,
  PinnedHistory,
  policyAsOf,
  ValidatedHeaderChain,
  switchToHeavier,
  type ChainSource,
  type CustodyLink,
  type HeaderSource,
  type Policy,
  type Proof,
  type Receipt,
} from './core';
import { Buffer } from 'buffer';
import { Transaction, crypto } from 'bitcoinjs-lib';
import { activeNetwork, storageKey } from './network';

/**
 * The app's view of Bitcoin for the Q-Proof core: the same verifier the server and
 * the explorer run decides every receipt and custody link the app shows or accepts.
 *
 * Main network: block headers are checked by the core from a pinned checkpoint (ValidatedHeaderChain), so a
 * lying Electrum server cannot invent a confirmation or a timestamp. The checkpoint is the explorer's
 * (explorer/src/verifier.ts), its hash read from two independent sources.
 *
 * Test networks (signet, testnet4): headers are taken from the Electrum server as given ("trusted"), which the
 * core's policy allows only off the main network (core/policy.ts, INV 20). Test coins have no value.
 */

export const MAINNET_CHECKPOINT = {
  height: 977_760,
  header:
    '0040bf31bfddb3ed4ce890a6cd46f25dfc6c8b324096898e894c01000000000000000000a65c6dc9d964e093e833374e7905849eef42f34000bc039f960f9e2d8c4d5edc6012096ba3f00117c42a2697',
};
export const MAINNET_CHECKPOINT_HASH = '0000000000000000000141189eb49e8b217f8e8dc9871358c4661d9f13f345cc';
const HEADER_CACHE = 'qproof-headers-v1-' + MAINNET_CHECKPOINT.height;
const BATCH = 2016;
const STALE_MS = 30 * 60_000;

/** Main network: headers validated by the core from the checkpoint, synced from Electrum, cached on the device. */
class ElectrumValidatedHeaders implements HeaderSource {
  readonly kind = 'validated' as const;
  private chain = new ValidatedHeaderChain(MAINNET_CHECKPOINT, MAINNET_CHECKPOINT_HASH);
  private raw: string[] = []; // headers above the checkpoint, as cached
  private syncing: Promise<void> | null = null;
  private syncedAt = 0;
  private loaded = false;

  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const cached = JSON.parse((await AsyncStorage.getItem(HEADER_CACHE)) ?? '[]');
      if (Array.isArray(cached) && cached.every(h => typeof h === 'string')) {
        this.chain.append(cached);
        this.raw = cached;
      }
    } catch {
      this.chain = new ValidatedHeaderChain(MAINNET_CHECKPOINT, MAINNET_CHECKPOINT_HASH);
      this.raw = [];
    }
  }

  /**
   * Follows the most-work chain. If the server's chain differs from ours below our tip (a
   * reorg), the core finds the fork point and switches only to a branch with more proof of work; a plain
   * extension is taken as before.
   */
  private async sync(): Promise<void> {
    await this.load();
    if (!(await electrum.ensureConnected())) throw new Error('Not connected');
    const target = await electrum.getCurrentBlockTip();
    const fetched: { start: number; headers: string[] }[] = [];
    const fetch = async (start: number, count: number) => {
      const headers = await electrum.getBlockHeaders(start, Math.min(BATCH, count));
      fetched.push({ start, headers });
      return headers;
    };
    const hashAt = async (height: number) => {
      const [h] = await electrum.getBlockHeaders(height, 1);
      return h ? Buffer.from(crypto.hash256(Buffer.from(h, 'hex'))).reverse().toString('hex') : null;
    };
    const next = await switchToHeavier(this.chain, target, hashAt, fetch);
    if (next !== this.chain && fetched.length) {
      const fork = fetched[0].start - 1;
      this.raw = [...this.raw.slice(0, fork - MAINNET_CHECKPOINT.height), ...fetched.flatMap(f => f.headers)];
      this.chain = next;
      try {
        await AsyncStorage.setItem(HEADER_CACHE, JSON.stringify(this.raw));
      } catch {
        /* the cache is a convenience only */
      }
    }
    this.syncedAt = Date.now();
  }

  private ready(): Promise<void> {
    if (this.syncing && Date.now() - this.syncedAt > 60_000) this.syncing = null; // pick up new blocks
    this.syncing ??= this.sync().catch(e => {
      this.syncing = null;
      throw e;
    });
    return this.syncing;
  }

  /**
   * A failed sync is not hidden for long. Within STALE_MS of the last good sync the cached chain
   * answers; after that the failure is passed on, so checks report "unknown" instead of using a stale tip.
   */
  private async fresh(): Promise<void> {
    try {
      await this.ready();
    } catch (e) {
      if (Date.now() - this.syncedAt > STALE_MS) throw e;
    }
  }

  async merkleRootAt(height: number) {
    await this.fresh();
    return this.chain.merkleRootAt(height);
  }

  async tipHeight() {
    await this.fresh();
    return this.chain.tip;
  }
}

/** Test networks only: Merkle roots taken from the Electrum server's headers as given. */
class ElectrumTrustedHeaders implements HeaderSource {
  readonly kind = 'trusted' as const;
  private roots = new Map<number, Uint8Array>();
  async merkleRootAt(height: number) {
    if (this.roots.has(height)) return this.roots.get(height)!;
    try {
      if (!(await electrum.ensureConnected())) return null;
      const hex = await electrum.getBlockHeader(height);
      if (typeof hex !== 'string' || hex.length !== 160) return null;
      const root = Uint8Array.from(Buffer.from(hex.slice(72, 136), 'hex'));
      this.roots.set(height, root);
      return root;
    } catch {
      return null;
    }
  }
  async tipHeight() {
    try {
      return await electrum.getCurrentBlockTip();
    } catch {
      return 0;
    }
  }
}

/** Raw headers for heights start .. start + count - 1 from the Electrum server, in batches of BATCH. Checked by the core. */
async function electrumHeaderRange(start: number, count: number): Promise<string[]> {
  if (!(await electrum.ensureConnected())) throw new Error('Not connected');
  const out: string[] = [];
  while (out.length < count) {
    const got = await electrum.getBlockHeaders(start + out.length, Math.min(BATCH, count - out.length));
    if (!Array.isArray(got) || !got.length) throw new Error('No headers');
    out.push(...got);
  }
  return out;
}

let headers: HeaderSource | null = null;
export function headerSource(): HeaderSource {
  // Main network: blocks before the checkpoint are proved from the pinned hash of every 2016th block (core
  // PinnedHistory, issue #2), with the headers fetched from the Electrum server and checked by the core.
  headers ??= activeNetwork() === 'mainnet'
    ? new PinnedHistory(new ElectrumValidatedHeaders(), MAINNET_CHECKPOINT.height, MAINNET_EPOCH_HASHES, electrumHeaderRange)
    : new ElectrumTrustedHeaders();
  return headers;
}

/**
 * Test networks only: the main network's Merkle roots, from mempool.space's Esplora, taken as given. Public
 * OpenTimestamps calendars attest on Bitcoin's main chain, so a signet or testnet4 timestamp names a main-network
 * block; the helper server checks it there too. Test coins have no value.
 */
export class EsploraMainnetHeaders implements HeaderSource {
  readonly kind = 'trusted' as const;
  private roots = new Map<number, Uint8Array>();
  constructor(private base = 'https://mempool.space/api', private get: (url: string) => Promise<string> = async url => {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return (await r.text()).trim();
  }) {}
  async merkleRootAt(height: number) {
    if (this.roots.has(height)) return this.roots.get(height)!;
    try {
      const hash = await this.get(this.base + '/block-height/' + height);
      const hex = await this.get(this.base + '/block/' + hash + '/header');
      if (!/^[0-9a-f]{160}$/.test(hex)) return null;
      const root = Uint8Array.from(Buffer.from(hex.slice(72, 136), 'hex'));
      this.roots.set(height, root);
      return root;
    } catch {
      return null;
    }
  }
  async tipHeight() {
    try {
      return Number(await this.get(this.base + '/blocks/tip/height')) || 0;
    } catch {
      return 0;
    }
  }
}

let anchorHeaders: HeaderSource | null = null;
/** Tests only: the header source timestamps are checked against on a test network. */
export function setAnchorHeaderSourceForTests(h: HeaderSource | null) {
  anchorHeaders = h;
}
/** Headers for checking timestamps: on a test network, the main network's (see EsploraMainnetHeaders). */
export function anchorHeaderSource(): HeaderSource {
  if (activeNetwork() === 'mainnet') return headerSource();
  anchorHeaders ??= new EsploraMainnetHeaders();
  return anchorHeaders;
}

/** No cutoff: nothing reaches "standing". For callers that only need the network and depths. */
export const appPolicy = (): Policy => defaultPolicy(activeNetwork(), null);

/**
 * The policy the app verifies with: the cutoff is the Q-Day height the
 * user declared in Settings, if any, and otherwise this device's validated chain tip, so "standing" means
 * standing as of now. A source's claim of completeness never grants standing.
 */
const QDAY_KEY = () => storageKey('qproof-qday-cutoff-v1');
export async function declaredQDay(): Promise<number | null> {
  const v = Number(await AsyncStorage.getItem(QDAY_KEY()));
  return Number.isSafeInteger(v) && v > 0 ? v : null;
}
export async function setDeclaredQDay(height: number | null): Promise<void> {
  if (height === null) return AsyncStorage.removeItem(QDAY_KEY());
  if (!Number.isSafeInteger(height) || height <= 0) throw new Error('A Q-Day height is a positive block height');
  await AsyncStorage.setItem(QDAY_KEY(), String(height));
}
export async function appPolicyNow(): Promise<Policy> {
  // Test networks: timestamps are dated on the main chain, so they meet its tip as their cutoff.
  const net = activeNetwork();
  return policyAsOf(net, headerSource(), await declaredQDay(), net === 'mainnet' ? undefined : anchorHeaderSource());
}

export interface LocalProofs {
  proof(digest: string): Promise<Proof | null>;
  /** Every receipt this device holds for an output (its own and imported ones). */
  receiptsFor(txid: string, vout: number): Promise<Receipt[]>;
  /** Every custody link this device holds that names a transaction. */
  linksFor(txid: string): Promise<CustodyLink[]>;
}

const hexCache = new Map<string, string>();
export async function transactionHex(txid: string): Promise<string | null> {
  if (hexCache.has(txid)) return hexCache.get(txid)!;
  if (!(await electrum.ensureConnected())) return null;
  const hex = (await electrum.multiGetTransactionByTxid([txid], false))[txid] as unknown as string | undefined;
  if (typeof hex !== 'string' || !hex) return null;
  // The bytes must be the transaction asked for, before they are cached or used.
  try {
    if (Transaction.fromHex(hex).getId() !== txid) return null;
  } catch {
    return null;
  }
  hexCache.set(txid, hex);
  return hex;
}
export const rememberTransactionHex = (txid: string, hex: string) => {
  try {
    if (Transaction.fromHex(hex).getId() === txid) hexCache.set(txid, hex);
  } catch {
    /* not this transaction */
  }
};

/**
 * The app's ChainSource: transactions and Merkle branches from Electrum (checked by the core against the
 * headers above), proofs from this device. The device never claims to hold every receipt for an output, so the
 * core never grants standing on that ground (CORE.md, assumption A4).
 */
export function appChainSource(local: LocalProofs): ChainSource {
  return {
    headers: headerSource(),
    // Test networks: custody standing dates each root's timestamp on the main chain too.
    ...(activeNetwork() === 'mainnet' ? {} : { anchorHeaders: anchorHeaderSource() }),
    async transaction(txid) {
      if (!/^[0-9a-f]{64}$/.test(txid)) return null;
      const hex = await transactionHex(txid);
      if (!hex) return null;
      let inclusion;
      try {
        const confirmed = await electrum.getConfirmedBlockHeight(txid);
        if (confirmed) inclusion = (await electrum.getTransactionMerkle(txid, confirmed.height)) ?? undefined;
      } catch {
        inclusion = undefined;
      }
      return { hex, inclusion };
    },
    proof: d => local.proof(d),
    async receiptsFor(txid, vout) {
      return { receipts: await local.receiptsFor(txid, vout), complete: false };
    },
    linksFor: txid => local.linksFor(txid),
  };
}

/**
 * True only when this device has itself seen a transaction that spends txid:vout, confirmed in a block the
 * core checks against its headers. A server's coin list is never enough: a lying or
 * lagging server could call a live coin spent and make the app reveal its public key by sharing the receipt.
 * Any failure means "not proven spent".
 */
export async function spendProven(txid: string, vout: number, address: string): Promise<boolean> {
  try {
    if (!/^[0-9a-f]{64}$/.test(txid) || !Number.isSafeInteger(vout) || vout < 0) return false;
    if (!(await electrum.ensureConnected())) return false;
    const history = (await electrum.multiGetHistoryByAddress([address]))[address] ?? [];
    for (const h of history.slice(-64)) {
      if (!h || h.tx_hash === txid || !(h.height > 0) || !/^[0-9a-f]{64}$/.test(h.tx_hash)) continue;
      const hex = await transactionHex(h.tx_hash);
      if (!hex) continue;
      const tx = Transaction.fromHex(hex);
      if (tx.getId() !== h.tx_hash) continue;
      const spends = tx.ins.some(i => Buffer.from(i.hash).reverse().toString('hex') === txid && i.index === vout);
      if (!spends) continue;
      const inclusion = (await electrum.getTransactionMerkle(h.tx_hash, h.height)) ?? undefined;
      if ((await confirmations(hex, h.tx_hash, inclusion, headerSource())) >= 1) return true;
    }
  } catch {
    return false;
  }
  return false;
}
