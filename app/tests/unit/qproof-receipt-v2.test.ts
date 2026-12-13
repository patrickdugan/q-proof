import { createHash } from 'crypto';
import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { signMainnetBinding } from '../helpers/qproof-legacy-sign';
import { canonical, identity, sign } from '../../blue_modules/qproof/crypto';
import {
  binding, earlierReceipt, issuedNow, receiptDigest, RECEIPT_CONTEXT, verifyMainnetReceipt,
  type MainnetClaim, type MainnetReceipt,
} from '../../blue_modules/qproof/mainnet-receipt';
import vectors from './vectors/canonical-json.json';

async function fixture(seedByte = 31, issued = '2026-12-07T20:00:00Z') {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(83));
  const receiving = wallet._getExternalAddressByIndex(0);
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32), 0xffffffff);
  tx.addOutput(address.toOutputScript(receiving), 7216n);
  const seed = new Uint8Array(32).fill(seedByte);
  const claim: MainnetClaim = { format: 'qproof-mainnet-output-v2', network: 'mainnet', txid: tx.getId(), vout: 0,
    address: receiving, value_sats: 7216, qproof_key: identity(seed).public_key, issued_at: issued };
  const bitcoin_signature = signMainnetBinding(wallet, receiving, binding(claim));
  const receipt: MainnetReceipt = { claim, bitcoin_signature, qproof_signature: sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT) };
  return { receipt, hex: tx.toHex() };
}

test('canonical JSON matches the shared vectors used by the Node, browser and iOS verifiers', () => {
  for (const v of vectors.valid) {
    const out = canonical(JSON.parse(v.input));
    expect(out).toBe(v.canonical);
    expect(createHash('sha256').update(out, 'utf8').digest('hex')).toBe(v.sha256);
  }
  for (const v of vectors.invalid) expect(() => canonical(JSON.parse(v.input))).toThrow();
});

test('v2 claims carry an issue time and still verify; malformed times are rejected', async () => {
  const { receipt, hex } = await fixture();
  expect(verifyMainnetReceipt(receipt, hex)).toBe(true);
  expect(issuedNow(new Date('2026-12-07T20:00:00.123Z'))).toBe('2026-12-07T20:00:00Z');
  for (const bad of ['2026-12-07 20:00:00', '2026-12-07T20:00:00.000Z', 'soon']) {
    expect(verifyMainnetReceipt({ ...receipt, claim: { ...receipt.claim, issued_at: bad } as MainnetClaim }, hex)).toBe(false);
  }
});

test('anyone holding the secp256k1 key can mint an equally valid receipt for another ML-DSA key', async () => {
  // This is the documented limit of the scheme: receipts do not protect ownership on their own.
  const original = await fixture(31);
  const rival = await fixture(77, '2026-12-08T09:00:00Z');
  expect(verifyMainnetReceipt(original.receipt, original.hex)).toBe(true);
  expect(verifyMainnetReceipt(rival.receipt, rival.hex)).toBe(true);
  expect(rival.receipt.claim.qproof_key).not.toBe(original.receipt.claim.qproof_key);
});

test('an anchor must commit to the signed receipt, and the earliest anchor wins a conflict', async () => {
  const a = (await fixture(31, '2026-12-08T00:00:00Z')).receipt;
  const { receipt: b, hex } = await fixture(77, '2026-12-07T00:00:00Z');
  const anchored = { ...a, anchor: { type: 'opentimestamps' as const, digest: receiptDigest(a), proof: 'AA==', bitcoin_block_height: 900000 } };
  expect(verifyMainnetReceipt({ ...b, anchor: { type: 'opentimestamps', digest: receiptDigest(a), proof: 'AA==' } }, hex)).toBe(false);
  expect(verifyMainnetReceipt({ ...b, anchor: { type: 'opentimestamps', digest: receiptDigest(b), proof: 'AA==' } }, hex)).toBe(true);
  // Anchored beats unanchored even when the unanchored claim says it was issued earlier.
  expect(earlierReceipt(anchored, b)).toBe(anchored);
  const laterAnchor = { ...b, anchor: { type: 'opentimestamps' as const, digest: receiptDigest(b), proof: 'AA==', bitcoin_block_height: 900001 } };
  expect(earlierReceipt(laterAnchor, anchored)).toBe(anchored);
  // Without anchors the earlier issue time decides, so every verifier picks the same receipt.
  expect(earlierReceipt(a, b)).toBe(b);
});
