import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import { sha256 } from '@noble/hashes/sha256';
import ecc from '../noble_ecc';
import { canonical, Document } from './crypto';
import { usesNativeMainnetWallet } from './mainnet-build';

const ECPair = ECPairFactory(ecc);
export interface WalletSigner {
  getID(): string;
  _getExternalAddressByIndex(index: number): string;
  _getInternalAddressByIndex(index: number): string;
  _getWIFbyAddress(address: string): string | false;
}
export interface Coin {
  txid: string;
  vout: number;
  address: string;
  value_sats: number;
}

// Network conversion preserves the witness script. It never changes the native wallet's network,
// balance, seed, Electrum configuration or transaction history. This module accepts regtest only.
export function demoAddresses(wallet: WalletSigner) {
  const native = wallet._getExternalAddressByIndex(0);
  const nativeChange = wallet._getInternalAddressByIndex(0);
  const convert = (address: string) => {
    const script = bitcoin.address.toOutputScript(address, bitcoin.networks.bitcoin);
    if (script.length !== 22 || script[0] !== 0 || script[1] !== 20) throw new Error('QProof demo requires a native SegWit BIP84 wallet');
    return bitcoin.address.fromOutputScript(script, bitcoin.networks.regtest);
  };
  return {
    native,
    nativeChange,
    address: convert(native),
    change_address: convert(nativeChange),
  };
}

/**
 * The regtest demo signer reads a wallet's private key, so it exists only in the regtest demo build: in a mainnet build it refuses before any key is read, so it can never sign a real
 * mainnet spend outside the sending lock.
 */
export const regtestSignerAvailable = () => !usesNativeMainnetWallet;

function withKey<T>(wallet: WalletSigner, regtestAddress: string, fn: (key: ReturnType<typeof ECPair.fromWIF>) => T): T {
  if (!regtestSignerAvailable()) throw new Error('The regtest demo signer is not part of mainnet builds');
  const a = demoAddresses(wallet);
  const nativeAddress = regtestAddress === a.address ? a.native : regtestAddress === a.change_address ? a.nativeChange : '';
  const wif = nativeAddress && wallet._getWIFbyAddress(nativeAddress);
  if (!wif) throw new Error('The selected wallet cannot sign this test address');
  const key = ECPair.fromWIF(wif, bitcoin.networks.bitcoin);
  try {
    const expected = bitcoin.payments.p2wpkh({
      pubkey: key.publicKey,
      network: bitcoin.networks.regtest,
    }).address;
    if (expected !== regtestAddress) throw new Error('Signing key does not match the reviewed address');
    return fn(key);
  } finally {
    key.privateKey?.fill(0);
  }
}

export function bindingMessage(serviceId: string, walletId: string, keyId: string, coin: Coin): string {
  const { txid, vout, address, value_sats } = coin;
  return (
    'Q-Proof Bitcoin binding v1\n' +
    canonical({
      service_id: serviceId,
      wallet_id: walletId,
      key_id: keyId,
      network: 'regtest',
      txid,
      vout,
      address,
      value_sats,
    })
  );
}

// BIP-322 simple native P2WPKH proof. BlueWallet's legacy signMessage produces BIP-137,
// which is deliberately not substituted for the BIP-322 proof required by the service.
export function signBinding(wallet: WalletSigner, coin: Coin, message: string): string {
  return withKey(wallet, coin.address, key => signP2wpkhBinding(key, coin.address, message, bitcoin.networks.regtest));
}

function signP2wpkhBinding(key: ReturnType<typeof ECPair.fromWIF>, address: string, message: string, network: bitcoin.Network): string {
    const tag = sha256(Buffer.from('BIP0322-signed-message'));
    const messageHash = sha256(Buffer.concat([tag, tag, Buffer.from(message, 'utf8')]));
    const toSpend = new bitcoin.Transaction();
    toSpend.version = 0;
    toSpend.addInput(new Uint8Array(32), 0xffffffff, 0, bitcoin.script.compile([bitcoin.opcodes.OP_0, messageHash]));
    const script = bitcoin.address.toOutputScript(address, network);
    toSpend.addOutput(script, 0n);
    const psbt = new bitcoin.Psbt({ network });
    psbt.setVersion(0);
    psbt.setLocktime(0);
    psbt.addInput({
      hash: toSpend.getHash(),
      index: 0,
      sequence: 0,
      witnessUtxo: { script, value: 0n },
    });
    psbt.addOutput({
      script: Buffer.from([bitcoin.opcodes.OP_RETURN]),
      value: 0n,
    });
    psbt.signInput(0, key, [bitcoin.Transaction.SIGHASH_ALL]);
    psbt.finalizeAllInputs();
    const witness = psbt.data.inputs[0].finalScriptWitness;
    if (!witness) throw new Error('Bitcoin ownership proof could not be finalized');
    return 'smp' + Buffer.from(witness).toString('base64');
}

