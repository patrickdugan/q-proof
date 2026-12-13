import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import * as electrum from '../../blue_modules/BlueElectrum';
import * as ots from '../../blue_modules/qproof/ots-calendar';
import { createWalletKey } from '../../blue_modules/qproof/wallet-key';
import { importMainnetProof, proveMainnetOutput, readMainnetProof } from '../../blue_modules/qproof/mainnet-proof';
import { receiptStamp, type MainnetReceipt } from '../../blue_modules/qproof/mainnet-receipt';
import { directAnchor, stampDirect } from '../../blue_modules/qproof/direct-stamp';
import { DIRECT_CALENDARS, setRegistryEnabled } from '../../blue_modules/qproof/registry';
import { btcNetwork, setNetworkForTests } from '../../blue_modules/qproof/network';
import { headerSource, setAnchorHeaderSourceForTests } from '../../blue_modules/qproof/core-chain';
import {
  approveSend,
  importCustodyBundle,
  issueCustody,
  rememberRecipientKey,
  unsettledInputs,
} from '../../blue_modules/qproof/custody-store';

jest.mock('../../blue_modules/BlueElectrum', () => ({
  ensureConnected: jest.fn(),
  getConfirmedBlockHeight: jest.fn(),
  multiGetTransactionByTxid: jest.fn(),
  getBlockHeader: jest.fn(),
  getCurrentBlockTip: jest.fn(),
  getTransactionMerkle: jest.fn(),
}));
jest.mock('../../blue_modules/qproof/direct-stamp', () => ({
  stampDirect: jest.fn(),
  directAnchor: jest.fn(),
}));
jest.mock('../../blue_modules/qproof/registry-config', () => ({
  qproofCloudUrl: () => '',
  QPROOF_WEB_EXPLORER_URL: '',
  QPROOF_CLOUD_KEY_ID: '',
}));

// The wallet warns before it spends a Q-Proof coin whose timestamp is not settled on Bitcoin's main chain yet. These tests use
// real receipts and real OpenTimestamps proofs; only the Electrum server is a stand-in.
jest.setTimeout(120_000);

const hexes = new Map<string, string>();
const roots = new Map<number, Uint8Array>(); // block height -> Merkle root the server reports
let tip = 1_000;

beforeAll(() => {
  setNetworkForTests('signet');
  const disk = new Map<string, string>();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (k: string) => disk.get(k) ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (k: string, v: string) => {
    disk.set(k, v);
  });
  jest.mocked(AsyncStorage.getAllKeys).mockImplementation(async () => [...disk.keys()]);
  const vault = new Map<string, any>();
  jest.mocked(Keychain.setGenericPassword).mockImplementation(async (username: string, password: string, opts: any) => {
    vault.set(opts.service, { username, password });
    return true as any;
  });
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async (opts: any) => vault.get(opts.service) ?? false);
  jest.mocked(electrum.ensureConnected).mockResolvedValue(true);
  // The fake chain stands in for the main network too: its blocks carry the test timestamps.
  setAnchorHeaderSourceForTests(headerSource());
  jest.mocked(electrum.getConfirmedBlockHeight).mockResolvedValue({ height: 100, tip: 1_000 } as any);
  jest
    .mocked(electrum.multiGetTransactionByTxid)
    .mockImplementation(async (ids: string[]) => Object.fromEntries(ids.filter(i => hexes.has(i)).map(i => [i, hexes.get(i)!])) as any);
  jest.mocked(electrum.getCurrentBlockTip).mockImplementation(async () => tip);
  jest.mocked(electrum.getBlockHeader).mockImplementation(async (height: number) => {
    const root = roots.get(height) ?? new Uint8Array(32);
    return '00'.repeat(36) + Buffer.from(root).toString('hex') + '00'.repeat(12);
  });
});
afterAll(() => setNetworkForTests('mainnet'));
beforeEach(() => {
  tip = 1_000;
});

