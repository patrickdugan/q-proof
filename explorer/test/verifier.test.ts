// The explorer's verifier (src/verifier.ts) against the core's fixtures. Run with the core's tsx (npm test).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { CHECKPOINT, CHECKPOINT_HASH, EsploraHeaders, headerFromBlock, verifyBundle, verifyHead, verifyReceipt } from '../src/verifier';
import { FakeChain, fund, makeReceiptV4, makeReceiptV5, makeReceipt } from '../../core/test/fixtures';
import { receiptDigest, stampDigest } from '../../core/src/index';
import { TrustedHeaders } from '../../core/src/index';

const chain = new FakeChain();
const out = fund(chain, 3, 50_000);
const none = new TrustedHeaders(new Map(), 0);

test('EXP 2: the pinned checkpoint header rebuilds from block JSON and hashes to the pinned block', () => {
  const h = Buffer.from(CHECKPOINT.header, 'hex');
  const json = {
    version: h.readUInt32LE(0), previousblockhash: Buffer.from(h.subarray(4, 36)).reverse().toString('hex'),
    merkle_root: Buffer.from(h.subarray(36, 68)).reverse().toString('hex'), timestamp: h.readUInt32LE(68),
    bits: h.readUInt32LE(72), nonce: h.readUInt32LE(76),
  };
  assert.equal(headerFromBlock(json), CHECKPOINT.header);
  assert.equal(CHECKPOINT.height % 2016, 0);
  assert.match(CHECKPOINT_HASH, /^0{19}/);
});

test('EXP 1: v4 and v2 receipts verify through the core; every change fails with its reason', async () => {
  const v4 = await verifyReceipt(makeReceiptV4(out, 9), out.hex, none);
  assert.equal(v4.ok, true); assert.equal(v4.anchor.state, 'none'); assert.equal(v4.vout, out.vout);
  assert.equal((await verifyReceipt(makeReceipt(out, 9), out.hex, none)).ok, true);
  const bad = makeReceiptV4(out, 9); bad.claim.value_sats += 1;
  const r = await verifyReceipt(bad, out.hex, none);
  assert.equal(r.ok, false); assert.ok(r.reason && r.reason.length > 0);
  assert.equal((await verifyReceipt({} as any, out.hex, none)).ok, false, 'garbage fails closed');
});

test('EXP 1 (v5): a two-hash receipt verifies; the ledger is asked for its stamp digest', async () => {
  const r = makeReceiptV5(out, 9);
  const res = await verifyReceipt(r, out.hex, none);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.fingerprint, receiptDigest(r));
  assert.equal(res.fingerprint!.length, 128);
  assert.equal(res.digest, stampDigest(receiptDigest(r)));
  const bad = makeReceiptV5(out, 9); bad.claim.salt = 'cd'.repeat(32);
  assert.equal((await verifyReceipt(bad, out.hex, none)).ok, false);
});

test('EXP 2 and 3: a lying Esplora makes a timestamp "unchecked", never confirmed', async () => {
  const receipt = { ...makeReceiptV4(out, 9), anchor: { type: 'opentimestamps', digest: 'x', proof: 'AA==' } } as any;
  const liar = new EsploraHeaders(async (path: string) => {
    if (path === '/blocks/tip/height') return String(CHECKPOINT.height + 3);
    return [1, 2, 3].map(i => ({ height: CHECKPOINT.height + i, version: 1, timestamp: 1, bits: 0x1d00ffff, nonce: i,
      previousblockhash: '00'.repeat(32), merkle_root: '11'.repeat(32) }));
  });
  const r = await verifyReceipt(receipt, out.hex, liar);
  assert.equal(r.ok, true, 'signatures still verify');
  assert.notEqual(r.anchor.state, 'confirmed');
  await assert.rejects(liar.tipHeight(), 'headers that do not link are refused');
});

test('custody proof for another transaction is refused; garbage fails closed', async () => {
  const get = async () => { throw new Error('offline'); };
  const res = await verifyBundle({ link: { transfer: { txid: 'b'.repeat(64), outputs: [] } }, predecessors: [] } as any, 'a'.repeat(64), get, none);
  assert.equal(res[0].report.verdict, 'invalid');
  const g = await verifyBundle(null as any, 'a'.repeat(64), get, none);
  assert.equal(g[0].report.verdict, 'invalid');
});

test('ledger head: a garbage key or signature never verifies', () => {
  assert.equal(verifyHead({}, 'x', 'y'), false);
});
