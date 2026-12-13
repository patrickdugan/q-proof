/**
 * Checking what the Q-Proof registry says, so the apps and the explorer need not trust it.
 *
 * The registry is an untrusted record-keeper for fingerprints only: it is sent the
 * SHA-256 digest of a receipt or custody proof, never the proof, so it never sees an owner's Bitcoin public
 * key. It keeps an append-only ledger of record events in signed heads:
 * each head commits to a batch of events by a Merkle root (SHA-384, leaf prefix 0x00, node prefix 0x01)
 * and is signed with the registry's ML-DSA-65 key held in AWS KMS (KMS signs with an empty FIPS 204
 * context, so the domain is a text prefix instead).
 *
 * INV 17 (pinned registry key). verifyHead accepts a head only under the registry key whose id the
 * verifier was built with (pinnedServiceId), never under a key the registry supplies about itself
 *. Proof: the first comparison in verifyHead is keyId(publicKey) === pinnedServiceId.
 *
 * INV 18 (inclusion). verifyInclusion accepts only if the event's leaf hash, folded with the path in the
 * positions the tree shape dictates, equals the head's Merkle root, and the path has exactly the length
 * the shape needs. An odd last node is promoted, never paired with itself, so no two leaf sets share a
 * root by duplication (the CVE-2012-2459 pattern).
 *
 * INV 19 (binding to what is shown). verifyRecord accepts an event only if it is a record event whose
 * digest equals the digest the caller computed itself from the proof it holds. A
 * genuine record for one proof can therefore never be shown as evidence for another, and the record
 * says nothing about any output: what the proof claims is checked from the proof and the chain.
 */
import { canonical } from './canonical';
import { concat, fromHex, HEX64, HEX96, sha384Hex, utf8 } from './hash';
import { keyId, keyAlgorithm } from './shadow-key';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { decode64url } from './shadow-key';

export const HEAD_PREFIX = 'QPROOF/REGISTRY-HEAD/v1\n';
const SPKI_PREFIX_LEN = 22;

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
export interface RegistryEvent { kind: 'record'; sequence: number; digest: string; received_at: string }

export const leafHash = (event: unknown) => sha384Hex(concat(Uint8Array.of(0), utf8(canonical(event))));
const nodeHash = (l: string, r: string) => sha384Hex(concat(Uint8Array.of(1), fromHex(l), fromHex(r)));
export const headHash = (head: RegistryHead) => sha384Hex(utf8(canonical(head)));

/** INV 17. Never throws. */
export function verifyHead(head: RegistryHead, signature: string, publicKey: string, pinnedServiceId: string): boolean {
  try {
    if (keyId(publicKey) !== pinnedServiceId) return false;
    if (keyAlgorithm(publicKey) !== 'ML-DSA-65') return false; // the registry key is ML-DSA-65 (AWS KMS)
    if (head.format !== 'qproof-registry-head-v1' || head.service_id !== pinnedServiceId) return false;
    if (!Number.isSafeInteger(head.event_count) || head.event_count < 1 || head.event_count > 256 ||
      !Number.isSafeInteger(head.first_sequence) || head.last_sequence - head.first_sequence + 1 !== head.event_count) return false;
    if (!HEX96.test(head.merkle_root)) return false;
    const raw = decode64url(publicKey).subarray(SPKI_PREFIX_LEN);
    return ml_dsa65.verify(decode64url(signature), utf8(HEAD_PREFIX + canonical(head)), raw);
  } catch {
    return false;
  }
}

/** INV 18. Never throws. */
export function verifyInclusion(event: RegistryEvent, index: number, path: Step[], head: RegistryHead): boolean {
  try {
    const count = head.event_count;
    if (!Number.isSafeInteger(index) || index < 0 || index >= count || event.sequence !== head.first_sequence + index) return false;
    let node = leafHash(event);
    let i = index, width = count, used = 0;
    while (width > 1) {
      const isRight = i % 2 === 1;
      if (isRight || i + 1 < width) {
        const step = path[used++];
        if (!step || !HEX96.test(step.hash) || step.side !== (isRight ? 'left' : 'right')) return false;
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

/**
 * INV 17 to INV 19 together: a signed head, the event included under it, and the event about exactly the
 * record the caller shows. Returns false on any mismatch.
 */
export function verifyRecord(
  proof: { head: RegistryHead; signature: string; public_key: string; event: RegistryEvent; index: number; path: Step[] },
  pinnedServiceId: string,
  expectDigest: string,
): boolean {
  const e = proof?.event;
  if (!e || e.kind !== 'record' || e.digest !== expectDigest || !HEX64.test(expectDigest)) return false;
  return verifyHead(proof.head, proof.signature, proof.public_key, pinnedServiceId) && verifyInclusion(e, proof.index, proof.path, proof.head);
}
