/**
 * Which Bitcoin network a Q-Proof object belongs to.
 *
 * INV 4 (network separation). Every signed Q-Proof object names its network inside the signed bytes, and
 * every verifier is configured with exactly one network and rejects objects for any other. A receipt or
 * link made on a test network can therefore never verify on mainnet, and the reverse.
 *
 * Informal proof. The network field is part of the canonical value under both signatures (receipt.ts,
 * custody.ts), so changing it breaks the signatures (INV 3). Each verify function compares the field with
 * its configured network before any other work.
 *
 * testnet4 and signet share testnet address encoding (tb1…); they are told apart by the signed field and
 * by the chain the verifier reads, which must be the configured one.
 */
import * as bitcoin from 'bitcoinjs-lib';

export type Network = 'mainnet' | 'testnet4' | 'signet';
export const NETWORKS: readonly Network[] = ['mainnet', 'testnet4', 'signet'];

export const isNetwork = (v: unknown): v is Network => typeof v === 'string' && (NETWORKS as readonly string[]).includes(v);

export function bitcoinParams(network: Network): bitcoin.Network {
  return network === 'mainnet' ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
}
