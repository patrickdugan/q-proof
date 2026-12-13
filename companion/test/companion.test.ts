import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import {
  checkBundle, checkReceipt, coinFromFunding, finishCommitment, fromQrParts, newShadowSeed, releaseBundle, seedToWords, shadowIdentity, signSpend,
  startCommitment, toQrParts, verdictText, wordsToCheck, wordsToSeed,
} from '../src/companion';
import { defaultPolicy, messageDigest, proofDigest, receiptDigest, signMessageCompact, type Proof, type Receipt } from '../../core/src/index';
import { FakeChain, fund, fundKind, publishAndStamp, seed } from '../../core/test/fixtures';

const ISSUED = '2026-12-10T12:00:00Z';
/** What a wallet's Sign Message returns for the line (BIP-137, native SegWit header 39 + recovery id). */
const walletSigns = (line: string, priv: Uint8Array) => Buffer.from(signMessageCompact(messageDigest(line), priv, 39)).toString('base64');

test('A: a shadow key round-trips through its 24 recovery words', () => {
  const s = newShadowSeed();
  const words = seedToWords(s);
  assert.equal(words.length, 24);
  assert.deepEqual(wordsToSeed(words.join('  ').toUpperCase()), s);
  assert.throws(() => wordsToSeed(words.slice(0, 23)), /24 valid/);
  assert.throws(() => newShadowSeed(() => new Uint8Array(32)), /random source/);
  assert.equal(new Set(wordsToCheck()).size, 3);
});

for (const network of ['signet', 'mainnet'] as const) {
  test('B: commit a coin with any wallet\'s Sign Message, no Bitcoin key in the app (' + network + ')', () => {
    const chain = new FakeChain();
    const out = fund(chain, 7, 50_000, network);
    chain.mine();
    const coin = coinFromFunding(out.hex, 0, network);
    assert.equal(coin.address, out.payment.address);
    const p = startCommitment(coin, seed(41), ISSUED);
    assert.match(p.line, /^Q-Proof v5 [0-9a-f]{128}$/);
    const r = finishCommitment(p, walletSigns(p.line, out.priv), seed(41));
    assert.equal(r.claim.qproof_key, shadowIdentity(seed(41)).public_key);
    // A signature by another key, or for another line, is refused.
    assert.throws(() => finishCommitment(p, walletSigns(p.line, seed(8)), seed(41)), /not from this coin/);
    assert.throws(() => finishCommitment(p, walletSigns(p.line + 'x', out.priv), seed(41)), /not from this coin/);
    assert.throws(() => finishCommitment(p, walletSigns(p.line, out.priv), seed(42)), /shadow key changed/);
  });
}

test('B: refuses outputs that are not single-key', () => {
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(3), 0);
  tx.addOutput(bitcoin.payments.p2wsh({ redeem: bitcoin.payments.p2ms({ m: 1, pubkeys: [Buffer.alloc(33, 2)] }) }).output!, 1000n);
  assert.throws(() => coinFromFunding(tx.toHex(), 0, 'mainnet'), /single-key/);
});

for (const [kind, header] of [['p2pkh', 31], ['p2pkh-uncompressed', 27], ['p2sh-p2wpkh', 35], ['p2sh-p2wpkh', 31]] as const) {
  test('B: commit a ' + kind + ' coin with Sign Message (header ' + header + ')', () => {
    const chain = new FakeChain();
    const out = fundKind(chain, 9, 40_000, kind, 'signet');
    chain.mine();
    const coin = coinFromFunding(out.hex, 0, 'signet');
    assert.equal(coin.address, out.payment.address);
    const p = startCommitment(coin, seed(43), ISSUED);
    const sig = Buffer.from(signMessageCompact(messageDigest(p.line), out.priv, header)).toString('base64');
    const r = finishCommitment(p, sig, seed(43));
    assert.equal(r.claim.address, out.payment.address);
    assert.throws(() => finishCommitment(p, Buffer.from(signMessageCompact(messageDigest(p.line), seed(8), header)).toString('base64'), seed(43)), /not from this coin/);
  });
}

test('B: a P2SH coin that wraps a multisig cannot be committed with one key', () => {
  const chain = new FakeChain();
  const out = fundKind(chain, 10, 40_000, 'p2sh-multisig', 'signet');
  chain.mine();
  const p = startCommitment(coinFromFunding(out.hex, 0, 'signet'), seed(44), ISSUED);
  for (const h of [31, 35]) assert.throws(() => finishCommitment(p, Buffer.from(signMessageCompact(messageDigest(p.line), out.priv, h)).toString('base64'), seed(44)));
});

