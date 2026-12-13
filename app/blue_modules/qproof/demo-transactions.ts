import { Platform, Settings } from 'react-native';
import { AbstractHDElectrumWallet } from '../../class/wallets/abstract-hd-electrum-wallet';
import { QA_SAMPLE_TRANSACTIONS } from './qa-flags';

/**
 * QA only: sample transactions for checking how the transaction list looks.
 *
 * Off unless the simulator or device has the user default `QProofDemoTransactions` set:
 *   xcrun simctl spawn booted defaults write io.qproof.bluewallet.mainnet QProofDemoTransactions -bool YES
 * Turn off with `defaults delete io.qproof.bluewallet.mainnet QProofDemoTransactions`.
 *
 * The samples are appended to every native SegWit wallet's list only. They never change balances, never
 * reach Electrum, and their ids are not valid txids, so nothing can sign, prove or broadcast them.
 */
export const DEMO_PREFIX = 'demo-';

export function demoTransactionsEnabled(): boolean {
  if (Platform.OS !== 'ios') return QA_SAMPLE_TRANSACTIONS;
  try {
    return !!Settings.get('QProofDemoTransactions');
  } catch {
    return false;
  }
}

export function isDemoTransaction(txid?: string): boolean {
  return !!txid && txid.startsWith(DEMO_PREFIX);
}

type Sample = { value: number; minutesAgo: number; confirmations: number; memo?: string; receipt?: boolean };

const SAMPLES: Sample[] = [
  { value: 125000, minutesAgo: 4, confirmations: 0, memo: 'Pending deposit' },
  { value: -48210, minutesAgo: 95, confirmations: 3, memo: 'Coffee beans' },
  { value: 2500000, minutesAgo: 60 * 26, confirmations: 140, memo: 'Salary', receipt: true },
  { value: -310000, minutesAgo: 60 * 50, confirmations: 290 },
  { value: 84000, minutesAgo: 60 * 24 * 6, confirmations: 860, receipt: true },
  { value: -1200000, minutesAgo: 60 * 24 * 12, confirmations: 1700, memo: 'Rent' },
  { value: 15000000, minutesAgo: 60 * 24 * 40, confirmations: 5800, memo: 'Savings', receipt: true },
  { value: -9100, minutesAgo: 60 * 24 * 75, confirmations: 10800 },
];

const RECEIPTS = new Set<string>();

/** A sample incoming transaction that should show the Q-Proof shield. */
export function demoHasReceipt(txid?: string): boolean {
  return !!txid && RECEIPTS.has(txid);
}

function samplesFor(walletId: string, nowSec: number) {
  return SAMPLES.map((s, i) => {
    const txid = `${DEMO_PREFIX}${walletId.slice(0, 8)}-${i}`;
    if (s.receipt && s.value > 0) RECEIPTS.add(txid);
    const timestamp = nowSec - s.minutesAgo * 60;
    return {
      txid,
      hash: txid,
      value: s.value,
      fee: s.value < 0 ? 420 + i * 37 : undefined,
      timestamp,
      received: new Date(timestamp * 1000).toISOString(),
      blocktime: s.confirmations ? timestamp : undefined,
      confirmations: s.confirmations,
      memo: s.memo,
      inputs: [],
      outputs: [],
    };
  });
}

let installed = false;

/** Call once at startup. Does nothing unless the QA flag is set. */
export function installDemoTransactions() {
  if (installed || !demoTransactionsEnabled()) return;
  installed = true;
  const proto = AbstractHDElectrumWallet.prototype as any;
  const original = proto.getTransactions;
  proto.getTransactions = function (this: any, ...args: unknown[]) {
    const real = original.apply(this, args);
    if (this.type !== 'HDsegwitBech32') return real;
    const now = Math.floor(Date.now() / 60000) * 60; // stable within a minute, so lists do not churn
    return [...real, ...samplesFor(String(this.getID()), now)].sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
  };
}
