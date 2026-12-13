/**
 * Bitcoin chain view through public Esplora APIs (the same source the browser explorer uses). For anything
 * that changes the ledger (recording after 6 confirmations, revoking after a reorg, checking an anchor) two
 * independent providers must agree; if they disagree or one is down, the decision waits for the next cycle.
 * This is still trust in third-party servers, as decided for now (RECEIPTS-AND-TRUST.md §5).
 */
export interface TxStatus { confirmed: boolean; block_height?: number; block_hash?: string }
/** Merkle branch from a transaction to its block, as Esplora returns it (siblings in display byte order). */
export interface MerkleProof { block_height: number; merkle: string[]; pos: number }
export interface ChainView {
  merkleProof(txid: string): Promise<MerkleProof | null>; // null: unconfirmed or unknown
  tipHeight(): Promise<number>;
  txStatus(txid: string): Promise<TxStatus | null>; // null: unknown to this provider
  txHex(txid: string): Promise<string | null>;
  blockHash(height: number): Promise<string>;
  merkleRoot(blockHash: string): Promise<string>; // display (reversed) byte order, as Esplora returns it
}

const TXID = /^[a-f0-9]{64}$/;

/** Lowest plausible tip per network, a cheap guard against a provider on the wrong chain. */
const MIN_TIP: Record<string, number> = { mainnet: 800_000, testnet4: 1, signet: 1 };

export function esplora(base: string, fetcher: typeof fetch = fetch, network = 'mainnet'): ChainView {
  const root = base.replace(/\/$/, '');
  const get = async (path: string, accept404 = false) => {
    const res = await fetcher(root + path, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (accept404 && (res.status === 404 || res.status === 400)) return null;
    if (!res.ok) throw new Error(`Chain provider returned ${res.status}`);
    const text = await res.text();
    if (text.length > 4_000_000) throw new Error('Chain provider response too large');
    return text;
  };
  return {
    async tipHeight() {
      const n = Number(await get('/blocks/tip/height'));
      if (!Number.isSafeInteger(n) || n < (MIN_TIP[network] ?? 1)) throw new Error('Implausible tip height');
      return n;
    },
    async txStatus(txid) {
      if (!TXID.test(txid)) throw new Error('Invalid txid');
      const text = await get(`/tx/${txid}/status`, true);
      if (text === null) return null;
      const s = JSON.parse(text);
      return s.confirmed
        ? { confirmed: true, block_height: Number(s.block_height), block_hash: String(s.block_hash) }
        : { confirmed: false };
    },
    async merkleProof(txid) {
      if (!TXID.test(txid)) throw new Error('Invalid txid');
      const text = await get(`/tx/${txid}/merkle-proof`, true);
      if (text === null) return null;
      const p = JSON.parse(text);
      if (!Number.isSafeInteger(p.block_height) || !Number.isSafeInteger(p.pos) || !Array.isArray(p.merkle) || p.merkle.length > 32 ||
        !p.merkle.every((h: unknown) => typeof h === 'string' && TXID.test(h))) throw new Error('Invalid merkle proof');
      return { block_height: p.block_height, merkle: p.merkle, pos: p.pos };
    },
    async txHex(txid) {
      if (!TXID.test(txid)) throw new Error('Invalid txid');
      const text = await get(`/tx/${txid}/hex`, true);
      return text && /^[a-f0-9]+$/.test(text.trim()) ? text.trim() : null;
    },
    async blockHash(height) {
      const hash = (await get(`/block-height/${height}`))!.trim();
      if (!TXID.test(hash)) throw new Error('Invalid block hash');
      return hash;
    },
    async merkleRoot(hash) {
      if (!TXID.test(hash)) throw new Error('Invalid block hash');
      const block = JSON.parse((await get(`/block/${hash}`))!);
      if (!TXID.test(block.merkle_root) || block.id !== hash) throw new Error('Invalid block');
      return block.merkle_root;
    },
  };
}

/** Both providers must give the same answer, or this throws and the caller retries later. */
export async function agree<T>(views: ChainView[], ask: (v: ChainView) => Promise<T>): Promise<T> {
  const answers = await Promise.all(views.map(ask));
  const first = JSON.stringify(answers[0]);
  if (answers.some(a => JSON.stringify(a) !== first)) throw new Error('Chain providers disagree');
  return answers[0];
}

/** The first provider that answers. Used only where the answer is verified locally (raw tx bytes vs txid). */
export async function firstAnswer<T>(views: ChainView[], ask: (v: ChainView) => Promise<T | null>): Promise<T | null> {
  for (const v of views) {
    try { const a = await ask(v); if (a !== null) return a; } catch { /* try the next provider */ }
  }
  return null;
}
