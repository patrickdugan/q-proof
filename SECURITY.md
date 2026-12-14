# Security

Q-Proof is maintained by standing convention: anyone may review, fix and release it, and users choose which versions to run.

The Q-Proof app cannot send bitcoin. It never gets your Bitcoin private keys and can be air-gapped from them. Signing a commitment with the app reveals your coin's Bitcoin public key to the app. Keep that Bitcoin public key unpublished until you spend your bitcoin.

Keep your own encrypted backups of complete receipts, custody proofs and their verified timestamp evidence. Retain the shadow-key recovery material and the signature algorithm used for the original identity, including for older ML-DSA commitments. Verify that recovery reproduces the expected public-key fingerprint before relying on it. The app checks proofs locally, and a retained receipt with a usable timestamp can be checked without the helper server.

A signed registry record is evidence of a registry observation. Historical standing also requires the applicable timestamp, chain and verifier-policy checks. Q-Proof does not change Bitcoin's spending rules or reverse a confirmed payment.

The example integrated wallet, a modified BlueWallet offered as is, shows what Q-Proof can look like built into a wallet. Sending bitcoin in that wallet runs on test networks until the wallet passes an outside audit.

Report problems publicly as GitHub issues. For a problem that could put funds at risk, report it privately to CERT/CC, which coordinates disclosure.
