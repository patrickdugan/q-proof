# Q-Proof Explorer

A read-only Bitcoin mainnet explorer with shareable transaction, address and block links. Searches go directly to the [Blockstream Esplora API](https://github.com/Blockstream/esplora/blob/master/API.md) and are visible to that provider.

On a transaction page, anyone can check a Q-Proof receipt or a chain of custody in the browser:

- **Receipt**: the output's Bitcoin key and the Q-Proof key both signed it, and its Bitcoin timestamp is in a block, checked against block headers this browser validates itself.
- **Chain of custody**: every link, signature and amount back to the original receipts, checked against Bitcoin.
- **Registry**: optionally, a receipt's fingerprint is looked up and its signed ledger proof checked.

All of these verdicts come from the Q-Proof core (`../core`), bundled by `npm run build` into `dist/receipt-verifier.js` from `src/verifier.ts`. The explorer adds no verification logic of its own. Its invariants (EXP 1 to 4) are written at the top of `src/verifier.ts`:

- block headers are validated from a pinned checkpoint, so a dishonest data source can only make a check fail, never pass;
- every check fails closed;
- receipts and custody proofs never leave the browser.

The first check on a visit validates the block headers since the checkpoint (about 170 requests to Esplora; then they are kept in the browser).

`npm test` runs the lookup, API and verifier tests (the verifier tests use the core's fixtures). `npm start` serves the site at http://127.0.0.1:4181. Deploy `dist/` on any HTTPS static host, with the registry served at `/v1` on the same origin. No API credentials, wallet keys or write endpoints are needed.

Before launch: set `PINNED_REGISTRY_ID` in `src/verifier.ts` to the deployed registry's key fingerprint, and rebuild.
