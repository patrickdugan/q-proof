/**
 * Test fixtures: real signatures (secp256k1 and ML-DSA-65), real OpenTimestamps proofs and real Merkle
 * branches, over a scriptable fake chain. Nothing here is mocked at the cryptographic level.
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import * as necc from '@noble/secp256k1';
import {
  bindingText, bip322Sighash, bitcoinParams, buildTransfer, custodyContext, defaultPolicy, evaluatePath, publicKeyOf,
  receiptContext, receiptDigest, shadowIdentity, shadowSign, signCompact, signMessageCompact, messageDigest, writeDetached, fromHex, sha256, concat, stampDigest, deriveSalt,
  type ChainSource, type CustodyLink, type Network, type OutputClaim, type Policy, type Proof, type Receipt, type TxInclusion,
} from '../src/index';
import type { ShadowAlgorithm } from '../src/shadow-key';

const sha256d = (b: Uint8Array) => sha256(sha256(b));
const rev = (b: Uint8Array) => Uint8Array.from(b).reverse();
const displayHex = (b: Uint8Array) => Buffer.from(rev(b)).toString('hex');

/** Bitcoin-style Merkle tree (odd last node paired with itself, as Bitcoin does). */
function merkle(leaves: Uint8Array[]): { root: Uint8Array; branch: (i: number) => { sibling: Uint8Array; right: boolean }[] } {
  const levels: Uint8Array[][] = [leaves];
  while (levels[levels.length - 1].length > 1) {
    const l = levels[levels.length - 1];
    const next: Uint8Array[] = [];
    for (let i = 0; i < l.length; i += 2) next.push(sha256d(concat(l[i], l[i + 1] ?? l[i])));
    levels.push(next);
  }
  return {
    root: levels[levels.length - 1][0],
    branch: (index: number) => {
      const out: { sibling: Uint8Array; right: boolean }[] = [];
      let i = index;
      for (let d = 0; d < levels.length - 1; d++) {
        const l = levels[d];
        const isRight = i % 2 === 1;
        out.push({ sibling: isRight ? l[i - 1] : (l[i + 1] ?? l[i]), right: isRight });
        i >>= 1;
      }
      return out;
    },
  };
}

export const seed = (n: number) => new Uint8Array(32).fill(n);
/**
 * Algorithm for the fixtures' shadow keys. The logic tests run with ML-DSA-65 because SLH-DSA-SHA2-128f
 * signing is slower than ML-DSA; test/slh-dsa.test.ts covers SLH-DSA end to end, and
 * QPROOF_TEST_ALG=SLH-DSA-SHA2-128f runs the whole suite with it (slow).
 */
export const TEST_ALG: ShadowAlgorithm = (process.env.QPROOF_TEST_ALG as ShadowAlgorithm) || 'ML-DSA-65';
export const shadow = (n: number) => shadowIdentity(seed(n), TEST_ALG);

/** A fake chain: blocks of leaves (txids and timestamp leaves), with proofs a real verifier can check. */
export class FakeChain implements ChainSource {
  blocks: Uint8Array[][] = [];
  roots = new Map<number, Uint8Array>();
  txs = new Map<string, { hex: string; inclusion?: TxInclusion }>();
  proofs = new Map<string, Proof>();
  receipts = new Map<string, Receipt[]>();
  complete = true;
  private pendingTx: string[] = [];
  private pendingStamps: { digest: Uint8Array; nonce: Uint8Array; onMined: (proof: Uint8Array) => void }[] = [];

  headers = {
    kind: 'trusted' as const,
    merkleRootAt: async (h: number) => this.roots.get(h) ?? null,
    tipHeight: async () => this.blocks.length - 1,
  };
  get tip() { return this.blocks.length - 1; }

  async transaction(txid: string) { return this.txs.get(txid) ?? null; }
  async proof(d: string) { return this.proofs.get(d) ?? null; }
  async linksFor(txid: string) {
    return [...this.proofs.values()].flatMap(p => (p.type === 'C' && p.link.transfer.txid === txid ? [p.link] : []));
  }
  fundingHeight(txid: string) { return this.txs.get(txid)?.inclusion?.height ?? null; }
  async receiptsFor(txid: string, vout: number) { return { receipts: this.receipts.get(txid + ':' + vout) ?? [], complete: this.complete }; }

