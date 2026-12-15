# QPROOF-CONTRACTS-06: Independent Security Audit Checklist & Protocol Registry

This document provides an external security reviewer with an exact map of every cryptographic domain, FIPS 205 signing context, binary frame decoder, resource limit, trust boundary, and known non-goal in the opt-in `core/src/contracts/` library.

## 1. Production Isolation Invariant

Verify with `git diff origin/research/contract-lifecycle-01 -- core/src/`:
- `core/src/index.ts` and all top-level `core/src/*.ts` files are **unchanged**.
- Type B receipt formats, Type C custody accounting, production wallets, and lockfiles are **unchanged**.
- `core/sim/contract_range_archive.py` (STATE-05 POSIX reference) is **unchanged**.
- Zero dependency on EspressoVM, QproofVM, BitVM, or any external VM backend.

## 2. Complete Domain-Separation & Signing-Context Registry

All 12 FIPS 205 SLH-DSA-SHA2-128f signing contexts are pairwise disjoint ASCII strings (`<= 255` bytes) verified in [contracts-security-audit.test.ts](../core/test/contracts-security-audit.test.ts):

| FIPS 205 Context | Signed Object Format | Signers | File |
|---|---|---|---|
| `QPROOF/STATE-BATCH/v1` | `qproof-state-batch-v1` | Fixed 2-party roster | `core/src/contracts/range.ts` |
| `QPROOF/STATE-HEAD/v1` | `qproof-state-head-v1` | Fixed 2-party roster | `core/src/contracts/range.ts` |
| `QPROOF/STATE-DIRECT/v1` | `qproof-state-direct-v1` | Fixed 2-party roster | `core/src/contracts/range.ts` |
| `QPROOF/STATE-RANGE/v2` | `qproof-state-range-v2` | Fixed 2-party roster | `core/src/contracts/range.ts` |
| `QPROOF/STATE-RANGE/v3` | `qproof-state-range-v3` | `k`-of-`n` (`1..16`) roster | `core/src/contracts/quorum-rollover.ts` |
| `QPROOF/CATALOG-CHECKPOINT/v1` | `qproof-catalog-checkpoint-v1` | Independent authority key | `core/src/contracts/codec.ts` |
| `QPROOF/CAPACITY-EXPANSION/v1` | `qproof-capacity-expansion-v1` | Fixed 2-party roster | `core/src/contracts/range.ts` |
| `QPROOF/CONTRACT-ROLLOVER-OUT/v1` | `qproof-contract-rollover-v1` | Outgoing `k`-of-`n` roster | `core/src/contracts/quorum-rollover.ts` |
| `QPROOF/CONTRACT-ROLLOVER-IN/v1` | `qproof-contract-rollover-v1` | Incoming `k`-of-`n` roster | `core/src/contracts/quorum-rollover.ts` |
| `QPROOF/P2TR-ENROLLMENT/v1` | `{ claim, bip322_signature }` | Output shadow key | `core/src/contracts/adapters/p2tr-musig.ts` |
| `QPROOF/MUSIG2-ENROLLMENT/v1` | `{ agreement, participant_consents }` | Contract shadow key | `core/src/contracts/adapters/p2tr-musig.ts` |
| `QPROOF/DLC-ORACLE-OUTCOME/v1` | `qproof-dlc-oracle-outcome-v1` | Pinned PQ oracle key | `core/src/contracts/adapters/dlc.ts` |

All dual SHA-256 || SHA3-256 hash domains are likewise newline-delimited ASCII prefixes (`QPROOF/STATE-SCOPE/v1`, `QPROOF/STATE-ID/v1`, `QPROOF/STATE-TRANSCRIPT/v1`, `QPROOF/STATE-BATCH-ID/v1`, `QPROOF/RANGE-LEAF/v2`, `QPROOF/RANGE-PAD/v2`, `QPROOF/RANGE-NODE/v2`, `QPROOF/RANGE-ID/v2`, `QPROOF/RANGE-ARCHIVE/v2`, `QPROOF/INDEX-CATALOG-EMPTY/v1`, `QPROOF/INDEX-CATALOG-STEP/v1`, `QPROOF/INDEX-CATALOG-EXPAND/v1`, `QPROOF/CAPACITY-EXPANSION-ID/v1`, `QPROOF/CATALOG-CHECKPOINT-PIN/v1`, `QPROOF/STATE-SCOPE/v3`, `QPROOF/STATE-ID/v3`, `QPROOF/RANGE-ID/v3`, `QPROOF/CONTRACT-ROLLOVER-ID/v1`, `QPROOF/P2TR-CLAIM/v1`, `QPROOF/MUSIG2-CONSENT/v1`, `QPROOF/DLC-TERMS/v1`, `QPROOF/VAULT-POLICY/v1`, `QPROOF/VAULT-WITHDRAWAL/v1`, `QPROOF/CHANNEL-SNAPSHOT/v1`, `QPROOF/CHANNEL-SNAPSHOT/v2`).