let next = 1;
async function walletWithKey(id: string) {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(next++));
  (wallet as any).getID = () => id;
  return { wallet, key: await createWalletKey(id) };
}

/** A transaction paying the wallet's own addresses, with a receipt for each output unless told otherwise. */
async function fund(wallet: HDSegwitBech32Wallet, outputs = 1, commit = true) {
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32).fill(next++), 0);
  for (let i = 0; i < outputs; i++) tx.addOutput(address.toOutputScript(wallet._getExternalAddressByIndex(i), btcNetwork()), 50_000n);
  hexes.set(tx.getId(), tx.toHex());
  if (commit) await proveMainnetOutput(wallet as any, tx.getId());
  return tx;
}

function spend(to: string, ...coins: [Transaction, number][]) {
  const tx = new Transaction();
  for (const [from, vout] of coins) tx.addInput(Buffer.from(from.getId(), 'hex').reverse(), vout);
  tx.addOutput(address.toOutputScript(to, btcNetwork()), BigInt(coins.length * 50_000 - 1_000));
  hexes.set(tx.getId(), tx.toHex());
  return tx;
}

/** A real OpenTimestamps proof for a held receipt, in block `height`. */
async function anchorFor(walletId: string, txid: string, vout: number, height: number, mined = true) {
  const { claim, bitcoin_signature, qproof_signature } = (await readMainnetProof(walletId, txid, [], vout)) as MainnetReceipt;
  const signed = {
    claim,
    bitcoin_signature,
    qproof_signature,
  } as MainnetReceipt;
  const digest = receiptStamp(signed);
  const stamp = ots.newTimestamp(Buffer.from(digest, 'hex'));
  const top = ots.addOp(ots.addOp(stamp, ots.prepend(Buffer.from('cafe', 'hex'))), ots.SHA256);
  top.attestations.push({ kind: 'bitcoin', height });
  if (mined) roots.set(height, top.msg);
  const proof = Buffer.from(ots.serializeDetached(Buffer.from(digest, 'hex'), stamp)).toString('base64');
  return { signed, anchor: { type: 'opentimestamps' as const, digest, proof } };
}

/** Timestamps a held receipt, and stores that copy as the app does. */
async function timestamp(walletId: string, txid: string, vout: number, height: number, mined = true) {
  const { signed, anchor } = await anchorFor(walletId, txid, vout, height, mined);
  await importMainnetProof(txid, JSON.stringify({ ...signed, anchor }));
}

const PAYEE = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

it('warns for a coin with no timestamp, and stops once the timestamp is settled', async () => {
  const { wallet } = await walletWithKey('own');
  const coin = await fund(wallet);
  const tx = spend(PAYEE, [coin, 0]);
  await expect(unsettledInputs('own', tx.toHex())).resolves.toBe(1);

  // In a block, but fewer than the 6 blocks deep the core asks for: not settled yet.
  await timestamp('own', coin.getId(), 0, 500);
  tip = 504;
  await expect(unsettledInputs('own', tx.toHex())).resolves.toBe(1);
  tip = 505;
  await expect(unsettledInputs('own', tx.toHex())).resolves.toBe(0);
});

it('counts only the coins that are not settled', async () => {
  const { wallet } = await walletWithKey('several');
  const coin = await fund(wallet, 3);
  const plain = await fund(wallet, 1, false);
  const tx = spend(PAYEE, [coin, 0], [coin, 1], [coin, 2], [plain, 0]);
  await expect(unsettledInputs('several', tx.toHex())).resolves.toBe(3);
  await timestamp('several', coin.getId(), 1, 510);
  await expect(unsettledInputs('several', tx.toHex())).resolves.toBe(2);
});

it('never takes the timestamp at its word: a block that does not hold it does not settle it', async () => {
  const { wallet } = await walletWithKey('forged');
  const coin = await fund(wallet);
  await timestamp('forged', coin.getId(), 0, 520, false);
  await expect(unsettledInputs('forged', spend(PAYEE, [coin, 0]).toHex())).resolves.toBe(1);
});