  /** Broadcast: known to the source, unconfirmed until mined. */
  addTx(tx: bitcoin.Transaction) { this.txs.set(tx.getId(), { hex: tx.toHex() }); this.pendingTx.push(tx.getId()); return tx.getId(); }
  /** A broadcast that never confirms (replaced or dropped): removed from the next block. */
  dropPending(txid: string) { this.pendingTx = this.pendingTx.filter(t => t !== txid); }
  /** Queue a receipt digest for the next block's timestamp; resolves to the detached .ots proof. */
  stamp(digest: string): Promise<Uint8Array> {
    return new Promise(res => this.pendingStamps.push({ digest: fromHex(digest), nonce: Uint8Array.from(sha256(fromHex(digest))).subarray(0, 16), onMined: res }));
  }
  /** Mines one block with all pending transactions and stamps; then `extra` empty blocks. */
  mine(extra = 0) {
    const height = this.blocks.length;
    const stampLeaves = this.pendingStamps.map(s => evaluatePath(s.digest, [{ op: 'prepend', arg: s.nonce }, { op: 'sha256' }]));
    const leaves = [...this.pendingTx.map(t => rev(fromHex(t))), ...stampLeaves];
    if (!leaves.length) leaves.push(sha256(Uint8Array.of(height & 255, height >> 8)));
    const m = merkle(leaves);
    this.blocks.push(leaves);
    this.roots.set(height, m.root);
    this.pendingTx.forEach((txid, i) => {
      this.txs.get(txid)!.inclusion = { height, pos: i, branch: m.branch(i).map(s => displayHex(s.sibling)) };
    });
    this.pendingStamps.forEach((s, j) => {
      const pos = this.pendingTx.length + j;
      // Leaf path, then the Bitcoin Merkle path expressed as OpenTimestamps operations.
      const ops: { op: 'sha256' | 'append' | 'prepend'; arg?: Uint8Array }[] = [{ op: 'prepend', arg: s.nonce }, { op: 'sha256' }];
      for (const b of m.branch(pos)) ops.push(b.right ? { op: 'prepend', arg: b.sibling } : { op: 'append', arg: b.sibling }, { op: 'sha256' }, { op: 'sha256' });
      let node: any = { attest: [{ bitcoin: height }] };
      for (let k = ops.length - 1; k >= 0; k--) node = { ops: [{ ...ops[k], next: node }] };
      s.onMined(writeDetached(s.digest, node));
    });
    this.pendingTx = [];
    this.pendingStamps = [];
    for (let i = 0; i < extra; i++) this.mine();
    return height;
  }
}

/** A P2WPKH output funded out of nowhere (a coinbase-like transaction), owned by secp256k1 key `keyByte`. */
export function fund(chain: FakeChain, keyByte: number, value: number, network: Network = 'mainnet', salt = 0) {
  const priv = seed(keyByte);
  const pubkey = publicKeyOf(priv);
  const payment = bitcoin.payments.p2wpkh({ pubkey, network: bitcoinParams(network) });
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(200 + (salt % 50)), salt);
  tx.addOutput(payment.output!, BigInt(value));
  const txid = chain.addTx(tx);
  return { txid, vout: 0, value, priv, pubkey, payment, hex: tx.toHex() };
}

/** Single-key output types a wallet's Sign Message can commit, and two it cannot (for negative tests). */
export type OutKind = 'p2pkh' | 'p2pkh-uncompressed' | 'p2sh-p2wpkh' | 'p2sh-multisig' | 'p2tr';

/** As fund, for another output type, owned by secp256k1 key `keyByte`. */
export function fundKind(chain: FakeChain, keyByte: number, value: number, kind: OutKind, network: Network = 'mainnet', salt = 0) {
  const priv = seed(keyByte);
  const params = bitcoinParams(network);
  const compressed = publicKeyOf(priv);
  const pubkey = kind === 'p2pkh-uncompressed' ? necc.getPublicKey(priv, false) : compressed;
  const payment =
    kind === 'p2pkh' || kind === 'p2pkh-uncompressed' ? bitcoin.payments.p2pkh({ pubkey, network: params })
    : kind === 'p2sh-p2wpkh' ? bitcoin.payments.p2sh({ redeem: bitcoin.payments.p2wpkh({ pubkey, network: params }), network: params })
    : kind === 'p2sh-multisig' ? bitcoin.payments.p2sh({ redeem: bitcoin.payments.p2ms({ m: 1, pubkeys: [pubkey], network: params }), network: params })
    : { output: Uint8Array.of(0x51, 0x20, ...compressed.subarray(1)), address: 'p2tr-test' } as bitcoin.Payment; // any 32-byte program: never committable
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(150 + (salt % 50)), salt);
  tx.addOutput(payment.output!, BigInt(value));
  const txid = chain.addTx(tx);
  return { txid, vout: 0, value, priv, pubkey, payment, hex: tx.toHex() };
}

/** A real Type B receipt: BIP-322 by the output key, ML-DSA-65 by shadow key `mlSeed`. */
export function makeReceipt(out: ReturnType<typeof fund>, mlSeed: number, network: Network = 'mainnet', issued = '2026-12-09T10:00:00Z'): Receipt {
  const claim: OutputClaim = network === 'mainnet'
    ? { format: 'qproof-mainnet-output-v2', network, txid: out.txid, vout: out.vout, address: out.payment.address!, value_sats: out.value, qproof_key: shadow(mlSeed).public_key, issued_at: issued }
    : { format: 'qproof-output-v3', network, txid: out.txid, vout: out.vout, address: out.payment.address!, value_sats: out.value, qproof_key: shadow(mlSeed).public_key, issued_at: issued };
  const sighash = bip322Sighash(bindingText(claim), out.payment.output!, out.pubkey);
  const der = bitcoin.script.signature.encode(signCompact(sighash, out.priv), bitcoin.Transaction.SIGHASH_ALL);
  const witness = Buffer.concat([Buffer.from([2, der.length]), Buffer.from(der), Buffer.from([33]), Buffer.from(out.pubkey)]);
  const bitcoin_signature = 'smp' + witness.toString('base64');
  return { claim, bitcoin_signature, qproof_signature: shadowSign(seed(mlSeed), { claim, bitcoin_signature }, receiptContext(claim), TEST_ALG) };
}

