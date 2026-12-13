import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import { sha256 } from '@noble/hashes/sha256';
import ecc from '../../blue_modules/noble_ecc';

const ECPair = ECPairFactory(ecc);

/**
 * Test-only: the BIP-322 "simple" signature that v1/v2 receipts carry ('smp' + witness). The app no longer
 * makes these (v4 receipts are signed with the wallet's own Sign Message), but it still verifies them, so the
 * tests keep a way to produce them.
 */
export function signMainnetBinding(wallet: { _getWIFbyAddress(address: string): string | false }, address: string, message: string): string {
  const wif = wallet._getWIFbyAddress(address);
  if (!wif) throw new Error('This wallet does not control the selected Bitcoin output');
  const key = ECPair.fromWIF(wif, bitcoin.networks.bitcoin);
  const network = bitcoin.networks.bitcoin;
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
  psbt.addInput({ hash: toSpend.getHash(), index: 0, sequence: 0, witnessUtxo: { script, value: 0n } });
  psbt.addOutput({ script: Buffer.from([bitcoin.opcodes.OP_RETURN]), value: 0n });
  psbt.signInput(0, key, [bitcoin.Transaction.SIGHASH_ALL]);
  psbt.finalizeAllInputs();
  const witness = psbt.data.inputs[0].finalScriptWitness;
  if (!witness) throw new Error('Bitcoin ownership proof could not be finalized');
  return 'smp' + Buffer.from(witness).toString('base64');
}
