/**
 * The explorer's verifier: the Q-Proof core, with Bitcoin data from Esplora checked in this browser.
 * Built into dist/receipt-verifier.js by scripts/build-verifier.mjs. Nothing here trusts the registry or
 * Esplora for a verdict; each answers only questions the core then checks.
 *
 * Explorer invariants (EXP), in addition to the core's (core/CORE.md):
 *
 * EXP 1 (one verifier). Every receipt, timestamp, custody and ledger verdict shown comes from the core's
 *   functions (verifyReceiptSignatures, verifyAnchor, verifyCustody, verifyHead, verifyInclusion); the
 *   explorer adds no verification logic of its own.
 * EXP 2 (headers are validated). Block Merkle roots and the tip height come only from a ValidatedHeaderChain
 *   grown from CHECKPOINT: every header Esplora serves must link, carry the right difficulty and meet its
 *   proof of work (core INV 8), so a lying Esplora can make the explorer say "can't check", never
 *   "verified". CHECKPOINT's hash was read from two independent sources (Blockstream and mempool.space)
 *   and the header hashes to it.
 * EXP 3 (fails closed). Every exported function catches its own errors and reports them as a failed or
 *   unchecked result; none returns "verified" on an exception.
 * EXP 4 (local only). Receipts and custody bundles are processed in the browser. Only transaction IDs,
 *   block heights and the receipt's fingerprint are sent out, to Esplora and the registry.
 */
import {
  stampDigest, bitcoinAttestations, bundleSource, MAINNET_EPOCH_HASHES, PinnedHistory, defaultPolicy, policyAsOf, fromHex, keyId, receiptDigest, ValidatedHeaderChain, switchToHeavier, verifyAnchor,
  verifyCustody, verifyHead as coreVerifyHead, verifyInclusion, verifyReceiptSignatures,
  type ChainSource, type CustodyBundle, type HeaderSource, type Network, type Receipt,
} from '../../core/src/index';

export { keyId, receiptDigest, verifyInclusion };

/** Start of difficulty period 485 (height 977,760), Bitcoin mainnet. */
export const CHECKPOINT = {
  height: 977_760,
  header: '0040bf31bfddb3ed4ce890a6cd46f25dfc6c8b324096898e894c01000000000000000000a65c6dc9d964e093e833374e7905849eef42f34000bc039f960f9e2d8c4d5edc6012096ba3f00117c42a2697',
};
export const CHECKPOINT_HASH = '0000000000000000000141189eb49e8b217f8e8dc9871358c4661d9f13f345cc';

/**
 * The registry key the explorer accepts, "key_" + 96 hex (the service_id published with the deployment). It is the
 * same key the apps pin (app/blue_modules/qproof/registry-config.ts).
 */
export const PINNED_REGISTRY_ID = 'key_02d611830f7ff75ea249be5a32a8b132b52c5292de4f6c78e47e5565a3189804c4df886366ba101b7cf7f37ac49b98cc';

type Get = (path: string, asText?: boolean) => Promise<any>;
/** The network this page checks (?net=signet|testnet4, default the main network). Set once by app.js. */
let NETWORK: Network = 'mainnet';
let POLICY = defaultPolicy('mainnet');
/** The viewer's own Q-Day height (set in the page's footer, never from a link), or null: then the validated tip is the cutoff. */
let QDAY: number | null = null;
export function useQDay(v: string | null | undefined): number | null {
  const n = Number(v);
  QDAY = v && Number.isSafeInteger(n) && n > 0 ? n : null;
  return QDAY;
}
export function useNetwork(n: string): Network {
  NETWORK = n === 'signet' || n === 'testnet4' ? n : 'mainnet';
  POLICY = defaultPolicy(NETWORK);
  return NETWORK;
}

const u32le = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, true); return b; };
const rev = (hex: string) => Uint8Array.from(fromHex(hex)).reverse();
const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