it('says nothing about coins without a Q-Proof, or for a wallet without a Q-Proof key', async () => {
  const { wallet } = await walletWithKey('plain');
  const plain = await fund(wallet, 1, false);
  await expect(unsettledInputs('plain', spend(PAYEE, [plain, 0]).toHex())).resolves.toBe(0);
  await expect(unsettledInputs('no-key', spend(PAYEE, [plain, 0]).toHex())).resolves.toBe(0);
});

it('warns rather than waits when the timestamp cannot be checked in time', async () => {
  const { wallet } = await walletWithKey('slow');
  const coin = await fund(wallet);
  await timestamp('slow', coin.getId(), 0, 530);
  const tx = spend(PAYEE, [coin, 0]);
  jest.mocked(electrum.getCurrentBlockTip).mockImplementationOnce(() => new Promise(() => undefined));
  await expect(unsettledInputs('slow', tx.toHex(), 50)).resolves.toBe(1);
  await expect(unsettledInputs('slow', tx.toHex())).resolves.toBe(0);
});

it('follows a received coin back to its original receipt', async () => {
  const { wallet: alice } = await walletWithKey('alice');
  const { wallet: bob, key: bobKey } = await walletWithKey('bob');
  const coin = await fund(alice);
  const bobAddress = bob._getExternalAddressByIndex(0);
  rememberRecipientKey(bobAddress, bobKey.key_id);
  const pay = spend(bobAddress, [coin, 0]);
  await approveSend(alice as any, pay.toHex());
  const bundle = await issueCustody(alice as any, pay.toHex());
  await importCustodyBundle(JSON.stringify(bundle), pay.getId());

  const onward = new Transaction();
  onward.addInput(Buffer.from(pay.getId(), 'hex').reverse(), 0);
  onward.addOutput(address.toOutputScript(PAYEE, btcNetwork()), 48_000n);
  await expect(unsettledInputs('bob', onward.toHex())).resolves.toBe(1);
  await timestamp('alice', coin.getId(), 0, 540);
  await expect(unsettledInputs('bob', onward.toHex())).resolves.toBe(0);
});

it('looks again for the timestamp before warning, and asks no calendar while publishing is off or direct stamping is off', async () => {
  await setRegistryEnabled(false); // before setup, so no background sync starts
  const { wallet } = await walletWithKey('refresh');
  const quiet = await fund(wallet);
  const stamped = (await anchorFor('refresh', quiet.getId(), 0, 550)).anchor;
  jest.mocked(stampDirect).mockClear();
  jest.mocked(directAnchor).mockClear();
  jest.mocked(directAnchor).mockResolvedValue(stamped as any);
  await expect(unsettledInputs('refresh', spend(PAYEE, [quiet, 0]).toHex())).resolves.toBe(1);
  expect(stampDirect).not.toHaveBeenCalled();
  expect(directAnchor).not.toHaveBeenCalled();

  await setRegistryEnabled(true);
  try {
    jest.mocked(directAnchor).mockResolvedValue(null);
    const coin = await fund(wallet);
    const tx = spend(PAYEE, [coin, 0]);
    await expect(unsettledInputs('refresh', tx.toHex())).resolves.toBe(1);
    jest.mocked(directAnchor).mockResolvedValue((await anchorFor('refresh', coin.getId(), 0, 560)).anchor as any);
    // This example wallet asks no calendar itself; its timestamps come through the registry.
    await expect(unsettledInputs('refresh', tx.toHex())).resolves.toBe(DIRECT_CALENDARS ? 0 : 1);
    if (!DIRECT_CALENDARS) { expect(stampDirect).not.toHaveBeenCalled(); expect(directAnchor).not.toHaveBeenCalled(); }
  } finally {
    await setRegistryEnabled(false);
  }
});
