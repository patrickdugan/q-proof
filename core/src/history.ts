/**
 * Blocks before the checkpoint (issue #2).
 *
 * A ValidatedHeaderChain starts at its pinned checkpoint, so on its own it holds no Merkle root for an older block,
 * and a coin confirmed before the checkpoint could never be shown as confirmed. PinnedHistory adds those blocks
 * without trusting the source that serves them: the hash of every block whose height is a multiple of 2016 below the
 * checkpoint is pinned (EPOCH_HASHES), and an older block is accepted only with the raw headers from it up to the next
 * pinned block, each naming the hash of the one before it (INV 24). A header's hash fixes every byte of the header,
 * including the previous block's hash, so a pinned hash fixes, one by one, every header before it.
 *
 * Above the checkpoint every question goes to the wrapped chain unchanged.
 */
import { bytesEqual, fromHex, sha256, toHex } from './hash';
import type { HeaderSource } from './headers';

export const EPOCH = 2016;
const sha256d = (b: Uint8Array) => sha256(sha256(b));
const display = (hash: Uint8Array) => toHex(Uint8Array.from(hash).reverse());

/** Raw headers (hex, 80 bytes each) for heights start .. start + count - 1, in order. */
export type FetchHeaders = (start: number, count: number) => Promise<string[]>;

export class PinnedHistory implements HeaderSource {
  readonly kind: HeaderSource['kind'];
  /** Merkle roots of the older blocks proved so far, by height. */
  private roots = new Map<number, Uint8Array>();
  private pending = new Map<number, Promise<void>>();

  /**
   * @param chain   the validated chain from the checkpoint
   * @param base    the checkpoint height: EPOCH_HASHES.length - 1 periods, so base = (hashes.length - 1) * 2016
   * @param hashes  display-order block hashes at heights 0, 2016, 4032, ..., base (the last is the checkpoint's own)
   * @param fetch   raw headers from any source; nothing it serves is believed until it links to a pinned hash
   */
  constructor(private chain: HeaderSource, private base: number, private hashes: readonly string[], private fetch: FetchHeaders) {
    if (!Number.isSafeInteger(base) || base % EPOCH !== 0 || hashes.length !== base / EPOCH + 1) throw new Error('Pinned history does not match its checkpoint');
    if (!hashes.every(h => /^[0-9a-f]{64}$/.test(h))) throw new Error('Bad pinned hash');
    this.kind = chain.kind;
  }

  async tipHeight(): Promise<number> { return this.chain.tipHeight(); }

  async merkleRootAt(height: number): Promise<Uint8Array | null> {
    if (!Number.isSafeInteger(height) || height < 0) return null;
    if (height >= this.base) return this.chain.merkleRootAt(height);
    if (!this.roots.has(height)) {
      try { await this.prove(height); } catch { return null; }
    }
    return this.roots.get(height) ?? null;
  }

  /** Proves `height` from the headers up to the next pinned block (INV 24). */
  private prove(height: number): Promise<void> {
    const end = (Math.floor(height / EPOCH) + 1) * EPOCH; // the next pinned height (the checkpoint at most)
    let p = this.pending.get(height);
    if (!p) {
      p = (async () => {
        const raw = await this.fetch(height, end - height + 1);
        if (!Array.isArray(raw) || raw.length !== end - height + 1) throw new Error('Wrong number of headers');
        const headers = raw.map(hx => {
          const h = typeof hx === 'string' ? fromHex(hx) : new Uint8Array();
          if (h.length !== 80) throw new Error('Header must be 80 bytes');
          return h;
        });
        // Walk back from the pinned hash: each header must hash to the value the next one names.
        let want = this.hashes[end / EPOCH];
        const proved: [number, Uint8Array][] = [];
        for (let i = headers.length - 1; i >= 0; i--) {
          const hash = sha256d(headers[i]);
          if (display(hash) !== want) throw new Error('Header ' + (height + i) + ' does not link to the pinned history');
          if (i === 0 && height % EPOCH === 0 && !bytesEqual(hash, Uint8Array.from(fromHex(this.hashes[height / EPOCH])).reverse()))
            throw new Error('Header ' + height + ' is not the pinned block');
          proved.push([height + i, headers[i].subarray(36, 68)]);
          want = display(headers[i].subarray(4, 36));
        }
        for (const [h, root] of proved) if (h < this.base) this.roots.set(h, Uint8Array.from(root));
      })().finally(() => this.pending.delete(height));
      this.pending.set(height, p);
    }
    return p;
  }
}
