/**
 * Address-type modules: everything in the core that depends on a coin's address type lives here, one small
 * module per type. Each says which output scripts it covers, which signed-message headers (ecc.ts) its owner's
 * wallet may use, and how a recovered public key rebuilds the output. Timestamps, standing and custody never
 * look at the address type, so adding a type means adding one module here, with its own tests
 * (test/single-key-types.test.ts), and reviewing that module alone.
 *
 * Headers (BIP-137 and the Electrum form): 27-30 uncompressed key, 31-34 compressed key (many wallets use these
 * for every single-key type), 35-38 P2SH-wrapped P2WPKH, 39-42 native P2WPKH.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { bitcoinParams, type Network } from './network';

export interface AddressTypeModule {
  /** Short name, as the apps show it. */
  name: 'p2wpkh' | 'p2pkh' | 'p2sh-p2wpkh';
  /** Whether this module covers the output script (by its exact template). */
  covers(script: Uint8Array): boolean;
  /** Whether a signed-message header fits this type. */
  header(h: number): boolean;
  /** The payment a recovered key (33-byte compressed, or 65-byte uncompressed for 27-30) would make. */
  payment(pubkey: Uint8Array, network: Network): bitcoin.Payment;
}

const P2WPKH: AddressTypeModule = {
  name: 'p2wpkh',
  covers: s => s.length === 22 && s[0] === 0x00 && s[1] === 0x14,
  header: h => (h >= 31 && h <= 34) || (h >= 39 && h <= 42),
  payment: (pubkey, network) => bitcoin.payments.p2wpkh({ pubkey, network: bitcoinParams(network) }),
};

const P2PKH: AddressTypeModule = {
  name: 'p2pkh',
  covers: s => s.length === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac,
  header: h => h >= 27 && h <= 34,
  payment: (pubkey, network) => bitcoin.payments.p2pkh({ pubkey, network: bitcoinParams(network) }),
};

/** P2SH can hold any script; this module covers only the single-key wrap, and the rebuilt script must match. */
const P2SH_P2WPKH: AddressTypeModule = {
  name: 'p2sh-p2wpkh',
  covers: s => s.length === 23 && s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87,
  header: h => h >= 31 && h <= 38,
  payment: (pubkey, network) =>
    bitcoin.payments.p2sh({ redeem: bitcoin.payments.p2wpkh({ pubkey, network: bitcoinParams(network) }), network: bitcoinParams(network) }),
};

/** The modules in this release. To add a type, add its module here. */
export const ADDRESS_TYPES: readonly AddressTypeModule[] = [P2WPKH, P2PKH, P2SH_P2WPKH];

/** The module covering this output script, or undefined if its type cannot be committed yet. */
export const addressTypeOf = (script: Uint8Array): AddressTypeModule | undefined => ADDRESS_TYPES.find(m => m.covers(script));
