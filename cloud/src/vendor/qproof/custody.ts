/**
 * The custody verifier as first shipped, kept only so core/sim/attack.ts can show what the core fixes: the
 * simulator runs every attack against both. The server never imports it. Q-Proof's verifier is core/src.
 */
import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { sha256 } from '@noble/hashes/sha256';
import { canonical, keyId, verify } from './crypto';
import { receiptDigest, verifyMainnetReceipt, type MainnetReceipt } from './mainnet-receipt';

/**
 * Type C, chain-of-custody proofs (Timechain Immortality, "Q-Proof types").
 *
 * When a Q-Proof output is spent, its owner signs the spending transaction with their shadow (ML-DSA-65) key and
 * names each recipient's shadow key. That signature is the recipient's Q-Proof: it is valid because the
 * signer's own shadow key was proven for the spent output, by a Type B receipt or by an earlier Type C link.
 *
 * Value follows the paper's fan-out rule: the Q-Proof value of all proven inputs flows into the outputs in output
 * order, so the first outputs are fully Q-Proof first; an output can be partly Q-Proof after a fan-in that mixed
 * proven and unproven inputs.
 *
 * The link travels off-chain (the Bitcoin transaction is unchanged) and is matched to the transaction by txid.
 */
export const CUSTODY_CONTEXT = 'QPROOF/CUSTODY/v1';
export const MAX_CHAIN_DEPTH = 64;
const KEY_ID = /^key_[a-f0-9]{96}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const ISSUED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export interface CustodyInput {
  txid: string;
  vout: number;
  value_sats: number;
  /** Digest of the proof that made the signer the shadow owner of this outpoint (see proofDigest). */
  proof: string;
}
export interface CustodyGrant {
  vout: number;
  value_sats: number;
  /** Q-Proof value assigned to this output by the fan-out rule. */
  qproof_sats: number;
  /** Shadow key fingerprint of the output's new owner, or null when the recipient gave none (the chain ends). */
  recipient_key_id: string | null;
}
export interface CustodyTransfer {
  format: 'qproof-custody-v1';
  network: 'mainnet';
  txid: string;
  sender_key: string;
  inputs: CustodyInput[];
  outputs: CustodyGrant[];
  issued_at: string;
}
export interface CustodyLink {
  transfer: CustodyTransfer;
  signature: string;
}

/** A Q-Proof of either kind that can stand behind a spent output. */
export type Proof = { type: 'B'; receipt: MainnetReceipt } | { type: 'C'; link: CustodyLink };

/** What a sender hands to the recipient (and publishes to the registry): the link and every proof behind it. */
export interface CustodyBundle {
  link: CustodyLink;
  predecessors: Proof[];
}

export const custodyDigest = (link: CustodyLink) =>
  Buffer.from(sha256(Buffer.from(canonical({ transfer: link.transfer, signature: link.signature }), 'utf8'))).toString('hex');

export const proofDigest = (p: Proof) => (p.type === 'B' ? receiptDigest(p.receipt) : custodyDigest(p.link));

/** The fan-out rule: proven value fills outputs in order. */
export function allocate(outputValues: readonly number[], qproofTotal: number): number[] {
  let remaining = qproofTotal;
  return outputValues.map(value => {
    const q = Math.min(value, remaining);
    remaining -= q;
    return q;
  });
}

export interface ChainRoot {
  type: 'B';
  digest: string;
  txid: string;
  vout: number;
  /** Block height of the receipt's OpenTimestamps anchor as attached; check it against headers before relying on it. */
  anchor_height?: number;
}
export interface CustodyResult {
  ok: boolean;
  reason?: string;
  outputs: CustodyGrant[];
  roots: ChainRoot[];
  /** Number of Type C links from this one back to its deepest root. */
  depth: number;
}

export interface ChainSource {
  txHex(txid: string): Promise<string | null>;
  proof(digest: string): Promise<Proof | null>;
}

type Owned = { qproof_sats: number; value_sats: number; roots: ChainRoot[]; depth: number };

/**
 * Verifies a custody link and, recursively, the proofs behind each input. A failure anywhere makes the whole link
 * invalid: Q-Proof value is never granted on a partly checked chain.
 */
