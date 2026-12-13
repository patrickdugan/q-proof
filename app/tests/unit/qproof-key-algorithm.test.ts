import * as Keychain from 'react-native-keychain';
import { identity, keyAlgorithm, sign, verify } from '../../blue_modules/qproof/crypto';
import { readWalletKey, withWalletKey } from '../../blue_modules/qproof/wallet-key';
import { shadowIdentity, shadowVerify } from '../../blue_modules/qproof/core';

const seed = new Uint8Array(32).fill(61);

test("app and core derive the same SLH-DSA shadow key and accept each other's signatures", () => {
  const app = identity(seed, 'SLH-DSA-SHA2-128f');
  const core = shadowIdentity(seed, 'SLH-DSA-SHA2-128f');
  expect(app.public_key).toBe(core.public_key);
  expect(app.key_id).toBe(core.key_id);
  expect(keyAlgorithm(app.public_key)).toBe('SLH-DSA-SHA2-128f');
  const sig = sign(seed, { x: 1 }, 'QPROOF/TEST/v1', 'SLH-DSA-SHA2-128f');
  expect(verify({ x: 1 }, sig, app.public_key, 'QPROOF/TEST/v1')).toBe(true);
  expect(shadowVerify({ x: 1 }, sig, core.public_key, 'QPROOF/TEST/v1')).toBe(true);
  expect(verify({ x: 1 }, sig, identity(seed, 'ML-DSA-65').public_key, 'QPROOF/TEST/v1')).toBe(false);
});

test('a key stored before the switch stays ML-DSA-65', async () => {
  const vault = new Map<string, { username: string; password: string }>();
  jest.mocked(Keychain.getGenericPassword).mockImplementation(async (opts: any) => (vault.get(opts.service) as any) ?? false);
  vault.set('io.qproof.wallet-key.v1.legacy', { username: 'ml-dsa-65', password: Buffer.from(seed).toString('hex') });
  const k = await readWalletKey('legacy');
  expect(k!.algorithm).toBe('ML-DSA-65');
  expect(k!.public_key).toBe(identity(seed, 'ML-DSA-65').public_key);
  const sig = await withWalletKey('legacy', (s, id) => sign(s, { y: 2 }, 'QPROOF/TEST/v1', id.algorithm));
  expect(verify({ y: 2 }, sig, k!.public_key, 'QPROOF/TEST/v1')).toBe(true);
  vault.set('io.qproof.wallet-key.v1.bad', { username: 'rsa', password: Buffer.from(seed).toString('hex') });
  await expect(readWalletKey('bad')).rejects.toThrow(/Invalid Q-Proof key record/);
});
