/**
 * Round trips: each test runs a whole cycle (create then restore, share then import, save then restart), where
 * the other tests check one side at a time. Added after the launch builds, where two bugs passed one-sided tests.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import startImport from '../../class/wallet-import';
import * as electrum from '../../blue_modules/BlueElectrum';
import { signMainnetBinding } from '../helpers/qproof-legacy-sign';
import { base64url, canonical, identity, keyId, sign } from '../../blue_modules/qproof/crypto';
import { binding, receiptStamp, RECEIPT_CONTEXT, type MainnetClaim, type MainnetReceipt } from '../../blue_modules/qproof/mainnet-receipt';
import { importMainnetProof } from '../../blue_modules/qproof/mainnet-proof';
import { HEAD_PREFIX, leafHash, type RegistryHead } from '../../blue_modules/qproof/registry-verify';
import { setNetworkForTests } from '../../blue_modules/qproof/network';
import { registryKey, setRegistryEnabled, syncRegistry, withAnchor, type RegistryState } from '../../blue_modules/qproof/registry';

jest.mock('../../blue_modules/BlueElectrum', () => ({
  ...jest.requireActual('../../blue_modules/BlueElectrum'),
  ensureConnected: jest.fn(),
  getConfirmedBlockHeight: jest.fn(),
  multiGetTransactionByTxid: jest.fn(),
}));
jest.mock('../../blue_modules/qproof/registry-config', () => ({
  qproofCloudUrl: () => 'https://registry.test',
  qproofWebExplorerUrl: () => 'https://registry.test',
  QPROOF_CLOUD_KEY_ID: '',
}));

const SPKI = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

afterEach(() => setNetworkForTests('mainnet'));

async function signedReceipt() {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(83));
  const receiving = wallet._getExternalAddressByIndex(0);
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32), 0xffffffff);
  tx.addOutput(address.toOutputScript(receiving), 7216n);
  const seed = new Uint8Array(32).fill(31);
  const claim: MainnetClaim = { format: 'qproof-mainnet-output-v2', network: 'mainnet', txid: tx.getId(), vout: 0,
    address: receiving, value_sats: 7216, qproof_key: identity(seed).public_key, issued_at: '2026-12-09T10:00:00Z' };
  const bitcoin_signature = signMainnetBinding(wallet, receiving, binding(claim));
  const receipt: MainnetReceipt = { claim, bitcoin_signature, qproof_signature: sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT) };
  return { receipt, tx };
}

describe('create, then restore from the recovery words', () => {
  for (const network of ['mainnet', 'signet', 'testnet4'] as const) {
    it(`gives the same wallet on ${network}`, async () => {
      setNetworkForTests(network);
      const created = new HDSegwitBech32Wallet();
      await created.generateFromEntropy(new Uint8Array(32).fill(7));
      const words = created.getSecret();
      const found: any[] = [];
      const { promise } = startImport(words, false, false, true, () => {}, w => found.push(w), async () => '');
      await promise;
      const restored = found.find(w => w.type === HDSegwitBech32Wallet.type);
      expect(restored).toBeDefined();
      expect(restored.getDerivationPath()).toBe(created.getDerivationPath());
      expect(restored._getExternalAddressByIndex(0)).toBe(created._getExternalAddressByIndex(0));
      expect(restored._getInternalAddressByIndex(0)).toBe(created._getInternalAddressByIndex(0));
    });
  }
});

describe('share, then import', () => {
  it('imports a shared receipt carrying the largest timestamp proof the registry accepts', async () => {
    const { receipt, tx } = await signedReceipt();
    const txid = tx.getId();
    const state: RegistryState = { status: 'recorded', checked_at: 0, sequence: 1, head_height: 1,
      anchor: { type: 'opentimestamps', digest: receiptStamp(receipt), proof: 'A'.repeat(87_384) } };
    // Exactly as the transaction screen shares it.
    const shared = JSON.stringify(withAnchor(receipt, state), null, 2);
    jest.mocked(electrum.ensureConnected).mockResolvedValue(true);
    jest.mocked(electrum.getConfirmedBlockHeight).mockResolvedValue({ height: 100, tip: 103 } as any);
    jest.mocked(electrum.multiGetTransactionByTxid).mockResolvedValue({ [txid]: tx.toHex() } as any);
    const imported = await importMainnetProof(txid, shared);
    expect(imported).toEqual(withAnchor(receipt, state));
  });
});

describe('save, then restart', () => {
  it('reads back the same registry state after the app restarts', async () => {
    await AsyncStorage.clear();
    await setRegistryEnabled(true);
    const { receipt: r } = await signedReceipt();
    const keys = ml_dsa65.keygen(new Uint8Array(32).fill(5));
    const public_key = base64url(Buffer.concat([SPKI, keys.publicKey]));
    const digest = registryKey(r);
    const event = { kind: 'record', sequence: 1, digest, received_at: '2026-12-09T11:00:00Z' };
    const head: RegistryHead = { format: 'qproof-registry-head-v1', service_id: keyId(public_key), height: 1, previous_hash: null,
      first_sequence: 1, last_sequence: 1, event_count: 1, merkle_root: leafHash(event), sealed_at: '2026-12-09T11:10:00Z' };
    const signature = base64url(ml_dsa65.sign(Buffer.from(HEAD_PREFIX + canonical(head), 'utf8'), keys.secretKey));
    const json = (status: number, body: unknown) => ({ status, url: '', headers: { get: () => null }, text: async () => JSON.stringify(body) });
    global.fetch = jest.fn(async (url: string) => {
      const path = url.replace('https://registry.test', '');
      if (path === '/v1/service') return json(200, { public_key, service_id: keyId(public_key) });
      if (path === '/v1/fingerprints/' + digest) return json(200, { digest, status: 'recorded', ledger: { event, head_height: 1, index: 0, path: [] } });
      if (path === '/v1/heads/1') return json(200, { head, signature });
      return json(404, {});
    }) as any;
    const before = await syncRegistry(r, true);
    expect(before.status).toBe('recorded');

    // A restart: fresh modules, the same stored data, and no network.
    const stored = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
    global.fetch = jest.fn(async () => { throw new Error('offline'); }) as any;
    let after: RegistryState | null = null;
    let cached: RegistryState | null = null;
    await new Promise<void>((resolve, reject) => {
      jest.isolateModules(() => {
        const storage = require('@react-native-async-storage/async-storage').default;
        // The app reads its saved network at start; the fresh modules here start from the build default.
        require('../../blue_modules/qproof/network').setNetworkForTests('mainnet');
        const fresh = require('../../blue_modules/qproof/registry');
        (async () => {
          await storage.multiSet(stored as [string, string][]);
          after = await fresh.syncRegistry(r);
          cached = fresh.cachedRegistryState(fresh.registryKey(r));
        })().then(resolve, reject);
      });
    });
    expect(after).toEqual(before);
    expect(cached).toEqual(before);
  });
});