/** An 80-byte header rebuilt from Esplora's block JSON; ValidatedHeaderChain checks it (EXP 2). */
export function headerFromBlock(b: any): string {
  for (const k of ['version', 'timestamp', 'bits', 'nonce'] as const) if (!Number.isSafeInteger(b?.[k])) throw new Error('Bad block data');
  if (!/^[0-9a-f]{64}$/.test(b.previousblockhash ?? '') || !/^[0-9a-f]{64}$/.test(b.merkle_root ?? '')) throw new Error('Bad block data');
  const h = new Uint8Array(80);
  h.set(u32le(b.version), 0); h.set(rev(b.previousblockhash), 4); h.set(rev(b.merkle_root), 36);
  h.set(u32le(b.timestamp), 68); h.set(u32le(b.bits), 72); h.set(u32le(b.nonce), 76);
  return toHex(h);
}

const CACHE_KEY = 'qproof-explorer-headers-v1-' + CHECKPOINT.height;

/**
 * Headers validated from CHECKPOINT up to Esplora's tip. Fetches ten blocks per request; keeps the headers
 * in this browser (they are public) so a later visit only fetches new ones, and re-validates them on load.
 */
export class EsploraHeaders implements HeaderSource {
  readonly kind = 'validated' as const;
  private chain = new ValidatedHeaderChain(CHECKPOINT, CHECKPOINT_HASH);
  /** The raw headers above the checkpoint, in height order, kept for the browser cache. */
  private raw: string[] = [];
  private synced: Promise<void> | null = null;
  constructor(private get: Get, private onProgress?: (done: number, total: number) => void) {
    try {
      const cached = JSON.parse(globalThis.localStorage?.getItem(CACHE_KEY) ?? '[]');
      if (Array.isArray(cached) && cached.every(h => typeof h === 'string')) { this.chain.append(cached); this.raw = cached; }
    } catch { this.chain = new ValidatedHeaderChain(CHECKPOINT, CHECKPOINT_HASH); this.raw = []; }
  }

  private async sync(): Promise<void> {
    // Header validity is not best-chain selection. Where the source's chain differs from the one
    // held here, its branch is built on a clone from the last common block and taken only if it carries more
    // work (switchToHeavier); a source serving an old or lighter branch cannot replace a heavier one.
    const target = Number(String(await this.get('/blocks/tip/height', true)).trim());
    if (!Number.isSafeInteger(target) || target < this.chain.base) throw new Error('Bad tip height');
    const start = this.chain.tip;
    const hashAt = async (h: number) => String(await this.get('/block-height/' + h, true)).trim();
    const fetched = new Map<number, string>();
    const fetch = async (from: number, count: number): Promise<string[]> => {
      const out: string[] = [];
      for (let next = from; next < from + count; ) {
        const top = Math.min(next + 9, from + count - 1);
        const blocks: any[] = await this.get('/blocks/' + top);
        const batch = blocks.filter(b => b.height >= next && b.height <= top).sort((x, y) => x.height - y.height);
        if (!batch.length || batch[0].height !== next) throw new Error('Esplora skipped blocks');
        for (const b of batch) { const hx = headerFromBlock(b); out.push(hx); fetched.set(b.height, hx); }
        next += batch.length;
        this.onProgress?.(next - from, count);
      }
      return out;
    };
    const before = this.chain;
    this.chain = await switchToHeavier(this.chain, target, hashAt, fetch);
    if (this.chain.tip < target) throw new Error('Esplora did not deliver its whole chain');
    this.syncedAt = Date.now();
    if (this.chain !== before && fetched.size) {
      const fork = Math.min(...fetched.keys()) - 1;
      this.raw = [...this.raw.slice(0, fork - this.chain.base), ...[...fetched.entries()].filter(([h]) => h > fork && h <= this.chain.tip).sort((a, b) => a[0] - b[0]).map(([, hx]) => hx)];
      try { globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(this.raw)); } catch { /* storage is a convenience only */ }
    }
    void start;
  }
  private syncedAt = 0;
  private ready(): Promise<void> {
    // A verdict uses a chain refreshed within the last ten minutes, not one fetched once per page.
    if (this.synced && Date.now() - this.syncedAt > 10 * 60_000) this.synced = null;
    this.synced ??= this.sync().catch(e => { this.synced = null; throw e; });
    return this.synced;
  }
  async merkleRootAt(height: number) { await this.ready(); return this.chain.merkleRootAt(height); }
  async tipHeight() { await this.ready(); return this.chain.tip; }
}