/**
 * A v4 receipt signed the way a wallet's "sign message" signs (BIP-137, header 39 + recovery id, or the
 * Electrum form with header 31 + recovery id), then by the shadow key.
 */
export function makeReceiptV4(out: ReturnType<typeof fund>, mlSeed: number, network: Network = 'mainnet', header = 39, issued = '2026-12-09T10:00:00Z'): Receipt {
  const claim: OutputClaim = { format: 'qproof-output-v4', network, txid: out.txid, vout: out.vout, address: out.payment.address!, value_sats: out.value, qproof_key: shadow(mlSeed).public_key, issued_at: issued };
  const bitcoin_signature = Buffer.from(signMessageCompact(messageDigest(bindingText(claim)), out.priv, header)).toString('base64');
  return { claim, bitcoin_signature, qproof_signature: shadowSign(seed(mlSeed), { claim, bitcoin_signature }, receiptContext(claim), TEST_ALG) };
}

/** A v5 receipt: as v4, with a salt, the two-hash signed line and the two-hash salted fingerprint. */
export function makeReceiptV5(out: ReturnType<typeof fund>, mlSeed: number, network: Network = 'mainnet', salt = deriveSalt(seed(mlSeed), 'receipt', out.txid + ':' + out.vout), header = 39, issued = '2026-12-09T10:00:00Z'): Receipt {
  const claim: OutputClaim = { format: 'qproof-output-v5', network, txid: out.txid, vout: out.vout, address: out.payment.address!, value_sats: out.value, qproof_key: shadow(mlSeed).public_key, issued_at: issued, salt };
  const bitcoin_signature = Buffer.from(signMessageCompact(messageDigest(bindingText(claim)), out.priv, header)).toString('base64');
  return { claim, bitcoin_signature, qproof_signature: shadowSign(seed(mlSeed), { claim, bitcoin_signature }, receiptContext(claim), TEST_ALG) };
}

/** Publishes a receipt (to the source's per-output list) and timestamps it in the next block. */
export async function publishAndStamp(chain: FakeChain, r: Receipt, extraBlocks = 6): Promise<Receipt> {
  const digest = stampDigest(receiptDigest(r));
  const p = chain.stamp(digest);
  chain.mine(extraBlocks);
  const proof = await p;
  const anchored: Receipt = { ...r, anchor: { type: 'opentimestamps', digest, proof: Buffer.from(proof).toString('base64') } };
  publish(chain, anchored);
  return anchored;
}
export function publish(chain: FakeChain, r: Receipt) {
  const k = r.claim.txid + ':' + r.claim.vout;
  chain.receipts.set(k, [...(chain.receipts.get(k) ?? []), r]);
  chain.proofs.set(receiptDigest(r), { type: 'B', receipt: r });
}

/** Spends `inputs` (P2WPKH outputs) into outputs of the given values and signs a custody link as `senderSeed`. */
export function spend(
  chain: FakeChain,
  inputs: { txid: string; vout: number; value: number; qproof_sats: number; proof: Proof }[],
  outValues: number[],
  senderSeed: number,
  recipients: (string | null)[],
  network: Network = 'mainnet',
): { link: CustodyLink; txid: string } {
  const tx = new bitcoin.Transaction();
  for (const i of inputs) tx.addInput(Buffer.from(i.txid, 'hex').reverse(), i.vout);
  for (const [k, v] of outValues.entries()) tx.addOutput(bitcoin.payments.p2wpkh({ pubkey: publicKeyOf(seed(100 + k)), network: bitcoinParams(network) }).output!, BigInt(v));
  const txid = chain.addTx(tx);
  const transfer = buildTransfer(tx.toHex(), shadow(senderSeed).public_key, network,
    inputs.map(i => ({ txid: i.txid, vout: i.vout, value_sats: i.value, qproof_sats: i.qproof_sats, proof: i.proof })),
    vout => recipients[vout] ?? null, '2026-12-09T11:00:00Z', deriveSalt(seed(senderSeed), 'link', txid))!;
  const link: CustodyLink = { transfer, signature: shadowSign(seed(senderSeed), transfer, custodyContext(transfer), TEST_ALG) };
  return { link, txid };
}

export const policy = (cutoff: number | null = null, network: Network = 'mainnet'): Policy => ({ ...defaultPolicy(network, cutoff), allowTrustedHeaders: true });
