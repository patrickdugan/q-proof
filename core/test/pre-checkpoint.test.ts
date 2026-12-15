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
