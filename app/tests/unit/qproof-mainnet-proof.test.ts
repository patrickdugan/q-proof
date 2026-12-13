import AsyncStorage from '@react-native-async-storage/async-storage';
import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import * as electrum from '../../blue_modules/BlueElectrum';
import { signMainnetBinding } from '../helpers/qproof-legacy-sign';
import { identity, sign } from '../../blue_modules/qproof/crypto';
import { cachedMainnetProof, importMainnetProof, readMainnetProof } from '../../blue_modules/qproof/mainnet-proof';
import { binding, RECEIPT_CONTEXT, type MainnetClaim } from '../../blue_modules/qproof/mainnet-receipt';

jest.mock('../../blue_modules/BlueElectrum', () => ({ ensureConnected: jest.fn(), getConfirmedBlockHeight: jest.fn(), multiGetTransactionByTxid: jest.fn() }));

it('only shares a verified receipt between the sender and recipient views of the same transaction', async () => {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(83));
  const receiving = wallet._getExternalAddressByIndex(0);
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32), 0xffffffff);
  tx.addOutput(address.toOutputScript(receiving), 7216n);
  const txid = tx.getId();
  const seed = new Uint8Array(32).fill(31);
  const claim: MainnetClaim = { format: 'qproof-mainnet-output-v1', network: 'mainnet', txid, vout: 0,
    address: receiving, value_sats: 7216, qproof_key: identity(seed).public_key };
  const bitcoin_signature = signMainnetBinding(wallet, receiving, binding(claim));
  const receipt = { claim, bitcoin_signature, qproof_signature: sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT) };

  jest.mocked(electrum.ensureConnected).mockResolvedValue(true);
  jest.mocked(electrum.getConfirmedBlockHeight).mockResolvedValue({ height: 100, tip: 103 });
  jest.mocked(electrum.multiGetTransactionByTxid).mockResolvedValue({ [txid]: tx.toHex() });
  await expect(importMainnetProof(txid, JSON.stringify({ ...receipt, claim: { ...claim, value_sats: 7000 } }))).rejects.toThrow('could not be verified');
  expect(cachedMainnetProof('sender', txid)).toBeNull();
  await expect(importMainnetProof(txid, JSON.stringify(receipt))).resolves.toEqual(receipt);
  expect(cachedMainnetProof('sender', txid)).toEqual(receipt);
  expect(cachedMainnetProof('recipient', txid)).toEqual(receipt);
  await expect(readMainnetProof('other-wallet', 'a'.repeat(64))).resolves.toBeNull();
  expect(await AsyncStorage.getItem('qproof-mainnet-shared-receipt-v1:' + txid)).not.toBeNull();
});
