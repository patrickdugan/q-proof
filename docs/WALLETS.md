# Wallets that sign deterministically

When your wallet signs the Q-Proof commitment line with Sign Message, the signature reveals the public key of the coin's address. A wallet that signs deterministically gives the identical signature every time it signs the same line with the same key. With such a wallet, the signature can be made again at spend time, so it need not be stored at all.

This list records wallets that people have tested. Add a row when you test one.

## How to test

1. Sign the same Q-Proof commitment line twice with the same address.
2. Compare the two signatures character by character.
3. If they are identical, the wallet signed deterministically on that firmware or software version.

Repeat the test after any firmware or software update.

## Tested wallets

| Wallet | Firmware or software version | Address type | Identical signatures? | Tested by | Date |
|---|---|---|---|---|---|
| | | | | | |

## Background

- Most wallets sign the older Bitcoin message format (BIP-137 and its relatives) with RFC 6979, which is deterministic. Trezor has used RFC 6979 since 2013. Wallets built on Bitcoin Core's signing library, libsecp256k1, use it by default.
- BitBox02 and Blockstream Jade mix extra randomness from the host computer into their signatures (anti-klepto, also called anti-exfil). Their signatures differ every time.
- Taproot (Schnorr) signatures usually mix in fresh randomness, as BIP-340 recommends. A Taproot address already shows its public key on the Timechain, so a Taproot signature reveals nothing new.