export async function verifyCustody(link: CustodyLink, source: ChainSource, maxDepth = MAX_CHAIN_DEPTH): Promise<CustodyResult> {
  const memo = new Map<string, Promise<CustodyResult>>();
  const fail = (reason: string): CustodyResult => ({ ok: false, reason, outputs: [], roots: [], depth: 0 });

  const checkLink = (l: CustodyLink, depth: number): Promise<CustodyResult> => {
    let d: string;
    try {
      d = custodyDigest(l);
    } catch {
      return Promise.resolve(fail('Link is not canonical JSON'));
    }
    const cached = memo.get(d);
    if (cached) return cached;
    const run = (async (): Promise<CustodyResult> => {
      if (depth > maxDepth) return fail('Chain is longer than ' + maxDepth + ' links');
      const t = l?.transfer;
      if (
        !t ||
        t.format !== 'qproof-custody-v1' ||
        t.network !== 'mainnet' ||
        !HEX64.test(t.txid) ||
        typeof t.issued_at !== 'string' ||
        !ISSUED_AT.test(t.issued_at) ||
        typeof l.signature !== 'string' ||
        Object.keys(t).length !== 7 ||
        Object.keys(l).length !== 2 ||
        !Array.isArray(t.inputs) ||
        t.inputs.length < 1 ||
        t.inputs.length > 64 ||
        !Array.isArray(t.outputs) ||
        t.outputs.length < 1 ||
        t.outputs.length > 256
      )
        return fail('Malformed link');
      let senderId: string;
      try {
        senderId = keyId(t.sender_key);
      } catch {
        return fail('Invalid sender key');
      }
      if (!verify(t, l.signature, t.sender_key, CUSTODY_CONTEXT)) return fail('Sender signature does not verify');
      const hex = await source.txHex(t.txid);
      if (!hex) return fail('Transaction not found');
      const tx = bitcoin.Transaction.fromHex(hex);
      if (tx.getId() !== t.txid) return fail('Transaction does not match');
      const spent = tx.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index);
      let total = 0;
      let deepest = 0;
      const roots: ChainRoot[] = [];
      let lastIndex = -1;
      for (const input of t.inputs) {
        if (
          !input ||
          Object.keys(input).length !== 4 ||
          !HEX64.test(input.txid) ||
          !HEX64.test(input.proof) ||
          !Number.isSafeInteger(input.vout) ||
          input.vout < 0 ||
          !Number.isSafeInteger(input.value_sats) ||
          input.value_sats <= 0
        )
          return fail('Malformed input');
        const index = spent.indexOf(input.txid + ':' + input.vout);
        if (index <= lastIndex) return fail('Inputs must be spent by the transaction, in its input order');
        lastIndex = index;
        const owned = await ownership(input, senderId, depth);
        if (!owned) return fail('No valid Q-Proof for input ' + input.txid + ':' + input.vout);
        if (owned.value_sats !== input.value_sats) return fail('Input value does not match its proof');
        total += owned.qproof_sats;
        deepest = Math.max(deepest, owned.depth);
        for (const r of owned.roots) if (!roots.some(x => x.digest === r.digest)) roots.push(r);
      }
      if (t.outputs.length !== tx.outs.length) return fail('Every output must be listed');
      const values = tx.outs.map(o => Number(o.value));
      const expected = allocate(values, total);
      for (const [i, g] of t.outputs.entries()) {
        if (
          !g ||
          Object.keys(g).length !== 4 ||
          g.vout !== i ||
          g.value_sats !== values[i] ||
          g.qproof_sats !== expected[i] ||
          !(g.recipient_key_id === null || (typeof g.recipient_key_id === 'string' && KEY_ID.test(g.recipient_key_id)))
        ) {
          return fail('Output ' + i + ' does not follow the fan-out rule');
        }
      }
      return { ok: true, outputs: t.outputs, roots, depth: deepest + 1 };
    })().catch(() => fail('Link could not be checked'));
    memo.set(d, run);
    return run;
  };

  /** Q-Proof value the sender owned at an outpoint, proven by the referenced proof. */
  const ownership = async (input: CustodyInput, senderId: string, depth: number): Promise<Owned | null> => {
    const p = await source.proof(input.proof);
    if (!p || proofDigest(p) !== input.proof) return null;
    if (p.type === 'B') {
      const c = p.receipt.claim;
      if (c.txid !== input.txid || c.vout !== input.vout) return null;
      if (keyId(c.qproof_key) !== senderId) return null;
      const hex = await source.txHex(c.txid);
      if (!hex || !verifyMainnetReceipt(p.receipt, hex)) return null;
      const anchor = p.receipt.anchor?.bitcoin_block_height;
      return {
        qproof_sats: c.value_sats,
        value_sats: c.value_sats,
        depth: 0,
        roots: [{ type: 'B', digest: input.proof, txid: c.txid, vout: c.vout, ...(anchor ? { anchor_height: anchor } : {}) }],
      };
    }
    if (p.type === 'C') {
      if (p.link?.transfer?.txid !== input.txid) return null;
      const prior = await checkLink(p.link, depth + 1);
      if (!prior.ok) return null;
      const grant = prior.outputs[input.vout];
      if (!grant || grant.recipient_key_id !== senderId) return null;
      return { qproof_sats: grant.qproof_sats, value_sats: grant.value_sats, roots: prior.roots, depth: prior.depth };
    }
    return null;
  };

  return checkLink(link, 0);
}