## 3. Binary Frame Decoders & Resource Bounds

| Magic | Purpose | Max Frame Size | Key Safety Checks | File |
|---|---|---|---|---|
| `QRF2` | Full signed v2 range | `160,000 B` | Exact ASCII canonical JSON re-encoding, `count <= 256`, no trailing bytes, full body & SLH replay | `core/src/contracts/codec.ts` |
| `QRI2` | Compact authenticated index | `60,000 B` | Distinct 64B state IDs, Merkle root match, head body check, SLH signatures; refuses full-import use | `core/src/contracts/codec.ts` |
| `QRO2` | Selective slot opening | `40,000 B` | Exact depth `ceil(log2(count))`, Merkle leaf/node reconstruction, SLH signatures; tagged `commitment-membership-only` | `core/src/contracts/codec.ts` |
| `QRB2` | Deduplicated cold body archive | `130,000 B` | `u32be(uncompressed_len)` + `u32be(stored_len)`, `inflateSync({ maxOutputLength: 130_000 })` bomb defense, minimal RFC-1950 trailing-byte check, bit-exact `QRF2` `archive_id` match | `core/src/contracts/codec.ts` |
| `QRC1` | Catalog checkpoint export | `40,000 B` | Explicit trust config (`authority-key` SLH verification or `local-pin` dual-digest match), scope & genesis binding | `core/src/contracts/codec.ts` |
| `QBK1` | Encrypted archive backup | `16 MiB` | HKDF-SHA256 (`QPROOF/ARCHIVE-BACKUP-AEAD/v1`) + AES-256-GCM with canonical header AAD, embedded `QRC1` verification, full post-restore `replay()` | `core/src/contracts/storage-ops.ts` |

## 4. Reviewer Attack-Surface Checklist

1. **JSON & JS runtime coercion**: Check `hasExactKeys`, `safeIntInRange` (rejects `-0`, floats, `NaN`, `Infinity`, `> MAX_SATS` / `> MAX_SEQ`), prototype keys (`__proto__`, `constructor`, `prototype`), duplicate JSON keys, and pure-ASCII enforcement in `BoundedReader.json`.
2. **Evidence-level confusion**: Confirm no code path promotes `commitment-membership-only` or `compact-index-only` to `full-history-replay`, or promotes any off-chain approval to `settlement !== 'not-evaluated'`.
3. **Conflict preservation & rollback refusal**: Confirm `ContractEvidenceStore` never evicts conflicts on compaction, orphan GC, replica healing, or `expandCapacity`; confirm `loadCatalog` verifies every `QRI2` and every `expand` signature on every open/operation and refuses unauthorized `overflow = 0` or `current_capacity` edits.
4. **Cross-platform persistence semantics**: Confirm `dir_sync_mode` accurately distinguishes `'posix-dir-fsync'` (Linux/POSIX) from `'windows-file-fsync-only'` (Windows NTFS) without claiming POSIX directory-fsync guarantees on Win32.
5. **Cryptographic parameter validation**: Confirm BIP322 `verifyBip322SimpleP2tr` refuses prefixless, script-path, and annex witnesses; BIP327 `enrolledMusig2InternalKey` refuses duplicate and opposite-parity same-x keys; DLC `isDlcTermsValid` enforces sorted labels, dust floor (`>= 1000` or `0`), `cet_height < refund_height`, and `principal <= funding_sats`; `v3` `verifyThresholdQuorumVotes` enforces strictly increasing `member_index` and exact `roster.length` key binding.
6. **Formal model boundary**: Confirm `docs/models/ContractLifecycle.lean` (`25` theorems) and `docs/models/TaprootStanding.lean` (`15` theorems) compile with `lean -DwarningAsError=true`, contain `0` `sorry`, use only standard Lean axioms (`propext`, `Classical.choice`, `Quot.sound`), and state digest binding / unforgeability explicitly as structure parameters.

## 5. Explicit Non-Goals (Do Not Audit as Implemented)

- Hardware disk/filesystem power-cut fault injection (`dm-flakey` / `crashmonkey`) beyond SQLite `synchronous=FULL`, `fsync`, and OS `SIGKILL` recovery.
- Global freshness against a peer withholding a newly signed suffix.
- Lightning BOLT revocation keys, watchtower breach penalty transactions, or interactive channel splicing.
- Mainnet key management, spending authorization, or Bitcoin consensus enforcement of post-quantum signatures.
