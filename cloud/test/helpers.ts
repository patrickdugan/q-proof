import * as bitcoin from 'bitcoinjs-lib';
import { sha256 } from '@noble/hashes/sha256';
import ecc from '../src/vendor/noble_ecc';
import { identity, sign } from '../src/vendor/qproof/crypto';
import { binding, RECEIPT_CONTEXT, type MainnetClaim, type MainnetReceipt } from '../src/vendor/qproof/mainnet-receipt';
import type { ChainView, TxStatus } from '../src/lib/esplora';
import type { Fetcher } from '../src/lib/ots';
import * as ots from '../src/lib/ots';

/** A real, verifiable mainnet receipt for a synthetic transaction (BIP-322 simple, P2WPKH). */
export function makeReceipt(keyByte = 7, mlSeedByte = 31, value = 21_000, issued = '2026-12-09T10:00:00Z') {
  const priv = new Uint8Array(32).fill(keyByte);
  const pubkey = ecc.pointFromScalar(priv, true)!;
  const payment = bitcoin.payments.p2wpkh({ pubkey });
  const tx = new bitcoin.Transaction();
  tx.addInput(new Uint8Array(32).fill(keyByte), 0);
  tx.addOutput(payment.output!, BigInt(value));
  const seed = new Uint8Array(32).fill(mlSeedByte);
  const claim: MainnetClaim = { format: 'qproof-mainnet-output-v2', network: 'mainnet', txid: tx.getId(), vout: 0,
    address: payment.address!, value_sats: value, qproof_key: identity(seed).public_key, issued_at: issued };
  const tag = sha256(Buffer.from('BIP0322-signed-message'));
  const message = sha256(Buffer.concat([tag, tag, Buffer.from(binding(claim), 'utf8')]));
  const toSpend = new bitcoin.Transaction();
  toSpend.version = 0;
  toSpend.addInput(new Uint8Array(32), 0xffffffff, 0, bitcoin.script.compile([bitcoin.opcodes.OP_0, message]));
  toSpend.addOutput(payment.output!, 0n);
  const toSign = new bitcoin.Transaction();
  toSign.version = 0;
  toSign.addInput(toSpend.getHash(), 0, 0);
  toSign.addOutput(Uint8Array.of(bitcoin.opcodes.OP_RETURN), 0n);
  const sighash = toSign.hashForWitnessV0(0, bitcoin.payments.p2pkh({ pubkey }).output!, 0n, bitcoin.Transaction.SIGHASH_ALL);
  const der = bitcoin.script.signature.encode(ecc.sign(sighash, priv), bitcoin.Transaction.SIGHASH_ALL);
  const witness = Buffer.concat([Buffer.from([2, der.length]), der, Buffer.from([33]), pubkey]);
  const bitcoin_signature = 'smp' + witness.toString('base64');
  const receipt: MainnetReceipt = { claim, bitcoin_signature, qproof_signature: sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT) };
  return { receipt, hex: tx.toHex(), txid: tx.getId() };
}

/** A scriptable chain view. */
export class FakeChain implements ChainView {
  tip = 900_000;
  txs = new Map<string, { hex: string; status: TxStatus }>();
  blocks = new Map<number, { hash: string; merkle: string }>();
  down = false;
  async tipHeight() { if (this.down) throw new Error('down'); return this.tip; }
  async txStatus(txid: string) { if (this.down) throw new Error('down'); return this.txs.get(txid)?.status ?? null; }
  async merkleProof(_txid: string) { if (this.down) throw new Error('down'); return null; }
  async txHex(txid: string) { if (this.down) throw new Error('down'); return this.txs.get(txid)?.hex ?? null; }
  async blockHash(h: number) { const b = this.blocks.get(h); if (!b) throw new Error('no block'); return b.hash; }
  async merkleRoot(hash: string) { for (const b of this.blocks.values()) if (b.hash === hash) return b.merkle; throw new Error('no block'); }
  confirm(txid: string, height: number, hash = 'ab'.repeat(32)) { this.txs.get(txid)!.status = { confirmed: true, block_height: height, block_hash: hash }; }
}

/**
 * A fake OpenTimestamps calendar: answers /digest with a pending attestation, and once `mine(height)` is called
 * answers /timestamp with a Bitcoin attestation whose message becomes that block's Merkle root.
 */
export class FakeCalendar {
  pending = new Map<string, Uint8Array>(); // commitment hex -> message submitted
  mined?: number;
  merkleFor = new Map<string, string>(); // commitment hex -> block merkle root (display order)
  constructor(public url: string) {}
  fetcher: Fetcher = async (url, init) => {
    if (!url.startsWith(this.url)) return { status: 404, body: new Uint8Array() };
    if (url.endsWith('/digest') && init?.method === 'POST') {
      const t = ots.newTimestamp(init.body!);
      const c = ots.addOp(ots.addOp(t, ots.append(Buffer.from(this.url.slice(-4)))), ots.SHA256);
      c.attestations.push({ kind: 'pending', uri: this.url });
      this.pending.set(ots.hex(c.msg), c.msg);
      return { status: 200, body: ots.serializeTimestamp(t) };
    }
    const m = url.match(/\/timestamp\/([a-f0-9]+)$/);
    if (m && this.mined !== undefined && this.pending.has(m[1])) {
      const t = ots.newTimestamp(Buffer.from(m[1], 'hex'));
      const leaf = ots.addOp(ots.addOp(t, ots.prepend(Buffer.from('cafe', 'hex'))), ots.SHA256);
      leaf.attestations.push({ kind: 'bitcoin', height: this.mined });
      this.merkleFor.set(m[1], Buffer.from(leaf.msg).reverse().toString('hex'));
      return { status: 200, body: ots.serializeTimestamp(t) };
    }
    return { status: 404, body: new Uint8Array() };
  };
}

export const combine = (...fs: Fetcher[]): Fetcher => async (url, init) => {
  for (const f of fs) { const r = await f(url, init); if (r.status !== 404) return r; }
  return { status: 404, body: new Uint8Array() };
};
