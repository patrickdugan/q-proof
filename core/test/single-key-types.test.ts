/**
 * INV 5 for the single-key output types beyond P2WPKH: P2PKH (compressed and uncompressed keys) and
 * P2SH-wrapped P2WPKH, signed with a wallet's Sign Message. Other types (multisig behind P2SH, Taproot) are refused,
 * and a header that names the wrong address type is refused even when the key matches.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { bindingText, messageDigest, receiptContext, rootStanding, shadowSign, signMessageCompact, verifyReceiptSignatures, verifyCustody, receiptDigest } from '../src/index';
import { FakeChain, TEST_ALG, fundKind, makeReceiptV5, policy, publishAndStamp, seed, spend, type OutKind } from './fixtures';

const NOW = 1_000;

/** A v5 receipt re-signed with the given header (the shadow signature covers the Bitcoin signature). */
function withHeader(r: ReturnType<typeof makeReceiptV5>, priv: Uint8Array, header: number, mlSeed: number) {
  const bitcoin_signature = Buffer.from(signMessageCompact(messageDigest(bindingText(r.claim)), priv, header)).toString('base64');
  return { ...r, bitcoin_signature, qproof_signature: shadowSign(seed(mlSeed), { claim: r.claim, bitcoin_signature }, receiptContext(r.claim), TEST_ALG) };
}

const ACCEPT: [OutKind, number[], number[]][] = [
  // kind, headers accepted, headers refused
  // Base headers: signMessageCompact adds the recovery id (0 or 1).
  ['p2pkh', [31], [27, 35, 39]],
  ['p2pkh-uncompressed', [27], [31, 35, 39]],
  ['p2sh-p2wpkh', [31, 35], [27, 39]],
];

for (const network of ['mainnet', 'signet'] as const) {
  for (const [kind, ok, bad] of ACCEPT) {
    test(`INV 5 (${network}, ${kind}): Sign Message receipts verify with the right headers only`, () => {
      const c = new FakeChain();
      const out = fundKind(c, 11, 90_000, kind, network);
      const base = makeReceiptV5(out as any, 51, network, undefined, ok[0]);
      for (const h of ok) {
        const r = withHeader(base, out.priv, h, 51);
        const v = verifyReceiptSignatures(r, out.hex, network);
        assert.equal(v.ok, true, `${kind} header ${h}: ${v.ok ? '' : v.reason}`);
      }
      for (const h of bad) {
        // The recovery id may give a different key with a different header, so only the outcome is asserted.
        assert.equal(verifyReceiptSignatures(withHeader(base, out.priv, h, 51), out.hex, network).ok, false, `${kind} header ${h} must fail`);
      }
      // Another key's signature, a changed address or value, all fail.
      const other = withHeader(base, seed(12), ok[0], 51);
      assert.equal(verifyReceiptSignatures(other, out.hex, network).ok, false, 'another key');
      const moved = structuredClone(base); moved.claim.value_sats += 1;
      assert.equal(verifyReceiptSignatures(moved, out.hex, network).ok, false, 'value');
    });
  }
}

for (const kind of ['p2sh-multisig', 'p2tr'] as OutKind[]) {
  test(`INV 5: ${kind} outputs are refused, even with the owner's own key`, () => {
    const c = new FakeChain();
    const out = fundKind(c, 13, 50_000, kind);
    for (const h of [27, 31, 35, 39]) {
      const r = withHeader(makeReceiptV5(out as any, 52, 'mainnet', undefined, 31), out.priv, h, 52);
      const v = verifyReceiptSignatures(r, out.hex, 'mainnet');
      assert.equal(v.ok, false, `${kind} header ${h}`);
    }
  });
}

test('A P2PKH coin gains standing and passes its custody on, like a P2WPKH coin', async () => {
  const c = new FakeChain();
  c.mine(20);
  const out = fundKind(c, 14, 80_000, 'p2pkh');
  c.mine(6);
  const r = await publishAndStamp(c, makeReceiptV5(out as any, 53, 'mainnet', undefined, 31));
  const set = await c.receiptsFor(out.txid, 0);
  assert.equal((await rootStanding(r, out.hex, c.fundingHeight(out.txid), set, c.headers, policy(NOW))).status, 'standing');
  const s1 = spend(c, [{ txid: out.txid, vout: 0, value: 80_000, qproof_sats: 80_000, proof: { type: 'B', receipt: r } }], [79_000], 53, [null]);
  c.mine(7);
  const v = await verifyCustody(s1.link, c, policy(NOW), { txid: s1.txid, vout: 0 });
  assert.notEqual(v.verdict, 'invalid', JSON.stringify(v));
  assert.ok(receiptDigest(r).length === 128);
});
