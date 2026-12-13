/**
 * Checks what the Q-Proof registry returns, so the app and the browser explorer do not have to trust it:
 * the ledger head must be signed by the pinned registry key (ML-DSA-65 via AWS KMS, which signs with an empty
 * context, so the domain is a text prefix), and the record event must be included under that head's Merkle root.
 * Shared by the app and the explorer bundle; keep it free of React Native imports.
 */
import { Buffer } from 'buffer';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { sha384 } from '@noble/hashes/sha512';
import { canonical, decode64, keyId } from './crypto';

export const HEAD_PREFIX = 'QPROOF/REGISTRY-HEAD/v1\n';
const SPKI_PREFIX = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

export interface RegistryHead {
  format: 'qproof-registry-head-v1';
  service_id: string;
  height: number;
  previous_hash: string | null;
  first_sequence: number;
  last_sequence: number;
  event_count: number;
  merkle_root: string;
  sealed_at: string;
}
export type Step = { side: 'left' | 'right'; hash: string };
export interface RegistryEvent { kind: 'record' | 'revocation'; sequence: number; digest: string; txid: string; vout: number; [k: string]: unknown }

const h384 = (b: Uint8Array) => Buffer.from(sha384(b)).toString('hex');
export const leafHash = (event: unknown) => h384(Buffer.concat([Buffer.from([0]), Buffer.from(canonical(event), 'utf8')]));
const nodeHash = (l: string, r: string) => h384(Buffer.concat([Buffer.from([1]), Buffer.from(l, 'hex'), Buffer.from(r, 'hex')]));
export const headHash = (head: RegistryHead) => h384(Buffer.from(canonical(head), 'utf8'));

export function verifyHead(head: RegistryHead, signature: string, publicKey: string): boolean {
  try {
    const der = Buffer.from(decode64(publicKey));
    // Buffer.from: under Hermes, subarray can return a plain Uint8Array with no equals.
    if (der.length !== 1974 || !Buffer.from(der.subarray(0, 22)).equals(SPKI_PREFIX)) return false;
    if (head.format !== 'qproof-registry-head-v1' || head.service_id !== keyId(publicKey)) return false;
    if (!Number.isSafeInteger(head.event_count) || head.event_count < 1 || head.event_count > 256 ||
      head.last_sequence - head.first_sequence + 1 !== head.event_count) return false;
    return ml_dsa65.verify(decode64(signature), Buffer.from(HEAD_PREFIX + canonical(head), 'utf8'), der.subarray(22));
  } catch {
    return false;
  }
}

/** Each step must sit exactly where the tree shape puts it; an odd last node is promoted, never self-paired. */
export function verifyInclusion(event: RegistryEvent, index: number, path: Step[], head: RegistryHead): boolean {
  try {
    const count = head.event_count;
    if (!Number.isSafeInteger(index) || index < 0 || index >= count || event.sequence !== head.first_sequence + index) return false;
    let node = leafHash(event);
    let i = index;
    let width = count;
    let used = 0;
    while (width > 1) {
      const isRight = i % 2 === 1;
      if (isRight || i + 1 < width) {
        const step = path[used++];
        if (!step || !/^[a-f0-9]{96}$/.test(step.hash) || step.side !== (isRight ? 'left' : 'right')) return false;
        node = isRight ? nodeHash(step.hash, node) : nodeHash(node, step.hash);
      }
      i = Math.floor(i / 2);
      width = Math.ceil(width / 2);
    }
    return used === path.length && node === head.merkle_root;
  } catch {
    return false;
  }
}