/**
 * Test networks only: Merkle roots taken from Esplora's block headers as given (core policy allows trusted
 * headers off the main network, INV 20). Test coins have no value.
 */
export class EsploraTrustedHeaders implements HeaderSource {
  readonly kind = 'trusted' as const;
  private roots = new Map<number, Uint8Array>();
  constructor(private get: Get) {}
  async merkleRootAt(height: number) {
    if (this.roots.has(height)) return this.roots.get(height)!;
    try {
      const hash = String(await this.get('/block-height/' + height, true)).trim();
      if (!/^[0-9a-f]{64}$/.test(hash)) return null;
      const b = await this.get('/block/' + hash);
      const root = rev(b.merkle_root);
      this.roots.set(height, root);
      return root;
    } catch { return null; }
  }
  async tipHeight() {
    try { return Number(String(await this.get('/blocks/tip/height', true)).trim()) || 0; } catch { return 0; }
  }
}

/** Raw 80-byte headers for heights from .. from + count - 1, ten blocks per Esplora request. Checked by the caller. */
export function esploraHeaderRange(get: Get): (from: number, count: number) => Promise<string[]> {
  return async (from, count) => {
    const out: string[] = [];
    for (let next = from; next < from + count; ) {
      const top = Math.min(next + 9, from + count - 1);
      const blocks: any[] = await get('/blocks/' + top);
      const batch = blocks.filter(b => b.height >= next && b.height <= top).sort((x, y) => x.height - y.height);
      if (!batch.length || batch[0].height !== next) throw new Error('Esplora skipped blocks');
      for (const b of batch) out.push(headerFromBlock(b));
      next += batch.length;
    }
    return out;
  };
}

/**
 * Validated headers from the pinned checkpoint on the main network, with blocks before it proved from the pinned
 * hash of every 2016th block (core PinnedHistory, issue #2); trusted headers on test networks.
 */
export function headerSourceFor(get: Get, onProgress?: (done: number, total: number) => void): HeaderSource {
  return NETWORK === 'mainnet'
    ? new PinnedHistory(new EsploraHeaders(get, onProgress), CHECKPOINT.height, MAINNET_EPOCH_HASHES, esploraHeaderRange(get))
    : new EsploraTrustedHeaders(get);
}

/** Esplora as a core ChainSource. It holds no receipts or links, and never claims completeness. */
export function esploraSource(get: Get, headers: HeaderSource): ChainSource {
  return {
    headers,
    async transaction(txid) {
      if (!/^[0-9a-f]{64}$/.test(txid)) return null;
      try {
        const hex = String(await get('/tx/' + txid + '/hex', true)).trim();
        let inclusion;
        try {
          const p = await get('/tx/' + txid + '/merkle-proof');
          inclusion = { height: p.block_height, pos: p.pos, branch: p.merkle };
        } catch { inclusion = undefined; }
        return { hex, inclusion };
      } catch { return null; }
    },
    async proof() { return null; },
    async receiptsFor() { return { receipts: [], complete: false }; },
    async linksFor() { return []; },
  };
}

export type ReceiptResult = {
  ok: boolean;
  reason?: string;
  vout?: number;
  /** The receipt's stamp digest: what its timestamp starts from and what the registry records (core stampDigest). */
  digest?: string;
  /** The receipt's fingerprint (core receiptDigest): two-hash for v5, equal to digest for older receipts. */
  fingerprint?: string;
  anchor: { state: 'none' | 'confirmed' | 'shallow' | 'unchecked' | 'failed'; height?: number; reason?: string };
};

