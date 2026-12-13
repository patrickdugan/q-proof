import { Buffer } from 'buffer';
import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { signMainnetBinding } from '../helpers/qproof-legacy-sign';
import { identity, sign } from '../../blue_modules/qproof/crypto';
import { binding, RECEIPT_CONTEXT, type MainnetClaim, type MainnetReceipt } from '../../blue_modules/qproof/mainnet-receipt';
import {
  allocate,
  buildTransfer,
  bundleSource,
  collectPredecessors,
  custodyContext,
  custodyDigest,
  proofDigest,
  verifyCustody as coreVerifyCustody,
  type CustodyLink,
  type CustodyTransfer,
  type Proof,
} from '../../blue_modules/qproof/custody';
import { defaultPolicy, TrustedHeaders, type ChainSource } from '../../blue_modules/qproof/core';

// The app now verifies custody with the Q-Proof core. These tests run the core on
// unconfirmed test transactions with trusted headers, so a valid chain earns the verdict "signed" (signatures and
// value check out, no standing yet) and a bad one "invalid". The core's own suite covers confirmations,
// timestamps and standing.
const policy = { ...defaultPolicy('mainnet'), allowTrustedHeaders: true };
type Source = { txHex: (id: string) => Promise<string | null>; proof: (d: string) => Promise<Proof | null> };
const asChain = (s: Source): ChainSource => ({
  headers: new TrustedHeaders(new Map(), 0),
  transaction: async id => {
    const hex = await s.txHex(id);
    return hex ? { hex } : null;
  },
  proof: s.proof,
  receiptsFor: async () => ({ receipts: [], complete: false }),
  linksFor: async () => [],
});
async function verifyCustody(l: CustodyLink, s: Source | ChainSource, vout = 0) {
  const source = 'headers' in s ? s : asChain(s);
  const r = await coreVerifyCustody(l, source, policy, { txid: l.transfer.txid, vout });
  return { ok: r.verdict !== 'invalid', reason: r.reason, depth: r.depth, roots: r.roots, output: r.output, verdict: r.verdict };
}

const ISSUED = '2026-12-09T12:00:00Z';
const SALT = 'ab'.repeat(32); // link salts come from the sender seed in the app (custody-store.ts); any 32 bytes here
const shadow = (byte: number) => ({ seed: new Uint8Array(32).fill(byte), ...identity(new Uint8Array(32).fill(byte)) });
const S1 = shadow(41); // first owner's shadow key
const S2 = shadow(42); // second owner
const S3 = shadow(43); // third owner
const outpoint = (txid: string) => Buffer.from(txid, 'hex').reverse();

async function wallet(byte: number) {
  const w = new HDSegwitBech32Wallet();
  await w.generateFromEntropy(new Uint8Array(32).fill(byte));
  return w;
}

/** A funding transaction and a Type B receipt by its owner, bound to shadow key S1. */
async function root(value = 50_000) {
  const w = await wallet(61);
  const addr = w._getExternalAddressByIndex(0);
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32).fill(1), 0);
  tx.addOutput(address.toOutputScript(addr), BigInt(value));
  const claim: MainnetClaim = {
    format: 'qproof-mainnet-output-v2',
    network: 'mainnet',
    txid: tx.getId(),
    vout: 0,
    address: addr,
    value_sats: value,
    qproof_key: S1.public_key,
    issued_at: ISSUED,
  };
  const bitcoin_signature = signMainnetBinding(w, addr, binding(claim));
  const receipt: MainnetReceipt = {
    claim,
    bitcoin_signature,
    qproof_signature: sign(S1.seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT),
  };
  return { tx, receipt, proof: { type: 'B', receipt } as Proof };
}

