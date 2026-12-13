import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { signMainnetBinding } from '../helpers/qproof-legacy-sign';
import { base64url, canonical, identity, keyId, sign } from '../../blue_modules/qproof/crypto';
import { binding, receiptDigest, RECEIPT_CONTEXT, type MainnetClaim, type MainnetReceipt } from '../../blue_modules/qproof/mainnet-receipt';
import { HEAD_PREFIX, leafHash, type RegistryHead } from '../../blue_modules/qproof/registry-verify';
import { cachedRegistryState, registryEnabled, registryKey, setRegistryEnabled, syncRegistry, withAnchor } from '../../blue_modules/qproof/registry';

jest.mock('../../blue_modules/qproof/registry-config', () => ({
  qproofCloudUrl: () => 'https://registry.test',
  qproofWebExplorerUrl: () => 'https://registry.test',
  QPROOF_CLOUD_KEY_ID: '',
}));

const SPKI = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');

async function receipt(): Promise<MainnetReceipt> {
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
  return { claim, bitcoin_signature, qproof_signature: sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT) };
}

/** A fake registry that answers like qproof-cloud, signing heads with its own ML-DSA key. */
function fakeRegistry(r: MainnetReceipt, opts: { tamper?: boolean; status?: string } = {}) {
  const keys = ml_dsa65.keygen(new Uint8Array(32).fill(5));
  const public_key = base64url(Buffer.concat([SPKI, keys.publicKey]));
  const digest = receiptDigest(r);
  const event = { kind: 'record', sequence: 1, digest, received_at: '2026-12-09T11:00:00Z' };
  const head: RegistryHead = { format: 'qproof-registry-head-v1', service_id: keyId(public_key), height: 1, previous_hash: null,
    first_sequence: 1, last_sequence: 1, event_count: 1, merkle_root: leafHash(event), sealed_at: '2026-12-09T11:10:00Z' };
  const signature = base64url(ml_dsa65.sign(Buffer.from(HEAD_PREFIX + canonical(head), 'utf8'), keys.secretKey));
  const posted: string[] = [];
  let known = false;
  const json = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });
  const fetchMock = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const path = url.replace('https://registry.test', '');
    if (path === '/v1/service') return json(200, { public_key, service_id: keyId(public_key) });
    if (path === '/v1/fingerprints' && init?.method === 'POST') { posted.push(init.body!); known = true; return json(201, { digest, status: 'pending', created: true }); }
    if (path === '/v1/fingerprints/' + digest) {
      if (!known) return json(404, { error: 'Unknown receipt' });
      return json(200, { digest, status: opts.status ?? 'recorded',
        ledger: { event: opts.tamper ? { ...event, received_at: '2026-12-09T12:00:00Z' } : event, head_height: 1, index: 0, path: [] },
        anchor: { type: 'opentimestamps', digest, proof: 'AE9w', bitcoin_block_height: 900010 } });
    }
    if (path === '/v1/heads/1') return json(200, { head, signature });
    return json(404, {});
  });
  return { fetchMock, posted, digest };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await setRegistryEnabled(true);
});

it('publishes only the receipt fingerprint, verifies the signed head and inclusion, and attaches the anchor', async () => {
  const r = await receipt();
  const { fetchMock, posted, digest } = fakeRegistry(r);
  global.fetch = fetchMock as any;
  const state = await syncRegistry({ ...r, anchor: { type: 'opentimestamps', digest: 'x', proof: '' } }, true);
  expect(state).toMatchObject({ status: 'recorded', sequence: 1, head_height: 1, anchor: { digest, proof: 'AE9w' } });
  expect(JSON.parse(posted[0])).toEqual({ digest });
  // The registry's own block height is never taken; only a height the core derives
  // from the proof and this device's headers is shown, and this proof reaches no block.
  expect(state.status === 'recorded' && state.anchor?.bitcoin_block_height).toBeFalsy();
  expect(withAnchor(r, state).anchor?.proof).toBe('AE9w');
  expect(withAnchor(r, state).anchor?.bitcoin_block_height).toBeUndefined();
});

it('treats a record that is not included under the signed head as untrusted', async () => {
  const r = await receipt();
  global.fetch = fakeRegistry(r, { tamper: true }).fetchMock as any;
  expect((await syncRegistry(r, true)).status).toBe('untrusted');
});

it('refuses a registry whose key changed after it was pinned', async () => {
  const r = await receipt();
  global.fetch = fakeRegistry(r).fetchMock as any;
  await syncRegistry(r, true);
  await AsyncStorage.setItem('qproof-registry-key-v1', 'AAAA');
  expect((await syncRegistry(r, true)).status).toBe('untrusted');
});

it('sends nothing when publishing is turned off', async () => {
  const r = await receipt();
  const { fetchMock } = fakeRegistry(r);
  global.fetch = fetchMock as any;
  await setRegistryEnabled(false);
  expect((await syncRegistry(r, true)).status).toBe('off');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('is on by default, and sends nothing once the user turns publishing off', async () => {
  const r = await receipt();
  const { fetchMock } = fakeRegistry(r);
  global.fetch = fetchMock as any;
  await AsyncStorage.clear();
  expect(await registryEnabled()).toBe(true);
  await setRegistryEnabled(false);
  expect((await syncRegistry(r, true)).status).toBe('off');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('treats an install holding only its own receipts as existing, and checks the switch before each calendar request', async () => {
  const r = await receipt();
  const { fetchMock } = fakeRegistry(r);
  global.fetch = fetchMock as any;
  await AsyncStorage.clear();
  await AsyncStorage.setItem('qproof-mainnet-receipt-v1:' + 'cd'.repeat(32) + ':1', '{}');
  expect(await registryEnabled()).toBe(false);
  const { stampDirect } = require('../../blue_modules/qproof/direct-stamp');
  expect(await stampDirect('ef'.repeat(32))).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('keeps publishing off for an install that held Q-Proof records before it became the default', async () => {
  const r = await receipt();
  const { fetchMock } = fakeRegistry(r);
  global.fetch = fetchMock as any;
  await AsyncStorage.clear();
  await AsyncStorage.setItem('qproof-receipts-for-v1:' + 'ab'.repeat(32) + ':0', '[]');
  expect(await registryEnabled()).toBe(false);
  expect((await syncRegistry(r, true)).status).toBe('off');
  expect(fetchMock).not.toHaveBeenCalled();
});

it("looks up a v5 receipt's state under the key it was saved under (launch build)", async () => {
  // A v5 fingerprint is 128 hex; the registry keeps state under its 64-hex stamp digest. The screen used the
  // fingerprint, so a v5 receipt's status was saved but never found.
  const r = { ...(await receipt()) } as MainnetReceipt;
  r.claim = { ...r.claim, format: 'qproof-output-v5', salt: '5a'.repeat(32) } as unknown as MainnetClaim;
  const key = registryKey(r);
  expect(receiptDigest(r)).toHaveLength(128);
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  const posted: string[] = [];
  global.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') posted.push(JSON.parse(init.body!).digest);
    return { status: 404, text: async () => '{}' };
  }) as any;
  await AsyncStorage.setItem('qproof-registry-key-v1', 'AAAA');
  const state = await syncRegistry(r, true);
  expect(cachedRegistryState(key)).toEqual(state);
  expect(cachedRegistryState(receiptDigest(r))).toBeNull();
  expect(posted.every(d => d === key)).toBe(true);
});