/** Signatures (core INV 5) and, if attached, the timestamp checked against validated headers (INV 6 to 9). */
export async function verifyReceipt(receipt: Receipt, txHex: string, headers: HeaderSource): Promise<ReceiptResult> {
  try {
    const sig = verifyReceiptSignatures(receipt, txHex, NETWORK);
    if (!sig.ok) return { ok: false, reason: sig.reason, anchor: { state: 'none' } };
    const base = { ok: true, vout: receipt.claim.vout, digest: stampDigest(sig.digest), fingerprint: sig.digest };
    if (!receipt.anchor) return { ...base, anchor: { state: 'none' } };
    try {
      const a = await verifyAnchor(receipt, headers, POLICY.minAnchorDepth);
      if (a.ok) return { ...base, anchor: { state: 'confirmed', height: a.height } };
      if (a.unchecked !== null) return { ...base, anchor: { state: 'unchecked', height: a.unchecked, reason: a.reason } };
      // Only a timestamp the core rejected for depth alone can show as "shallow"; a structurally
      // rejected one (another receipt, bad encoding, unsupported) is shown as failed.
      if (a.reason !== 'Timestamp does not reach a confirmed block') return { ...base, anchor: { state: 'failed', reason: a.reason } };
      // A Bitcoin attestation exists but is not yet buried deeply enough.
      const tip = await headers.tipHeight();
      const shallow = bitcoinAttestations(Uint8Array.from(atob(receipt.anchor.proof), c => c.charCodeAt(0)), fromHex(base.digest))
        .filter(x => tip - x.height + 1 < POLICY.minAnchorDepth);
      for (const x of shallow) {
        const root = await headers.merkleRootAt(x.height);
        if (!root || x.message.length !== 32 || toHex(root) !== toHex(x.message)) return { ...base, anchor: { state: 'failed', reason: 'Timestamp does not match block ' + x.height } };
      }
      if (shallow.length) return { ...base, anchor: { state: 'shallow', height: Math.min(...shallow.map(x => x.height)) } };
      return { ...base, anchor: { state: 'failed', reason: a.reason } };
    } catch {
      return { ...base, anchor: { state: 'unchecked', reason: 'Block headers could not be checked' } };
    }
  } catch {
    return { ok: false, reason: 'Receipt could not be checked', anchor: { state: 'none' } };
  }
}

/** Every output of the bundle's transaction that receives Q-Proof value, checked by the core (INV 13 to 16). */
export async function verifyBundle(bundle: CustodyBundle, txid: string, get: Get, headers: HeaderSource) {
  try {
    const outs = (bundle?.link?.transfer?.outputs ?? []).filter((o: any) => Number(o?.qproof_sats) > 0).slice(0, 256);
    if (bundle?.link?.transfer?.txid !== txid) return [{ vout: -1, report: { verdict: 'invalid' as const, reason: 'This custody proof belongs to a different transaction', roots: [], as_of_height: null, depth: 0 } }];
    const source = bundleSource(bundle, esploraSource(get, headers));
    const results = [];
    // Option A: the cutoff is the viewer's own Q-Day setting or this
    // browser's validated tip, so the explorer can say "standing", as of now, like a wallet.
    const policy = await policyAsOf(NETWORK, headers, QDAY);
    for (const o of outs) results.push({ vout: o.vout as number, report: await verifyCustody(bundle.link, source, policy, { txid, vout: o.vout }) });
    return results;
  } catch {
    return [{ vout: -1, report: { verdict: 'invalid' as const, reason: 'Custody proof could not be checked', roots: [], as_of_height: null, depth: 0 } }];
  }
}

/** Ledger head signature (core), checked against the pinned registry key when one is set. */
export function verifyHead(head: any, signature: string, publicKey: string): boolean {
  try {
    const id = PINNED_REGISTRY_ID || keyId(publicKey);
    return coreVerifyHead(head, signature, publicKey, id);
  } catch { return false; }
}
export const registryPinned = () => PINNED_REGISTRY_ID !== '';
