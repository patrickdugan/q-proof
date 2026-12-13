# Security review: Q-Proof Cloud, app registry client, explorer (9 Dec 2026)

Scope: `qproof-cloud` (registry API, worker, CDK stack), the app's registry client
(`blue_modules/qproof/registry*.ts`, transaction screen, settings switch) and the explorer's registry views.
Method: code review against the trust model in RECEIPTS-AND-TRUST.md, plus tests for each fix. This is an internal
review by the same author as the code, not an independent audit.

## Fixed during the review

| # | Finding | Severity | Fix | Test |
| --- | --- | --- | --- | --- |
| 1 | Worker crash between writing a ledger event and moving the sequence counter would wedge the ledger forever (every later append hits the conditional write) or, after a restart, record the same receipt twice. | High | `append` repairs the counter from stored events and reuses an identical orphaned event. | "recovers from a crash…" |
| 2 | Same for a head stored before its height was saved: sealing would fail forever. | High | `seal` repairs the head counter first. | same |
| 3 | A single bad answer from both chain providers (e.g. a transient 404) would immediately revoke a valid record. | Medium | A reorg must be seen in two cycles at least 5 minutes apart; a recovery clears the suspicion. | "a provider glitch that recovers does not revoke" |
| 4 | Work queues read the oldest 500 recorded receipts, so after 500 records new ones would never be timestamped or re-checked for reorgs. | Medium | Reorg checks and stamping scan newest first. | covered by existing anchoring tests |
| 5 | A receipt rejected because its transaction did not confirm in 14 days could never be accepted again. | Low | Resubmission re-verifies and returns it to pending. | "rejected … can be submitted again" |
| 6 | The app pinned the registry key on first use only. | Low | `QPROOF_CLOUD_KEY_ID` ships the fingerprint with the app once the stack is deployed; TOFU remains the fallback. | release-flags test checks its format |
| 7 | QA switches (sample transactions, local registry URL) could ship in a release. | Medium | Kept in one file, guarded by a unit test that fails if they are on. | `qproof-release-flags.test.ts` |
| 8 | Build copy was missing `silent-payments`' own `@noble/secp256k1`, so that module bound to the wrong major version. | High (build) | Nested dependency restored; app tests pass. | `qproof-receipt-v2`, `qproof-mainnet-proof` |

## Checked and acceptable

- **Data minimisation.** The registry stores digest, txid, vout, value and issue time. The address, BIP-322
  witness (public key), ML-DSA key and signature are verified, then dropped; a test asserts none are stored.
  Access logs carry no IP addresses or bodies; Lambda logs carry no receipt content.
- **Input handling.** 16 KB request cap; canonical-JSON digest; txid/digest regexes on every path; feed cursor
  validated; raw transactions fetched by the server, never taken from the client; the app's own verifier runs
  server-side (drift test).
- **Abuse.** Only someone who can sign for a real confirmed output can submit; 4 receipts per output; API stage
  throttling (25 rps, 2 rps for POST), WAF per-IP rate limits and AWS common rules; API Lambda concurrency
  capped at 20, worker at 1.
- **Key custody.** ML-DSA-65 key in KMS (`ML_DSA_SHAKE_256`, RAW). Only the worker role may `kms:Sign`, with
  conditions on algorithm and message type; the API can only read the public key. Key and table are retained on
  stack deletion; table has PITR and deletion protection.
- **Least privilege.** The API role can write only receipt, output-counter, txid-index and stats items
  (`dynamodb:LeadingKeys`); it cannot write ledger events or heads.
- **OpenTimestamps.** Parser has size and depth limits; upgrades contact only allow-listed calendars (a proof
  cannot make the service fetch arbitrary URLs); a Bitcoin attestation counts only if it equals the block's
  Merkle root on both providers with 6 confirmations; at least two calendars must answer.