export interface TestPayment {
  network: 'regtest';
  transaction_hex: string;
  txid: string;
  amount_sats: number;
  fee_sats: number;
  recipient: string;
  change: Coin;
  inputs: Coin[];
}

// Build the payment locally from signed, live Bitcoin observations. The backend does not
// supply a PSBT or receive keys. A fixed conservative fee and explicit outputs are reviewed.
export function preparePayment(wallet: WalletSigner, coins: Coin[], recipient: string, amount: number): TestPayment {
  const a = demoAddresses(wallet);
  const destination = bitcoin.address.toOutputScript(recipient, bitcoin.networks.regtest);
  if (destination.length !== 22 || destination[0] !== 0 || destination[1] !== 20) throw new Error('Unsupported demo recipient');
  if ([a.address, a.change_address].includes(recipient)) throw new Error('Use a different test recipient');
  if (!Number.isSafeInteger(amount) || amount < 10000 || amount > 100000000) throw new Error('Enter an amount between 0.0001 and 1 tBTC.');
  if (!coins.length || coins.length > 10 || new Set(coins.map(c => `${c.txid}:${c.vout}`)).size !== coins.length)
    throw new Error('Invalid test inputs');
  const fee = (12 + coins.length * 69 + 31 * 2) * 2;
  let total = 0;
  const psbt = new bitcoin.Psbt({ network: bitcoin.networks.regtest });
  psbt.setVersion(2);
  psbt.setLocktime(0);
  for (const coin of coins) {
    if (![a.address, a.change_address].includes(coin.address) || !/^[a-f0-9]{64}$/.test(coin.txid))
      throw new Error('Input is outside this wallet');
    if (!Number.isSafeInteger(coin.value_sats) || coin.value_sats <= 0 || !Number.isSafeInteger(coin.vout) || coin.vout < 0)
      throw new Error('Invalid test coin');
    total += coin.value_sats;
    psbt.addInput({
      hash: coin.txid,
      index: coin.vout,
      sequence: 0xfffffffd,
      witnessUtxo: {
        script: bitcoin.address.toOutputScript(coin.address, bitcoin.networks.regtest),
        value: BigInt(coin.value_sats),
      },
    });
  }
  const change = total - amount - fee;
  if (!Number.isSafeInteger(total) || total > 2100000000000000 || change < 546 || fee > amount / 10)
    throw new Error('Insufficient test balance including fees');
  psbt.addOutput({ script: destination, value: BigInt(amount) });
  psbt.addOutput({ address: a.change_address, value: BigInt(change) });
  coins.forEach((coin, index) => withKey(wallet, coin.address, key => psbt.signInput(index, key, [bitcoin.Transaction.SIGHASH_ALL])));
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  if (fee < tx.virtualSize() * 2) throw new Error('Final fee is below the reviewed fee rate');
  return {
    network: 'regtest',
    transaction_hex: tx.toHex(),
    txid: tx.getId(),
    amount_sats: amount,
    fee_sats: fee,
    recipient,
    inputs: coins.map(c => ({ ...c })),
    change: {
      txid: tx.getId(),
      vout: 1,
      address: a.change_address,
      value_sats: change,
    },
  };
}

export function coinScript(coin: Coin): string {
  return Buffer.from(bitcoin.address.toOutputScript(coin.address, bitcoin.networks.regtest)).toString('hex');
}

export function coinFromOutput(o: Document): Coin {
  const [txid, vout] = o.id.split(':');
  return {
    txid,
    vout: Number(vout),
    address: o.address,
    value_sats: o.value_sats,
  };
}
