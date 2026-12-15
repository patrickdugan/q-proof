# Q-Proof core verifier

The core decides one question for a wallet, a buyer or the explorer: **does the Q-Proof value shown on this
output trace back to an owner who committed to a post-quantum shadow key before their Bitcoin key was
exposed?** Everything else in Q-Proof (apps, server, explorer) asks the core.

Each source file opens with its part of the specification, its invariants (INV) and
informal proofs; this file indexes them and states the assumptions they rest on.

## The objects

| Object | What it says | Signed by | File |
|---|---|---|---|
| Type B receipt | output O is bound to shadow key K | O's secp256k1 key (BIP-322) and K (SLH-DSA-SHA2-128f; ML-DSA-65 for keys made before the switch) | `receipt.ts` |
| Timestamp anchor | the receipt existed before block h | nobody: an OpenTimestamps proof checked against headers | `ots.ts`, `anchor.ts` |
| Type C custody link | transaction t passes Q-Proof value from K to the recipients' keys | K (SLH-DSA-SHA2-128f, or ML-DSA-65 for older keys) | `custody.ts` |
| Registry record | the registry logged a receipt | the registry's pinned ML-DSA-65 key | `registry.ts` |

## The answer

`verifyCustody(link, source, policy, {txid, vout})` reports on exactly the output the caller shows:

- **standing**: all the Q-Proof value claimed for the output traces to roots with standing, through
  transactions confirmed at least `minConfirmations` deep;
- **partial**: some of it does (`standing_sats` < `claimed_qproof_sats`);
- **signed**: every signature and amount checks, but no value has standing (for example, an unconfirmed
  spend, an untimestamped root, or a root superseded by an earlier receipt for another key);
- **invalid**: something does not check, or the proof is for another transaction or recipient.

`as_of_height` gives the block from which the standing holds: the latest anchor among the roots that
contribute standing.

## Invariants

| | Statement | File |
|---|---|---|
| INV 1 | canonical JSON is injective | canonical.ts |
| INV 2 | signatures are domain-separated by context; the two fingerprints differ by their objects' keys (after the salt, for two-hash fingerprints) | hash.ts |
| INV 3 | a shadow-key signature (SLH-DSA or ML-DSA) never verifies under another context | shadow-key.ts |
| INV 4 | objects for one network never verify on another | network.ts |
| INV 5 | a receipt's two signatures bind it to its output and key (v4: by a wallet's signed-message signature) | receipt.ts |
| INV 6 | timestamp messages are computed from the proof, from the expected digest | ots.ts |
| INV 7 | timestamps use SHA-256, append and prepend only | ots.ts |
| INV 8 | mainnet headers link, carry proof of work and follow Bitcoin's difficulty rule | headers.ts |
| INV 9 | anchor heights are derived from proof and headers, never copied from a field | anchor.ts |
| INV 10 | confirmations are proven by a Merkle branch to a header | spv.ts |
| INV 11 | at most one shadow key has standing for an output | standing.ts |
| INV 12 | standing depends on the set of receipts, never their order or signer-chosen fields | standing.ts |
| INV 13 | links conserve value under the fan-out rule | custody.ts |
| INV 14 | 0 ≤ standing ≤ claimed ≤ value, for every output | custody.ts |
| INV 15 | a verdict is about the output the caller shows, and no other | custody.ts |
| INV 16 | one work budget covers links, roots and competing receipts; oversize data is refused | custody.ts |
| INV 17 | registry heads verify only under the pinned registry key | registry.ts |
| INV 18 | registry inclusion proofs follow the tree shape exactly | registry.ts |
| INV 19 | a registry record is accepted only for the fingerprint the verifier computed from the proof it holds | registry.ts |
| INV 20 | header trust is declared; mainnet refuses unvalidated headers | headers.ts, policy.ts |
| INV 21 | policy values are checked; at least one confirmation is always required | policy.ts |
| INV 22 | two transfers of the same coins by one sender, seen together, invalidate each other; other keys cannot veto | custody.ts |
| INV 23 | a payee counts a grant only for an output that pays a script it controls | custody.ts |
| INV 24 | a block before the checkpoint counts only through raw headers that link, hash by hash, back from a pinned block hash (one pinned every 2016 blocks); and a root whose own block cannot be shown counts as confirmed no later than a confirmed transaction that spends its exact txid | history.ts, custody.ts |

## Theorems

