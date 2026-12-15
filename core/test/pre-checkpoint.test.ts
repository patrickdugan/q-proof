// Issue #2: a coin confirmed before the verifier's first validated block (its checkpoint) must still be able to stand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { custodyDigest, verifyCustody, type ChainSource, type Proof } from '../src/index';
import { FakeChain, fund, makeReceipt, policy, publishAndStamp, shadow, spend } from './fixtures';

/** The same chain, seen by a verifier whose block record starts at `base` (as ValidatedHeaderChain does at its checkpoint). */
function fromCheckpoint(c: FakeChain, base: number): ChainSource {
  return Object.assign(Object.create(Object.getPrototypeOf(c)), c, {
    headers: { kind: 'trusted' as const, merkleRootAt: async (h: number) => (h < base ? null : c.roots.get(h) ?? null), tipHeight: async () => c.tip },
  });
}

async function oldCoin() {
  const c = new FakeChain();
  const out = fund(c, 7, 50_000);
  c.mine(20); // the coin confirms in block 0; the checkpoint below is block 10
  const r = await publishAndStamp(c, makeReceipt(out, 31));
  const proofB: Proof = { type: 'B', receipt: r };
  return { c, out, proofB };
}

test('pre-checkpoint coin: a confirmed Q-Proof spend gives standing', async () => {
  const { c, out, proofB } = await oldCoin();
  const s1 = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [49_000], 31, [shadow(32).key_id]);
  c.mine(6);
  c.proofs.set(custodyDigest(s1.link), { type: 'C', link: s1.link });
  const v = fromCheckpoint(c, 10);
  const rep = await verifyCustody(s1.link, v, policy(c.tip), { txid: s1.txid, vout: 0, recipient_key_id: shadow(32).key_id });
  assert.equal(rep.verdict, 'standing', rep.reason);
  assert.equal(rep.output?.standing_sats, 49_000);
});

test('pre-checkpoint coin: an unconfirmed spend still waits', async () => {
  const { c, out, proofB } = await oldCoin();
  const s1 = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [49_000], 31, [shadow(32).key_id]);
  const rep = await verifyCustody(s1.link, fromCheckpoint(c, 10), policy(c.tip), { txid: s1.txid, vout: 0, recipient_key_id: shadow(32).key_id });
  assert.notEqual(rep.verdict, 'standing');
});

test('pre-checkpoint coin: a transaction body that does not hash to the spent txid is refused', async () => {
  const { c, out, proofB } = await oldCoin();
  const s1 = spend(c, [{ txid: out.txid, vout: 0, value: 50_000, qproof_sats: 50_000, proof: proofB }], [49_000], 31, [shadow(32).key_id]);
  c.mine(6);
  c.proofs.set(custodyDigest(s1.link), { type: 'C', link: s1.link });
  const forged = fund(new FakeChain(), 7, 50_000, 'mainnet', 3); // same key and value, another transaction
  c.txs.set(out.txid, { hex: forged.hex }); // the source serves the wrong body for the old txid
  const rep = await verifyCustody(s1.link, fromCheckpoint(c, 10), policy(c.tip), { txid: s1.txid, vout: 0, recipient_key_id: shadow(32).key_id });
  assert.notEqual(rep.verdict, 'standing');
});

// ---- PinnedHistory: blocks before the checkpoint, proved from pinned hashes (INV 24) ----
import { createHash } from 'node:crypto';
import { EPOCH, EPOCH_HASHES_SHA256, MAINNET_EPOCH_HASHES, PinnedHistory, ValidatedHeaderChain } from '../src/index';

const dsha = (b: Buffer) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest();
/** A synthetic header chain of n 80-byte headers, each naming the hash of the one before. */
function synthetic(n: number) {
  const headers: Buffer[] = [];
  let prev = Buffer.alloc(32);
  for (let i = 0; i < n; i++) {
    const h = Buffer.alloc(80);
    h.writeUInt32LE(1, 0); prev.copy(h, 4);
    createHash('sha256').update('merkle ' + i).digest().copy(h, 36);
    h.writeUInt32LE(i, 68);
    headers.push(h);
    prev = dsha(h);
  }
  const hashOf = (i: number) => Buffer.from(dsha(headers[i])).reverse().toString('hex');
  return { headers, hashOf };
}
const BASE = 2 * EPOCH;
const { headers, hashOf } = synthetic(BASE + 1);
const pinned = [0, EPOCH, BASE].map(hashOf);
const inner = { kind: 'validated' as const, merkleRootAt: async (h: number) => (h >= BASE ? Uint8Array.of(9) : null), tipHeight: async () => BASE + 5 };
const honest = async (start: number, count: number) => headers.slice(start, start + count).map(h => h.toString('hex'));

test('PinnedHistory proves an older block from the headers up to the next pinned hash', async () => {
  const p = new PinnedHistory(inner, BASE, pinned, honest);
  assert.deepEqual(Buffer.from((await p.merkleRootAt(10))!), headers[10].subarray(36, 68));
  assert.deepEqual(Buffer.from((await p.merkleRootAt(EPOCH + 7))!), headers[EPOCH + 7].subarray(36, 68));
  assert.deepEqual(await p.merkleRootAt(BASE + 1), Uint8Array.of(9)); // above: the validated chain answers
  assert.equal(await p.tipHeight(), BASE + 5);
  assert.equal(p.kind, 'validated');
});

test('PinnedHistory refuses headers that do not link to the pinned hash', async () => {
  const forged = async (start: number, count: number) => {
    const out = headers.slice(start, start + count).map(h => Buffer.from(h));
    createHash('sha256').update('forged').digest().copy(out[0], 36); // another Merkle root at the asked height
    return out.map(h => h.toString('hex'));
  };
  assert.equal(await new PinnedHistory(inner, BASE, pinned, forged).merkleRootAt(10), null);
  const short = async (start: number, count: number) => (await honest(start, count)).slice(1);
  assert.equal(await new PinnedHistory(inner, BASE, pinned, short).merkleRootAt(10), null);
  const wrongPin = [pinned[0], hashOf(EPOCH - 1), pinned[2]];
  assert.equal(await new PinnedHistory(inner, BASE, wrongPin, honest).merkleRootAt(10), null);
});

test('PinnedHistory rejects a pinned list that does not fit its checkpoint', () => {
  assert.throws(() => new PinnedHistory(inner, BASE, pinned.slice(1), honest));
  assert.throws(() => new PinnedHistory(inner, BASE + 1, pinned, honest));
});

test('the pinned main-network hashes: genesis first, the checkpoint last, fingerprint as published', () => {
  assert.equal(MAINNET_EPOCH_HASHES.length, 977_760 / EPOCH + 1);
  assert.equal(MAINNET_EPOCH_HASHES[0], '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
  assert.equal(MAINNET_EPOCH_HASHES[485], '0000000000000000000141189eb49e8b217f8e8dc9871358c4661d9f13f345cc');
  assert.equal(createHash('sha256').update(MAINNET_EPOCH_HASHES.join('\n')).digest('hex'), EPOCH_HASHES_SHA256);
  void ValidatedHeaderChain;
});
