# Security

Q-Proof is maintained by standing convention: anyone may review, fix and release it, and users choose which versions to run.

The Q-Proof app cannot send bitcoin. It never gets your Bitcoin private keys and can be air-gapped from them. Signing a commitment with the app reveals your coin's Bitcoin public key to the app. Keep that Bitcoin public key unpublished until you spend your bitcoin.

Keep your own proofs, with encrypted backups. The app keeps its own copy of every receipt and checks it itself, so a helper server can fail to return a receipt but cannot forge one.

The example integrated wallet, a modified BlueWallet offered as is, shows what Q-Proof can look like built into a wallet. Sending bitcoin in that wallet runs on test networks until the wallet passes an outside audit.

Report problems publicly as GitHub issues. For a problem that could put funds at risk, report it privately to CERT/CC, which coordinates disclosure.
