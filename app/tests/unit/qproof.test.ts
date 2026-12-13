import assert from 'assert';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { demoAddresses, signBinding, bindingMessage, preparePayment } from '../../blue_modules/qproof/bitcoin';
import { canonical, identity, sign, verify } from '../../blue_modules/qproof/crypto';
import { validURL } from '../../blue_modules/qproof/client';

jest.mock('../../blue_modules/qproof/mainnet-build', () => ({ usesNativeMainnetWallet: false, isAndroidMainnetBuild: false }));

// Public BIP39 test vector. This wallet and its private test network have no monetary value.
const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
describe('QProof native BlueWallet integration', () => {
  it('uses BlueWallet BIP84 keys while preserving the native address, secret and balance', () => {
    const wallet = new HDSegwitBech32Wallet();
    wallet.setSecret(mnemonic);
    const before = { address: wallet._getExternalAddressByIndex(0), secret: wallet.getSecret(), balance: wallet.getBalance() };
    const addresses = demoAddresses(wallet);
    assert.ok(addresses.address.startsWith('bcrt1q'));
    assert.ok(addresses.native.startsWith('bc1q'));
    const coin = { txid: '11'.repeat(32), vout: 0, address: addresses.address, value_sats: 10000000 };
    const signature = signBinding(wallet, coin, bindingMessage('service', 'identity', 'key', coin));
    assert.ok(signature.startsWith('smp'));
    assert.deepStrictEqual(
      { address: wallet._getExternalAddressByIndex(0), secret: wallet.getSecret(), balance: wallet.getBalance() },
      before,
    );
    assert.throws(() => preparePayment(wallet, [coin], addresses.address, 1000000));
    assert.throws(() => preparePayment(wallet, [coin], before.address, 1000000));
  });
  it('separates cryptographic contexts and rejects changed documents', () => {
    const seed = new Uint8Array(32).fill(17);
    const who = identity(seed);
    const data = { a: 4, text: 'QProof' };
    const signature = sign(seed, data, 'QPROOF/REQUEST/v1');
    assert.ok(verify(data, signature, who.public_key, 'QPROOF/REQUEST/v1'));
    assert.ok(!verify({ ...data, a: 5 }, signature, who.public_key, 'QPROOF/REQUEST/v1'));
    assert.ok(!verify(data, signature, who.public_key, 'QPROOF/RESPONSE/v1'));
  });
  it('requires remote HTTPS and strict canonical documents', () => {
    assert.strictEqual(validURL('https://demo.example/'), 'https://demo.example');
    assert.throws(() => validURL('http://demo.example'));
    assert.throws(() => validURL('https://secret:password@demo.example'));
    assert.throws(() => validURL('https://demo.example/path'));
    assert.throws(() => canonical({ value: 0.1 }));
    assert.throws(() => canonical({ value: -0 }));
    assert.throws(() => canonical({ value: '\ud800' }));
  });
});