/** A source backed by the proofs in a bundle plus a transaction fetcher. */
export function bundleSource(
  bundle: CustodyBundle,
  txHex: (txid: string) => Promise<string | null>,
  extra?: (digest: string) => Promise<Proof | null>,
): ChainSource {
  const byDigest = new Map<string, Proof>();
  for (const p of bundle.predecessors ?? []) {
    try {
      byDigest.set(proofDigest(p), p);
    } catch {
      /* ignored */
    }
  }
  return { txHex, proof: async d => byDigest.get(d) ?? (extra ? extra(d) : null) };
}

/** Every proof a link depends on, collected from a lookup, so the bundle is self-contained. */
export async function collectPredecessors(
  link: CustodyLink,
  lookup: (digest: string) => Promise<Proof | null>,
  maxDepth = MAX_CHAIN_DEPTH,
): Promise<Proof[]> {
  const out = new Map<string, Proof>();
  const walk = async (l: CustodyLink, depth: number) => {
    if (depth > maxDepth) throw new Error('Chain too long');
    for (const input of l.transfer.inputs) {
      if (out.has(input.proof)) continue;
      const p = await lookup(input.proof);
      if (!p) throw new Error('Missing proof ' + input.proof);
      out.set(input.proof, p);
      if (p.type === 'C') await walk(p.link, depth + 1);
    }
  };
  await walk(link, 0);
  return [...out.values()];
}

export interface OwnedInput {
  txid: string;
  vout: number;
  value_sats: number;
  /** The Q-Proof value this wallet holds at the outpoint (all of it for a Type B receipt; the grant for Type C). */
  qproof_sats: number;
  proof: Proof;
}

/**
 * Builds the transfer a sender signs. `owned` are the inputs this wallet holds a Q-Proof for; `recipientKey`
 * returns the shadow key fingerprint for an output (from the payment request, or the wallet's own key for
 * change), or null. Returns null when the transaction spends none of the owned outpoints.
 */
export function buildTransfer(
  txHex: string,
  senderKey: string,
  owned: readonly OwnedInput[],
  recipientKey: (script: Uint8Array, vout: number) => string | null,
  issuedAt: string,
): CustodyTransfer | null {
  const tx = bitcoin.Transaction.fromHex(txHex);
  const spent = tx.ins.map(i => Buffer.from(i.hash).reverse().toString('hex') + ':' + i.index);
  const used = owned
    .map(o => ({ o, index: spent.indexOf(o.txid + ':' + o.vout) }))
    .filter(x => x.index >= 0)
    .sort((a, b) => a.index - b.index)
    .filter((x, i, all) => i === 0 || all[i - 1].index !== x.index)
    .map(x => x.o);
  if (!used.length) return null;
  const values = tx.outs.map(o => Number(o.value));
  const q = allocate(
    values,
    used.reduce((sum, o) => sum + o.qproof_sats, 0),
  );
  return {
    format: 'qproof-custody-v1',
    network: 'mainnet',
    txid: tx.getId(),
    sender_key: senderKey,
    inputs: used.map(o => ({ txid: o.txid, vout: o.vout, value_sats: o.value_sats, proof: proofDigest(o.proof) })),
    outputs: values.map((value, vout) => ({
      vout,
      value_sats: value,
      qproof_sats: q[vout],
      recipient_key_id: recipientKey(tx.outs[vout].script, vout),
    })),
    issued_at: issuedAt,
  };
}