function spend(inputs: { txid: string; vout: number }[], values: number[]) {
  const tx = new Transaction();
  for (const i of inputs) tx.addInput(outpoint(i.txid), i.vout);
  values.forEach((v, n) => tx.addOutput(address.toOutputScript('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), BigInt(v + n * 0)));
  return tx;
}

function link(transfer: CustodyTransfer, seed: Uint8Array): CustodyLink {
  return { transfer, signature: sign(seed, transfer, custodyContext(transfer)) };
}

function chain(txs: Transaction[], proofs: Proof[]) {
  const hex = new Map(txs.map(t => [t.getId(), t.toHex()]));
  const byDigest = new Map(proofs.map(p => [proofDigest(p), p]));
  return { txHex: async (id: string) => hex.get(id) ?? null, proof: async (d: string) => byDigest.get(d) ?? null };
}

describe('Type C chain-of-custody proofs', () => {
  it('allocates proven value to the first outputs first (fan-out rule)', () => {
    expect(allocate([30, 20, 50], 40)).toEqual([30, 10, 0]);
    expect(allocate([10, 10], 100)).toEqual([10, 10]);
    expect(allocate([10, 10], 0)).toEqual([0, 0]);
  });

  it('verifies a chain B → C → C back to the Type B receipt', async () => {
    const r = await root();
    // Owner 1 pays 30k to owner 2 (who gave key S2 in the payment request) and 19k change back to S1.
    const tx2 = spend([{ txid: r.tx.getId(), vout: 0 }], [30_000, 19_000]);
    const t2 = buildTransfer(
      tx2.toHex(),
      S1.public_key,
      [{ txid: r.tx.getId(), vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: r.proof }],
      (_s, vout) => (vout === 0 ? S2.key_id : S1.key_id),
      ISSUED,
      SALT,
    )!;
    const l2 = link(t2, S1.seed);
    expect(t2.outputs.map(o => o.qproof_sats)).toEqual([30_000, 19_000]);
    // Owner 2 passes 25k on to owner 3.
    const tx3 = spend([{ txid: tx2.getId(), vout: 0 }], [25_000, 4_000]);
    const p2: Proof = { type: 'C', link: l2 };
    const t3 = buildTransfer(
      tx3.toHex(),
      S2.public_key,
      [{ txid: tx2.getId(), vout: 0, value_sats: 30_000, qproof_sats: 30_000, proof: p2 }],
      (_s, vout) => (vout === 0 ? S3.key_id : S2.key_id),
      ISSUED,
      SALT,
    )!;
    const l3 = link(t3, S2.seed);

    const result = await verifyCustody(l3, chain([r.tx, tx2, tx3], [r.proof, p2]));
    expect(result.ok).toBe(true);
    expect(result.verdict).toBe('signed'); // nothing confirmed or timestamped in this test
    expect(result.depth).toBe(2);
    // The core also lists each unconfirmed link (vout -1); the receipt root is the one with a real output.
    expect(result.roots.filter(x => x.vout >= 0).map(x => [x.digest, x.txid, x.vout])).toEqual([[proofDigest(r.proof), r.tx.getId(), 0]]);
    expect(result.output).toMatchObject({ vout: 0, value_sats: 25_000, claimed_qproof_sats: 25_000, recipient_key_id: S3.key_id });

    // The bundle a sender hands over is self-contained.
    const predecessors = await collectPredecessors(l3, chain([], [r.proof, p2]).proof);
    expect(predecessors.map(proofDigest).sort()).toEqual([proofDigest(r.proof), proofDigest(p2)].sort());
    const fromBundle = await verifyCustody(l3, bundleSource({ link: l3, predecessors }, asChain(chain([r.tx, tx2, tx3], []))));
    expect(fromBundle.ok).toBe(true);
  });

  it('marks outputs partly Q-Proof after a fan-in with an unproven input', async () => {
    const r = await root(20_000);
    const tx2 = spend(
      [
        { txid: 'aa'.repeat(32), vout: 3 },
        { txid: r.tx.getId(), vout: 0 },
      ],
      [25_000, 14_000],
    );
    const t2 = buildTransfer(
      tx2.toHex(),
      S1.public_key,
      [{ txid: r.tx.getId(), vout: 0, value_sats: 20_000, qproof_sats: 20_000, proof: r.proof }],
      () => S2.key_id,
      ISSUED,
      SALT,
    )!;
    expect(t2.outputs.map(o => o.qproof_sats)).toEqual([20_000, 0]);
    const result = await verifyCustody(link(t2, S1.seed), chain([r.tx, tx2], [r.proof]));
    expect(result.ok).toBe(true);
    expect(result.output?.claimed_qproof_sats).toBe(20_000);
    expect(result.output?.value_sats).toBe(25_000);
  });

  it('rejects a link signed by someone who does not own the shadow key of the input', async () => {
    const r = await root();
    const tx2 = spend([{ txid: r.tx.getId(), vout: 0 }], [49_000]);
    const t2 = buildTransfer(
      tx2.toHex(),
      S2.public_key,
      [{ txid: r.tx.getId(), vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: r.proof }],
      () => S2.key_id,
      ISSUED,
      SALT,
    )!;
    const result = await verifyCustody(link(t2, S2.seed), chain([r.tx, tx2], [r.proof]));
    expect(result.ok).toBe(false);
  });

  it('rejects a recipient spending with a key the previous link did not name', async () => {
    const r = await root();
    const tx2 = spend([{ txid: r.tx.getId(), vout: 0 }], [49_000]);
    const l2 = link(
      buildTransfer(
        tx2.toHex(),
        S1.public_key,
        [{ txid: r.tx.getId(), vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: r.proof }],
        () => S2.key_id,
        ISSUED,
        SALT,
      )!,
      S1.seed,
    );
    const p2: Proof = { type: 'C', link: l2 };
    const tx3 = spend([{ txid: tx2.getId(), vout: 0 }], [48_000]);
    const t3 = buildTransfer(
      tx3.toHex(),
      S3.public_key,
      [{ txid: tx2.getId(), vout: 0, value_sats: 49_000, qproof_sats: 49_000, proof: p2 }],
      () => S3.key_id,
      ISSUED,
      SALT,
    )!;
    expect((await verifyCustody(link(t3, S3.seed), chain([r.tx, tx2, tx3], [r.proof, p2]))).ok).toBe(false);
  });

  it('rejects inflated Q-Proof value, tampering, unspent inputs and missing outputs', async () => {
    const r = await root();
    const tx2 = spend([{ txid: r.tx.getId(), vout: 0 }], [30_000, 19_000]);
    const good = buildTransfer(
      tx2.toHex(),
      S1.public_key,
      [{ txid: r.tx.getId(), vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: r.proof }],
      () => S2.key_id,
      ISSUED,
      SALT,
    )!;
    const src = chain([r.tx, tx2], [r.proof]);
    expect((await verifyCustody(link(good, S1.seed), src)).ok).toBe(true);

    const inflated = { ...good, inputs: [{ ...good.inputs[0], value_sats: 60_000 }] };
    expect((await verifyCustody(link(inflated, S1.seed), src)).ok).toBe(false);

    const tampered = link(good, S1.seed);
    tampered.transfer = { ...good, outputs: good.outputs.map(o => ({ ...o, recipient_key_id: S3.key_id })) };
    expect((await verifyCustody(tampered, src)).reason).toMatch(/signature/i);

    const notSpent = { ...good, inputs: [{ ...good.inputs[0], vout: 1 }] };
    expect((await verifyCustody(link(notSpent, S1.seed), src)).ok).toBe(false);

    const missing = { ...good, outputs: good.outputs.slice(0, 1) };
    expect((await verifyCustody(link(missing, S1.seed), src)).ok).toBe(false);

    const wrongSplit = {
      ...good,
      outputs: [
        { ...good.outputs[0], qproof_sats: 29_000 },
        { ...good.outputs[1], qproof_sats: 20_000 },
      ],
    };
    expect((await verifyCustody(link(wrongSplit, S1.seed), src)).ok).toBe(false);
  });

  it('gives the link a stable digest', async () => {
    const r = await root();
    const tx2 = spend([{ txid: r.tx.getId(), vout: 0 }], [49_000]);
    const l = link(
      buildTransfer(
        tx2.toHex(),
        S1.public_key,
        [{ txid: r.tx.getId(), vout: 0, value_sats: 50_000, qproof_sats: 50_000, proof: r.proof }],
        () => null,
        ISSUED,
        SALT,
      )!,
      S1.seed,
    );
    expect(custodyDigest(l)).toMatch(/^[a-f0-9]{128}$/); // custody v3: SHA-256 and SHA3-256 of salt and link
    expect(l.transfer.format).toBe('qproof-custody-v3');
    expect(l.transfer.salt).toMatch(/^[a-f0-9]{64}$/);
    expect(custodyDigest(JSON.parse(JSON.stringify(l)))).toBe(custodyDigest(l));
  });
});