- **Explorer.** All dynamic text goes through `textContent`; links are built with `URLSearchParams`; CSP
  (`script-src 'self'`, `frame-ancestors 'none'`, no inline script), HSTS, nosniff, no-referrer, COOP;
  private S3 bucket behind CloudFront OAC; TLS 1.2+ on custom domains.
- **App.** Registry answers are verified on the device (head signature against the pinned key, Merkle
  inclusion, digest match) before showing "Recorded"; failures show as "failed verification", never as
  recorded. Publishing can be turned off and then sends nothing. Responses are size-capped and time-limited.

## Open risks (not fixed; owner decision or later work)

1. **Chain data trust.** Confirmations and block Merkle roots come from two public Esplora providers, not a
   self-validated header chain (accepted 7 Dec 2026). Collusion or compromise of both could record a fake
   confirmation or accept a false anchor.
2. **Split view.** The operator can show different ledgers to different clients. Heads are chained, signed and
   timestamped, but clients do not exchange heads yet.
3. **Signing key location.** By default the KMS key is created in the same account as the service; the key
   policy gives that account's administrators full control. Recommended: separate security account
   (`-c signingKeyArn=`), CloudTrail alerts on `kms:Sign` outside the worker role, yearly rotation.
4. **Public linkage.** The explorer publicly marks transactions as Q-Proof users'. Publishing is on by default
   (owner decision pending; it can be switched off per device).
5. **Public-key exposure to the operator.** To verify a receipt the registry briefly sees the output's public
   key. It is not stored or logged, but a compromised API Lambda could capture keys of unspent outputs.
6. **API compromise.** A compromised API role could mark receipts "recorded" in the feed without a ledger entry.
   The app and the explorer's proof check would not accept them, but the feed badge would. A later fix is to
   derive feed status from ledger events only.
7. **OpenTimestamps interoperability** is round-trip tested here but not yet checked against the official
   `ots` client.
8. **Existing regtest service** (`backend/qproof`, EC2 template) was not part of this review; its own
   SECURITY.md and REVIEW-READINESS.md still apply.

## Type C chain of custody (added 9 Dec 2026)

Reviewed: `blue_modules/qproof/custody.ts` (shared by app, registry and explorer), `custody-store.ts` (app),
`Registry.submitCustody` / `custodyByTxid` and the `/v1/custody` routes.

What holds:
- **Nothing is trusted from the registry.** Wallets and the explorer verify every link to its Type B roots
  themselves: ML-DSA signatures, that each claimed input is really spent by the transaction, that values match
  Bitcoin, that each grant names the key that signs the next link, and the fan-out allocation.
- **No forged ownership.** A link only carries Q-Proof value from inputs whose proof names the signer's key
  (a Type B receipt bound by the Bitcoin key, or an earlier grant to that key). Tests cover a wrong signer,
  a recipient using a key the previous link did not name, inflated values, unspent inputs, missing outputs,
  a wrong split and tampering after signing.
- **Bounded work.** Chains are checked to a depth of 64 with memoization, bundles are capped at 1 MB and 256
  proofs, and the submit route is throttled like receipt submission.

Residual risks:
1. **Sender equivocation.** A sender can sign two different links for the same payment (say, one naming the
   recipient and one naming a key of its own). Each verifies on its own. The registry keeps only the first link
   per sender per transaction, but a link passed around by hand can still conflict. A recipient who wants
   certainty can also make a Type B receipt for the output, which needs the output's Bitcoin key.
2. **Published proofs include public keys.** A custody bundle carries the receipts behind it, with their
   public keys and signatures, so the recipient can verify it. With publishing on, these become public.
   The Settings note says so.
3. **Chains end at plain addresses.** A payment request without `qproof=` (any non-Q-Proof wallet) ends the
   chain at that payment; the sender's screen says so.
4. **Recipient key in the payment request** is as trustworthy as the address next to it: an attacker who can
   swap one can swap both, so this adds no new risk.