test('C and D: commit, timestamp, pay on; the payee sees standing', async () => {
  const network = 'signet';
  const chain = new FakeChain();
  const out = fund(chain, 7, 50_000, network);
  chain.mine();
  const p = startCommitment(coinFromFunding(out.hex, 0, network), seed(41), ISSUED);
  let r: Receipt = finishCommitment(p, walletSigns(p.line, out.priv), seed(41));
  r = await publishAndStamp(chain, r);

  const policy = { ...defaultPolicy(network), cutoffHeight: chain.tip + 100 };
  const view = await checkReceipt(r, out.hex, network, chain.headers, policy);
  assert.equal(view.ok && view.anchor, 'confirmed');

  // The user pays 30k to a payee whose payment request named shadow key 42, change back to 41.
  const spend = new bitcoin.Transaction();
  spend.addInput(Buffer.from(out.txid, 'hex').reverse(), 0);
  spend.addOutput(bitcoin.payments.p2wpkh({ pubkey: Buffer.alloc(33, 2), network: bitcoin.networks.testnet }).output!, 30_000n);
  spend.addOutput(out.payment.output!, 19_000n);
  chain.addTx(spend);
  chain.mine(6);
  const receiptProof: Proof = { type: 'B', receipt: r };
  const payee = shadowIdentity(seed(42)).key_id;
  const signed = signSpend(
    spend.toHex(), seed(41), network,
    [{ txid: out.txid, vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: receiptProof }],
    vout => (vout === 0 ? payee : shadowIdentity(seed(41)).key_id), () => null, ISSUED,
  )!;
  // A held proof for another coin, or for another key, is refused before anything is signed.
  assert.throws(() => signSpend(spend.toHex(), seed(41), network,
    [{ txid: out.txid, vout: 1, value_sats: 50_000, qproof_sats: 50_000, proof: receiptProof }], () => null, () => null, ISSUED), /not for its coin/);
  assert.throws(() => signSpend(spend.toHex(), seed(43), network,
    [{ txid: out.txid, vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: receiptProof }], () => null, () => null, ISSUED), /not for this key/);
  // A main-network bundle is never released on headers this device did not validate.
  const mainnetSigned = { private: { ...signed.private, link: { ...signed.private.link, transfer: { ...signed.private.link.transfer, network: 'mainnet' as const } } } };
  await assert.rejects(releaseBundle(mainnetSigned, (await chain.transaction(spend.getId()))!, chain.headers), /validated block headers/);
  // The bundle (whose receipt reveals the coin's public key) is released only once the spend is confirmed.
  await assert.rejects(releaseBundle(signed, { hex: spend.toHex() }, chain.headers), /after the payment is confirmed/);
  const bundle = await releaseBundle(signed, (await chain.transaction(spend.getId()))!, chain.headers);
  assert.deepEqual(bundle.predecessors.map(proofDigest), [receiptDigest(r)]);
  chain.proofs.set(proofDigest({ type: 'C', link: bundle.link }), { type: 'C', link: bundle.link });

  // It travels by QR codes, in any order.
  const parts = toQrParts(JSON.stringify(bundle), 600);
  assert.ok(parts.length > 1);
  assert.equal(fromQrParts(parts.slice(1)), null);
  const received = JSON.parse(fromQrParts([...parts].reverse())!);

  const report = await checkBundle(received, 0, chain, policy, payee);
  assert.equal(report.verdict, 'standing', verdictText(report));
  // INV 23: with the payee's own scripts, the grant counts only for an output paying one of them.
  const paid = Buffer.from(spend.outs[0].script).toString('hex');
  assert.equal((await checkBundle(received, 0, chain, policy, payee, [paid])).verdict, 'standing');
  assert.equal((await checkBundle(received, 0, chain, policy, payee, [Buffer.from(out.payment.output!).toString('hex')])).verdict, 'invalid');
  assert.equal(report.output?.standing_sats, 30_000);

  // A tampered bundle does not check.
  const bad = JSON.parse(JSON.stringify(received));
  bad.link.transfer.outputs[0].qproof_sats = 50_000;
  assert.equal((await checkBundle(bad, 0, chain, policy)).verdict, 'invalid');
});

test('QR transport detects a misread part', () => {
  const parts = toQrParts('x'.repeat(2000), 500);
  const broken = parts.map((p, i) => (i === 1 ? p.slice(0, -2) + 'AA' : p));
  assert.throws(() => fromQrParts(broken), /misread/);
});

test('QR parts survive text whose base64 contains slashes; bad headers and conflicting duplicates are refused', () => {
  const text = '???>>>'.repeat(200); // standard base64 of this is full of '/' and '+'
  const parts = toQrParts(text, 100);
  assert.equal(fromQrParts([...parts].reverse()), text);
  assert.throws(() => fromQrParts([parts[0].replace('/1/', '/0/')]), /Not a Q-Proof/);
  const dup = parts[0].slice(0, -2) + (parts[0].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => fromQrParts([parts[0], dup]), /misread/);
});
