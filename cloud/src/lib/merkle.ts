/**
 * Ledger Merkle tree, identical to the provenance service's header version 2 (RECEIPTS-AND-TRUST.md §7):
 * leaf = SHA-384(0x00 || canonical(event)), node = SHA-384(0x01 || left || right), an odd last node is promoted
 * unchanged (never paired with itself).
 */
import { sha384 } from '@noble/hashes/sha512';
import { canonical } from '../vendor/qproof/crypto';

export type Step = { side: 'left' | 'right'; hash: string };
const h = (b: Uint8Array) => Buffer.from(sha384(b)).toString('hex');
export const leafHash = (event: unknown) => h(Buffer.concat([Buffer.from([0]), Buffer.from(canonical(event), 'utf8')]));
const nodeHash = (l: string, r: string) => h(Buffer.concat([Buffer.from([1]), Buffer.from(l, 'hex'), Buffer.from(r, 'hex')]));

export function merkleRoot(leaves: string[]): string {
  if (leaves.length === 0) throw new Error('Empty tree');
  let level = leaves;
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? nodeHash(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

export function inclusionProof(leaves: string[], index: number): Step[] {
  const path: Step[] = [];
  let level = leaves;
  let i = index;
  while (level.length > 1) {
    const sibling = i % 2 ? i - 1 : i + 1;
    if (sibling < level.length) path.push({ side: i % 2 ? 'left' : 'right', hash: level[sibling] });
    const next: string[] = [];
    for (let j = 0; j < level.length; j += 2) next.push(j + 1 < level.length ? nodeHash(level[j], level[j + 1]) : level[j]);
    level = next;
    i = Math.floor(i / 2);
  }
  return path;
}

/** Verifies a proof, requiring each step to sit exactly where the tree shape puts it. */
export function verifyInclusion(leaf: string, index: number, count: number, path: Step[], root: string): boolean {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 0 || index >= count) return false;
  let node = leaf;
  let i = index;
  let width = count;
  let used = 0;
  while (width > 1) {
    const isRight = i % 2 === 1;
    const hasSibling = isRight || i + 1 < width;
    if (hasSibling) {
      const step = path[used++];
      if (!step || !/^[a-f0-9]{96}$/.test(step.hash) || step.side !== (isRight ? 'left' : 'right')) return false;
      node = isRight ? nodeHash(step.hash, node) : nodeHash(node, step.hash);
    }
    i = Math.floor(i / 2);
    width = Math.ceil(width / 2);
  }
  return used === path.length && node === root;
}