**THM 1 (no takeover after compromise), `standing.ts`.** Suppose an owner timestamps a receipt binding output O
to key K at block h, and an attacker learns O's secp256k1 key only after block h is mined. Then no other key
gets standing for O at a verifier whose cutoff is at or below the last block before the compromise, or whose
source holds the owner's receipt.

**THM 2 (the owner keeps standing), `standing.ts`.** Under the same conditions, the owner's receipt has
standing, provided the owner bound O to no second key.

**THM 3 (standing is sound), `custody.ts`.** If an output has standing, then every link back to its roots is
signed by the shadow key the previous step granted, every transaction is confirmed, and every root has
standing. Together with THM 1: an attacker who learns secp256k1 keys after the honest roots are timestamped
cannot create standing without forging a shadow-key signature.

## Assumptions

- **A1.** Shadow-key signatures are unforgeable against quantum attackers: SLH-DSA-SHA2-128f (FIPS 205, NIST category 1), whose security rests only on SHA-256, for new keys; ML-DSA-65 (FIPS 204, NIST category 3) for keys made before the switch. A key's DER encoding fixes its algorithm.
- **A2.** SHA-256 second preimages cost about 2^128 work, quantum attackers included. This is what dates a
  timestamp.
- **A2b.** For records with two-hash fingerprints (receipt v5, custody v3): finding two different records with
  the same SHA-256 and the same SHA3-256 at once is at least as hard as the harder of the two collision searches.
  The two hashes are unrelated designs, so a cryptanalytic break of one does not carry over to the other.
- **A3.** The verifier's header chain is Bitcoin's. For mainnet it is checked from a pinned checkpoint
  (INV 8). Picking the heaviest chain is the caller's job, with the core's switchToHeavier: the app follows a
  reorg only to a branch with more work and stops answering from a chain it could not refresh for 30 minutes;
  the explorer rebuilds from the checkpoint when its source's block at the cached tip differs. Each uses one
  source at a time, so a source that withholds new blocks can delay, but not forge, what the verifier sees.
  Test networks take headers from the configured source.
- **A4.** Settled as option A: standing comes only from the verifier's own
  cutoff (S5). A source's claim to hold every receipt for an output never grants standing; it can only
  help rule an attacker out (THM 1 (ii)). Wallets and the explorer set the cutoff to the declared Q-Day
  height once there is one, and until then to their own validated chain tip, meaning "standing as of now".
  Condition (ii) is a source that holds every published receipt for the output. A verifier with neither
  can be shown an attacker's chain: the model run shows exactly when (VERIFICATION.md, P6).
- **A5.** An owner binds each output to one shadow key. Two keys, timestamped in the same block, tie, and
  neither stands.

## What Q-Proof does not do

Bitcoin's rules are unchanged. Anyone holding an output's secp256k1 key can still spend it, and that spend
confirms. The core tells a checking wallet or buyer whether value has standing, so they can decline value
that does not. That is the whole mechanism.

## Compatibility

New receipts are v5 and new custody links v3 (below). Receipts already made by the shipped apps (mainnet v1,
v2), v3 and v4 receipts, and custody links v1 and v2 verify unchanged; a link may name an older receipt or link
by its one-hash fingerprint; a test checks this against the shipped code's own fixtures. Callers change: they must pass a
policy, a header source and the output they show, and read the verdict, never a bare `ok`.

## Fingerprint-only registry

Registry nodes are untrusted record-keepers. They receive only the stamp digest of a receipt or custody proof (its
SHA-256 fingerprint for older formats; SHA-256 of its 64-byte two-hash fingerprint for receipt v5 and custody v3),
never the proof, so no node ever sees an owner's Bitcoin public key (which a quantum attacker would need),
address, shadow key or signature. The full proof stays with the payer and travels payer to payee; any surviving
copy of the proof, with any surviving copy of its timestamp, is enough to check it. Consequences:

- The server no longer verifies receipts or custody chains, stores them, or serves them; there is nothing on it to
  leak. Its signed ledger says only "this fingerprint was received at this time", and its OpenTimestamps proof says
  only "these 32 bytes existed by this block". Both are checked by the wallet, never trusted (INV 6 to INV 9,
  INV 17 to INV 19).
- A registry cannot vouch that no rival receipt exists for an output, so `complete` comes only from a verifier
  cutoff: assumption A4 is settled as option A.
- Ledger events carry no txid, output or value, so there is nothing to revoke on a reorg; the anchor height check
  (minimum depth) is what guards against reorgs.

## Receipts signed by the wallet (format v4)

