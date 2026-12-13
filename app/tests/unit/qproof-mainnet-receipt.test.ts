import { Transaction, address } from 'bitcoinjs-lib';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { signMainnetBinding } from '../helpers/qproof-legacy-sign';
import { identity, sign } from '../../blue_modules/qproof/crypto';
import { binding, RECEIPT_CONTEXT, verifyMainnetReceipt, type MainnetClaim } from '../../blue_modules/qproof/mainnet-receipt';

test('binds a Bitcoin output to a separate ML-DSA-65 key and rejects tampering', async () => {
  const wallet = new HDSegwitBech32Wallet();
  await wallet.generateFromEntropy(new Uint8Array(32).fill(83));
  const receiving = wallet._getExternalAddressByIndex(0);
  const tx = new Transaction();
  tx.addInput(new Uint8Array(32), 0xffffffff);
  tx.addOutput(address.toOutputScript(receiving), 7216n);
  const seed = new Uint8Array(32).fill(31);
  const claim: MainnetClaim = { format: 'qproof-mainnet-output-v1', network: 'mainnet', txid: tx.getId(),
    vout: 0, address: receiving, value_sats: 7216, qproof_key: identity(seed).public_key };
  const bitcoin_signature = signMainnetBinding(wallet, receiving, binding(claim));
  const qproof_signature = sign(seed, { claim, bitcoin_signature }, RECEIPT_CONTEXT);
  const receipt = { claim, bitcoin_signature, qproof_signature };
  expect(verifyMainnetReceipt(receipt, tx.toHex())).toBe(true);
  expect(verifyMainnetReceipt({ ...receipt, claim: { ...claim, value_sats: 7217 } }, tx.toHex())).toBe(false);
  expect(verifyMainnetReceipt({ ...receipt, qproof_signature: bitcoin_signature }, tx.toHex())).toBe(false);
  const other = identity(new Uint8Array(32).fill(32));
  const replaced = { ...claim, qproof_key: other.public_key };
  const resigned = sign(new Uint8Array(32).fill(32), { claim: replaced, bitcoin_signature }, RECEIPT_CONTEXT);
  expect(verifyMainnetReceipt({ ...receipt, claim: replaced, qproof_signature: resigned }, tx.toHex())).toBe(false);
  const wrongTx = tx.clone();
  wrongTx.locktime = 1;
  expect(verifyMainnetReceipt(receipt, wrongTx.toHex())).toBe(false);
});