describe('QProof device-only storage', () => {
  it('retains the native wallet identity, rejects a changed server pin and uses device-only Keychain', async () => {
    const Keychain = require('react-native-keychain');
    const { openQProof, saveConnection, updateConnection } = require('../../blue_modules/qproof/storage');
    const { key_id, public_key } = identity(new Uint8Array(32).fill(31));
    const connection = {
      url: 'https://demo.example',
      token: 'x'.repeat(43),
      trust: { algorithm: 'ML-DSA-65', service_id: key_id, public_key },
    };
    await saveConnection(connection);
    const client = await openQProof('qproof-storage-unit', connection);
    const first = client.identity.wallet_id;
    client.dispose();
    const reopened = await openQProof('qproof-storage-unit');
    assert.strictEqual(reopened.identity.wallet_id, first);
    const write = Keychain.setGenericPassword.mock.calls.find(
      (call: any[]) => call[2].service.startsWith('io.qproof.bluewallet.v2.qproof-storage-unit.'),
    );
    assert.strictEqual(write[2].accessible, Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY);
    const other = identity(new Uint8Array(32).fill(32));
    await assert.rejects(() =>
      updateConnection(['qproof-storage-unit'], {
        ...connection,
        trust: { algorithm: 'ML-DSA-65', service_id: other.key_id, public_key: other.public_key },
      }),
    );
    const moved = await openQProof('qproof-storage-unit', { ...connection, url: 'https://moved.example' });
    assert.strictEqual(moved.identity.wallet_id, first);
    reopened.dispose();
    moved.dispose();
  });
  it('updates URL and token while preserving wallet identity and pending records, and refuses pin replacement', async () => {
    const { openQProof, updateConnection, loadConnection, saveConnection } = require('../../blue_modules/qproof/storage');
    const who = identity(new Uint8Array(32).fill(41));
    const original = { url: 'https://old.example', token: 'a'.repeat(43), trust: { algorithm: 'ML-DSA-65', service_id: who.key_id, public_key: who.public_key } };
    await saveConnection(original);
    let client = await openQProof('connection-update-unit', original);
    const id = client.identity.wallet_id;
    await client.operate('/demo/mine', {}, true).catch(() => {});
    const pending = client.state.pending;
    client.dispose();
    const changed = { ...original, url: 'https://new.example', token: 'b'.repeat(43) };
    await updateConnection(['connection-update-unit'], changed);
    client = await openQProof('connection-update-unit');
    assert.strictEqual(client.identity.wallet_id, id);
    assert.deepStrictEqual(client.state.pending, pending);
    assert.strictEqual(client.connection.url, changed.url);
    assert.strictEqual(client.connection.token, changed.token);
    const other = identity(new Uint8Array(32).fill(42));
    await assert.rejects(() => updateConnection(['connection-update-unit'], { ...changed, trust: { algorithm: 'ML-DSA-65', service_id: other.key_id, public_key: other.public_key } }));
    assert.strictEqual((await loadConnection()).trust.service_id, who.key_id);
    client.dispose();
  });

  it('keeps cloud and local identities and operation journals separate when switching back', async () => {
    const { openQProof, saveConnection } = require('../../blue_modules/qproof/storage');
    const cloudKey = identity(new Uint8Array(32).fill(61));
    const localKey = identity(new Uint8Array(32).fill(62));
    const make = (key: any, profile: string) => ({ url: 'https://' + profile + '.example', token: 'c'.repeat(43), profile,
      trust: { algorithm: 'ML-DSA-65', service_id: key.key_id, public_key: key.public_key } });
    const cloud = make(cloudKey, 'cloud'), local = make(localKey, 'local');
    await saveConnection(cloud);
    let c = await openQProof('server-scope-unit', cloud); const cloudId = c.identity.wallet_id;
    await c.operate('/demo/mine', {}, true).catch(() => {}); const pending = c.state.pending; c.dispose();
    await saveConnection(local);
    c = await openQProof('server-scope-unit', local);
    assert.notStrictEqual(c.identity.wallet_id, cloudId);assert.strictEqual(c.state.pending, undefined);c.dispose();
    await saveConnection(cloud);
    c = await openQProof('server-scope-unit', cloud);
    assert.strictEqual(c.identity.wallet_id, cloudId);assert.deepStrictEqual(c.state.pending, pending);c.dispose();
  });
  it('migrates a legacy vault only to its pinned server without changing its seed or journal', async () => {
    const Keychain = require('react-native-keychain');
    const { openQProof, saveConnection } = require('../../blue_modules/qproof/storage');
    const who = identity(new Uint8Array(32).fill(71));
    const connection = { url: 'https://legacy.example', token: 'd'.repeat(43), trust: { algorithm: 'ML-DSA-65', service_id: who.key_id, public_key: who.public_key } };
    const seed = '72'.repeat(32), expected = identity(Buffer.from(seed, 'hex')).wallet_id;
    const snapshot = { receipts: [], funded: [], checkpoint: { height: 0, hash: '0'.repeat(96) }, pending: { path: '/demo/mine', body: {}, id: 'legacy-operation', helper: true } };
    await Keychain.setGenericPassword('qproof', JSON.stringify({ version: 1, seed, connection, snapshot }), { service: 'io.qproof.bluewallet.v1.legacy-scope-unit' });
    await saveConnection(connection);
    const c = await openQProof('legacy-scope-unit', connection);
    assert.strictEqual(c.identity.wallet_id, expected);assert.deepStrictEqual(c.state.pending, snapshot.pending);c.dispose();
  });

});