A v4 receipt lets any wallet's ordinary "sign message" make the Bitcoin half of a commitment, so the Q-Proof
code never holds or sees a Bitcoin private key.

- The signed text is one short ASCII line, 75 characters: `Q-Proof v4 ` followed by the SHA-256 (hex) of
  `QPROOF/OUTPUT/v4/BIND\n` and the canonical claim. Every wallet's message box can sign it, Coldcard's
  240-character limit included, and it cannot be changed by line endings or character encoding. The hash
  covers every claim field, the full shadow key included.
- The Bitcoin signature may be BIP-322 (as before) or a 65-byte signed-message signature (BIP-137, or the
  Electrum form) with a compressed-key header (31-34 or 39-42) and low S. The key it recovers must be the
  P2WPKH key of the claimed output (INV 5, clauses (b') and (c')).
- The shadow-key signature covers the exact Bitcoin signature string, so the signature's second encoding
  cannot be used to make another valid receipt.
- Like every receipt, a v4 receipt reveals the output's public key to whoever holds it. Receipts stay on the
  owner's device; helper servers receive only the receipt's fingerprint.

Checked against signatures made by bitcoinjs-message 2.2.0, the library BlueWallet's signMessage uses: 40 of
40 verify. The app's verifier and the core agree on core-made and app-made v4 receipts, and both reject
high-S signatures and every tampered field tried.

## Two-hash salted fingerprints (receipt v5, custody v3)

Everything Q-Proof hashes itself, and that collisions could matter for, now uses SHA-256
and SHA3-256 side by side; Bitcoin's own hashes, OpenTimestamps paths and SLH-DSA's internal hash stay as their
standards fix them. Identifiers already on SHA-384 (key ids, wallet ids, the registry ledger tree) are unchanged.

- **Fingerprint.** fingerprint = SHA-256(salt || record) || SHA3-256(salt || record), 64 bytes, 128 hex (hash.ts,
  `fingerprintHex`). The record is the same canonical JSON as before ({claim, bitcoin_signature, qproof_signature}
  for receipts, {transfer, signature} for links). The two halves are kept side by side, never XORed or mixed. A
  collision of the pair is a collision of both hashes at once (A2b).
- **Salt.** A secret 32-byte value, stored as a field of the claim (v5) or transfer (v3), so both signatures
  cover it and it travels and is backed up with the record. It is derived, never drawn from a device random
  number generator: salt = KMAC256 (NIST SP 800-185) keyed with the shadow-key seed, over `receipt` and the
  output (txid:vout) or `link` and the transaction id, customization `QPROOF/SALT/v1` (`deriveSalt`). So the 24
  recovery words regenerate every salt. KMAC256 is a pseudorandom function built on Keccak: a salt, published
  with its record when the record is shared, reveals nothing about the seed or about any other salt, and the
  seed's protection rests on Keccak, not on SHA-256. The salt has a fixed length, so where it ends and the
  record begins is unambiguous. With it, anyone holding only a fingerprint (the registry, a calendar, an
  explorer) cannot test guesses about the record against the fingerprint. The salt hides; it does not bind:
  the owner chooses the seed, so collision resistance against a dishonest owner rests on the two hashes alone.
- **Signed line (v5).** The Bitcoin key signs `Q-Proof v5 ` followed by SHA-256 and SHA3-256 (hex, side by side) of
  the claim's 32 salt bytes followed by `QPROOF/OUTPUT/v5/BIND\n` and the canonical claim (salt first, as in every
  Q-Proof two-hash): 139 ASCII characters, within Coldcard's 240.
  Otherwise v5 is v4 (BIP-322 or a 65-byte signed-message signature; INV 5 (b') and (c')).
- **References.** A link names each input's proof by its fingerprint: 128 hex for v5 and v3, 64 hex for older
  records (`DIGEST`).
- **Timestamps.** OpenTimestamps starts from a 32-byte SHA-256 file digest, so a two-hash fingerprint is stamped as
  a 64-byte file: stamp digest = SHA-256 of the fingerprint's 64 bytes (`stampDigest`); the standard `ots` tools
  verify it unchanged. The anchor's `digest` field is the stamp digest. A second receipt reaching the same block
  needs a second preimage of SHA-256 on a 64-byte value that is itself a hash output, or a full two-hash
  collision; the path into Bitcoin rests on SHA-256 as every Bitcoin timestamp does.
- **What it does not change.** Hiding of a record held by its owner rests on encryption on the device; the salt
  protects fingerprints that leave it. A v5 receipt still reveals the output's public key to whoever holds the
  receipt.

