import { Buffer } from 'buffer';
import * as bip39 from 'bip39';
import * as bitcoin from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';

// Public BIP-39 vectors and a fabricated outpoint. Never fund these wallets.
const sourceEntropy = new Uint8Array(32).fill(0);
const targetEntropy = new Uint8Array(32).fill(7);

test('creates a 24-word BIP84 wallet and recovers identical mainnet addresses and transaction signing keys', async () => {
  const original = new HDSegwitBech32Wallet();
  await original.generateFromEntropy(sourceEntropy);
  expect(original.getSecret().split(' ')).toHaveLength(24);
  expect(bip39.validateMnemonic(original.getSecret())).toBe(true);

  const restored = new HDSegwitBech32Wallet();
  restored.setSecret(original.getSecret());
  expect(restored.validateMnemonic()).toBe(true);
  const receive = restored._getExternalAddressByIndex(0);
  const change = restored._getInternalAddressByIndex(0);
  expect(receive).toBe(original._getExternalAddressByIndex(0));
  expect(change).toBe(original._getInternalAddressByIndex(0));
  expect(receive).toMatch(/^bc1q/);
  expect(change).toMatch(/^bc1q/);

  const recipient = new HDSegwitBech32Wallet();
  await recipient.generateFromEntropy(targetEntropy);
  const destination = recipient._getExternalAddressByIndex(0);
  const { tx, fee } = restored.createTransaction(
    [{ address: receive, vout: 0, txid: '47'.repeat(32), value: 22_000 }],
    [{ address: destination, value: 10_000 }],
    2,
    change,
  );
  expect(tx).toBeDefined();
  if (!tx) throw new Error('Expected a signed transaction');
  expect(tx.ins[0].witness).toHaveLength(2);
  const recipientScript = Buffer.from(bitcoin.address.toOutputScript(destination));
  const changeScript = Buffer.from(bitcoin.address.toOutputScript(change));
  expect(tx.outs.find(output => recipientScript.equals(output.script))?.value).toBe(10_000n);
  expect(tx.outs.find(output => changeScript.equals(output.script))?.value).toBe(BigInt(12_000 - fee));
});
