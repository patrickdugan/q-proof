# Networks, the core in the app, and backups

Branch `network-choice`, 10 Dec 2026. It builds on `hashed-commit` and adds three things.

## 1. Choosing a network

Settings → General → Bitcoin network offers three choices:

| Network | Coins | Sending | Default |
|---|---|---|---|
| Signet | test coins, no value | always on | yes |
| Testnet4 | test coins, no value | always on | |
| Bitcoin's main network | real bitcoin | locked until the acknowledgment is typed | |

- **When it takes effect.** A new choice applies at the next start, so the whole session sees one network.
- **Separate storage.** Each network keeps its own wallets, transaction cache, receipts, custody links and registry pin. On the main network, storage keys are unchanged, so existing wallets and receipts stay where they are. Test networks prefix their keys (`signet:…`, `testnet4:…`); see `blue_modules/qproof/network.ts`, `storageKey`.
- **Addresses.** Test networks use `tb1…` addresses and coin type 1 (`m/84'/1'/0'`).
- **The sending lock.** It applies on the main network only (`mainnet-lock.ts`).
- **Electrum servers.** Signet uses `mempool.space:60602` and `electrum.emzy.de:53002`; testnet4 uses `mempool.space:40002`. A preferred server saved in Settings is used on the main network only.
- **Registry.** Each network has its own registry deployment (`registry-config.ts`). The app refuses a registry whose `/v1/service` names another network.
- **Explorer.** `?net=signet` or `?net=testnet4` selects a network, and clicking the network badge in the header switches between them. On the main network, headers are validated from the pinned checkpoint. On test networks they are taken from Esplora as given, which the core allows off the main network only.

## 2. The app verifies with the core

The app now carries a byte-for-byte copy of `core/src`, in `app/blue_modules/qproof/core`, made by `app/scripts/sync-qproof-core.mjs`. A unit test fails if the copy drifts.

The core now does all of the app's checking:
- **Receipts.** `mainnet-receipt.ts` calls the core's `verifyReceiptSignatures`.
- **Custody links.** `custody-store.ts` calls the core's `verifyCustody`, with a ChainSource built in `core-chain.ts`:
  - **Main network:** headers are validated from the checkpoint (height 977,760), synced from Electrum and cached on the device.
  - **Every network:** transactions come from Electrum with their Merkle branches, so the core checks confirmations itself.
  - **Proofs:** they come from this device.
- **What the wallet shows.** A received coin shows the core's verdict: standing, partial, or signed only (not yet confirmed and timestamped back to its receipt).
- **Building transfers.** New transfers are built by the core: custody v1 on the main network, v2 on test networks.

The old app verifier is gone. The server's `src/vendor` keeps frozen copies of it only to build test fixtures.

## 3. Q-Proof backup

Settings → General → Q-Proof backup exports one encrypted file holding this network's receipts, custody links and their indexes, and restores one (`blue_modules/qproof/backup.ts`).

- **Encryption.** XChaCha20-Poly1305 with a key derived by HKDF-SHA256 from a wallet's shadow-key seed. The shadow key's 24 recovery words therefore open the file, and nothing else does.
- **Never in a backup:**
  - the shadow seed;
  - the sending acknowledgment, which is typed on each device;
  - the network choice;
  - the header cache.
- **Restoring.** A restore adds and merges; it never deletes. The core checks every restored proof again whenever it is used.

## Still to do

- **Test on a phone.** Try signet end to end on a real phone: receive test coins, commit, send, check custody.
- **Show the network everywhere.** Settings shows it today; put it on every screen as well.
- **Watch-only export on test networks.** It still shows `zpub`; the standard prefix there is `vpub`.
- **Lightning and Ark on test networks.** Their payments need the mainnet acknowledgment on every network setting, since their accounts carry real value. Hide them on test networks, or point them at test servers.
- **Registries.** Deploy one registry per network, then fill in `registry-config.ts`.
- **Electrum servers.** Confirm the test-network servers answer from the phone.
