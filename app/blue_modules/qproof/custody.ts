import { Transaction } from 'bitcoinjs-lib';
import * as core from './core';
import type { CustodyLink, CustodyTransfer, Proof } from './core';
import { activeNetwork } from './network';

/**
 * Type C, chain-of-custody proofs (Timechain Immortality, "Q-Proof types").
 *
 * When a Q-Proof output is spent, its owner signs the spending transaction with their shadow (ML-DSA-65) key and
 * names each recipient's shadow key. The link travels off-chain (the Bitcoin transaction is unchanged) and is
 * matched to the transaction by txid.
 *
 * Every check is the Q-Proof core's (core/custody.ts): signatures, the chain back to its receipts, Bitcoin
 * confirmations by Merkle proof, timestamps by OpenTimestamps against block headers, competing receipts and
 * conflicting links. This module keeps only the wallet-side helpers.
 */
export {
  allocate,
  bundleSource,
  custodyContext,
  custodyDigest,
  proofDigest,
  verifyCustody,
  type CustodyBundle,
  type CustodyGrant,
  type CustodyLink,
  type CustodyReport,
  type CustodyTransfer,
  type Proof,
  type RootReport,
} from './core';

export const MAX_CHAIN_DEPTH = 64;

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
 * The transfer a sender signs, built by the core for this session's network: custody v3, with the sender's
 * salt for this transaction (deriveSalt(seed, 'link', txid)) and a two-hash fingerprint (core/hash.ts). `recipientKey` returns the shadow key fingerprint for an output (from the payment
 * request, or the wallet's own key for change), or null.
 */
export function buildTransfer(
  txHex: string,
  senderKey: string,
  owned: readonly OwnedInput[],
  recipientKey: (script: Uint8Array, vout: number) => string | null,
  issuedAt: string,
  salt: string,
): CustodyTransfer | null {
  const outs = Transaction.fromHex(txHex).outs;
  return core.buildTransfer(txHex, senderKey, activeNetwork(), owned, vout => recipientKey(outs[vout].script, vout), issuedAt, salt);
}
