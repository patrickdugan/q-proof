import AsyncStorage from '@react-native-async-storage/async-storage';
import * as bitcoin from 'bitcoinjs-lib';
import { bitcoinParams, isNetwork, type Network } from './core';

/**
 * Which Bitcoin network the wallet runs on: signet, testnet4 or the main network. The choice is made in
 * Settings and takes effect at the next start, so every module (Electrum servers, address encoding, wallet
 * storage, Q-Proof receipts and custody links) sees one network for the whole session.
 *
 * Signet is the default: the steadier test network, where everything works, sending included. On the main
 * network committing works, and sending stays behind the typed acknowledgment (mainnet-lock.ts).
 *
 * Each network keeps its own wallets, receipts and custody records, so nothing made on a test network can
 * appear on the main network (storageKey below).
 */

export type { Network };
export const NETWORK_CHOICES: readonly Network[] = ['signet', 'testnet4', 'mainnet'];
export const DEFAULT_NETWORK: Network = 'signet';
const SETTING = 'qproof-network-choice-v1';

let active: Network = DEFAULT_NETWORK;
let loaded: Promise<Network> | null = null;
let settled = false;
/** Whether the saved choice has been read; before that the session's network is not yet known. */
export const networkLoaded = (): boolean => settled;

/** Reads the saved choice. Called once at start, before wallets load (start-and-decrypt.ts). */
export function loadNetwork(): Promise<Network> {
  loaded ??= (async () => {
    try {
      const saved = await AsyncStorage.getItem(SETTING);
      if (isNetwork(saved)) active = saved;
    } catch {
      /* keep the default */
    }
    settled = true;
    return active;
  })();
  return loaded;
}

/** The network for this session. */
export const activeNetwork = (): Network => active;
export const isMainnet = (): boolean => active === 'mainnet';

/** bitcoinjs parameters for this session's addresses: bc1… on the main network, tb1… on signet and testnet4. */
export const btcNetwork = (): bitcoin.Network => bitcoinParams(active);

/** BIP44 coin type: 0 on the main network, 1 on test networks. */
export const coinType = (): 0 | 1 => (active === 'mainnet' ? 0 : 1);

/** A standard path (m/84'/0'/0') with this session's coin type: m/84'/1'/0' on test networks. */
export const withCoinType = (path: string | undefined): string | undefined =>
  path && active !== 'mainnet' ? path.replace(/^m\/(\d+)'\/0'\//, "m/$1'/1'/") : path;

/** Saves a new choice. It takes effect at the next start; returns true when that differs from this session. */
export async function chooseNetwork(n: Network): Promise<boolean> {
  if (!isNetwork(n)) throw new Error('Unknown network');
  await AsyncStorage.setItem(SETTING, n);
  return n !== active;
}

/**
 * Storage key for this session's network. The main network keeps today's keys unchanged, so existing wallets
 * and receipts stay where they are; each test network gets its own prefix.
 */
export const storageKey = (key: string): string => (active === 'mainnet' ? key : active + ':' + key);

export const NETWORK_LABEL: Record<Network, string> = {
  signet: 'Signet (test network)',
  testnet4: 'Testnet4 (test network)',
  mainnet: "Bitcoin's main network",
};

const SHORT_LABEL: Record<Network, string> = {
  signet: 'Bitcoin signet',
  testnet4: 'Bitcoin testnet4',
  mainnet: 'Bitcoin mainnet',
};

/** The name of this session's network, shown on wallet cards and transaction screens. */
export const networkLabel = (): string => SHORT_LABEL[active];

/** For tests only. */
export function setNetworkForTests(n: Network) {
  active = n;
  loaded = Promise.resolve(n);
  settled = true;
}
