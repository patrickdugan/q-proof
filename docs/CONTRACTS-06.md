# QPROOF-CONTRACTS-06: native contract evidence library, persistent archive, formal proofs, regtest adapters, and k-of-n rollover

Status: **QUALIFICATION_PASS (opt-in research library — Gates 1–4 closed)**. Continues `research/contract-lifecycle-01` (`d9d0d326aa3bffc178aed8c4a0c6d5b57b83f264`, draft PR #13) on continuation branch `research/contract-evidence-06` (draft PR #14), consolidating `research/taproot-standing-adjunct` (`cf0de7ed`), `research/p2tr-musig-standing-01` (`d794dcde`, draft PR #12), and `research/contract-standing-dlc-01` (`1da038dc`, draft PR #11).

All new TypeScript code lives strictly under opt-in [core/src/contracts/](../core/src/contracts/). Q-Proof's production entry point ([core/src/index.ts](../core/src/index.ts)), top-level core files, wallets, Type B receipts, Type C custody links, lockfiles, and the POSIX Python archive reference ([core/sim/contract_range_archive.py](../core/sim/contract_range_archive.py)) are unchanged. No EspressoVM, QproofVM, BitVM, or external computation backend dependency is introduced.

## Evidence-layer separation

Every public type and verifier verdict keeps three layers distinct:

1. **Original standing / enrollment authority**: independently established via `verifyContractStanding` (`core/src/taproot/standing.ts`), ordinary P2TR BIP322 simple key-path enrollment (`output-key-only`), or MuSig2 n-of-n participant consent.
2. **Off-chain contract state approval**: strictly typed as `commitment-membership-only` (selective `QRO2` opening), `compact-index-only` (`QRI2` Merkle index + head body), `full-range-replay` (`QRF2`), `full-history-replay` (`inspectHistory` / `ContractEvidenceStore.replay`), `k`-of-`n` `v3` ranges, or dual-quorum `v1` successor-outpoint rollovers. Losing standing recognition sets `entitlement_recognized: false` while preserving reported lifecycle conflicts.
3. **Actual Bitcoin settlement**: every off-chain verdict explicitly returns `settlement: 'not-evaluated'`. Off-chain state approvals never authorize spends, substitute for chain inclusion/unspentness checks, or modify Bitcoin consensus enforcement.

## Implementation and verification coverage matrix

| Area | Modules / Models | Verification & Controls | Observed Result |
|---|---|---|---|
| Phase 0 baseline | Existing `core` + STATE-01..05 + sibling P2TR/DLC refs | `tsc --noEmit`, `QPROOF_TAPROOT_OPENSSL=1 npm test`, Lean 4.35, Python/Node refs | `67/67` core tests; STATE-01 `462` + `18,084`; STATE-02 `71` + `60`; STATE-03 `139`; STATE-04 `651`; STATE-05 POSIX `67/67` (WSL2 Linux OpenSSL 3.5.5); P2TR/MuSig2 `39`; DLC `410` |
| Phase A native TS evidence library | [types.ts](../core/src/contracts/types.ts), [range.ts](../core/src/contracts/range.ts), [codec.ts](../core/src/contracts/codec.ts), [index.ts](../core/src/contracts/index.ts) | [contracts-range.test.ts](../core/test/contracts-range.test.ts), [contracts-interop.test.ts](../core/test/contracts-interop.test.ts) | `6/6` test groups pass (Windows + Linux POSIX): v1 batch/head/direct + context isolation; v2 ranges (`1/3/16/64/255/256`, exact STATE-04 byte counts); bounded `QRF2`/`QRI2`/`QRO2`/`QRB2`/`QRC1` decoders & negative controls; Taproot standing composition; bidirectional Python/OpenSSL <-> TypeScript SLH-DSA byte-exact interop |
| Phase B & Gate 1/3 persistent archive & storage ops | [archive.ts](../core/src/contracts/archive.ts), [storage-ops.ts](../core/src/contracts/storage-ops.ts), [contracts-06-storage.ts](../core/sim/contracts-06-storage.ts) | [contracts-archive.test.ts](../core/test/contracts-archive.test.ts), [contracts-storage-ops.test.ts](../core/test/contracts-storage-ops.test.ts), [contracts-06-storage.json](verification/contracts-06-storage.json), [contracts-06-storage-posix.json](verification/contracts-06-storage-posix.json), [contracts-06-state05-posix.json](verification/contracts-06-state05-posix.json) | `6/6` test groups pass on BOTH Windows NTFS and Linux POSIX (`dir_sync_mode: 'posix-dir-fsync'`): catalog continuity, overlap, conflict retention, missing/corrupt bodies, trailing-byte rejection in deflate archives, regression refusal behind `QRC1` checkpoints, abrupt child-process `exit(17)`, orphan recovery & safe GC, durable capacity exhaustion & roster-signed expansion, 6-process concurrent writer contention, replica failover/healing, AES-256-GCM encrypted backup/restore (`QBK1`), and monotonic checkpoint transport |
| Phase C & Gate 4 Lean 4 formal proofs | [ContractLifecycle.lean](models/ContractLifecycle.lean), [TaprootStanding.lean](models/TaprootStanding.lean) | `lean +v4.35.0 -DwarningAsError=true` + `#print axioms` audit, [contracts-06-lean.json](verification/contracts-06-lean.json) | `25/25` new theorems + `15/15` existing Taproot theorems = **`40/40`** pass with 0 warnings, 0 `sorry`, and standard Lean axioms only (`propext`, `Classical.choice`, `Quot.sound`) |
| Phase D & Gate 2 Bitcoin contract adapters & regtest | [adapters/interface.ts](../core/src/contracts/adapters/interface.ts), [p2tr-musig.ts](../core/src/contracts/adapters/p2tr-musig.ts), [dlc.ts](../core/src/contracts/adapters/dlc.ts), [vault.ts](../core/src/contracts/adapters/vault.ts), [channel.ts](../core/src/contracts/adapters/channel.ts), [contracts-adapters-regtest.ts](../core/sim/contracts-adapters-regtest.ts) | [contracts-adapters.test.ts](../core/test/contracts-adapters.test.ts), [contracts-06-regtest-adapters.json](verification/contracts-06-regtest-adapters.json) | `6/6` unit/interop groups pass + **`7/7`** isolated Bitcoin Core 31.1 regtest adapter fixtures mined + **`9/9`** negative mempool rejection controls (`REGTEST_ADAPTERS_PASS`) |
| Gate 4 `k`-of-`n` v3, rollover & channel snapshot v2 | [quorum-rollover.ts](../core/src/contracts/quorum-rollover.ts), [adapters/channel.ts](../core/src/contracts/adapters/channel.ts) | [contracts-quorum-rollover.test.ts](../core/test/contracts-quorum-rollover.test.ts), [contracts-adapters-regtest.ts](../core/sim/contracts-adapters-regtest.ts) | `3/3` test groups pass + real regtest 3-of-4 rollover tx & HTLC-bearing commitment tx + preimage/CLTV spends |
| Security audit & crash fault-injection | [contracts-security-audit.test.ts](../core/test/contracts-security-audit.test.ts), [CONTRACTS-06-AUDIT-CHECKLIST.md](CONTRACTS-06-AUDIT-CHECKLIST.md) | 12-context cross-replay, prototype pollution, numeric boundaries, non-canonical JSON, 1 MiB `QRB2` decompression bomb, torn `.pending-*`/`QBK1`/replica faults, real OS `SIGKILL` hot journal recovery | `5/5` security & crash groups pass on BOTH Windows and Linux POSIX |
| Full regression suites | All `core/test/*.test.ts` | Windows: `QPROOF_TAPROOT_OPENSSL=1 npm test`; Linux POSIX: `test/contracts-*.test.ts` (OpenSSL 3.5.5) | Windows: **`93/93`** pass (`0` skipped, `35.88 s`); Linux POSIX: **`26/26`** contract tests pass (`8.66 s`, `0` skipped); `tsc --noEmit` 0 diagnostics |

## Persistent archive, POSIX parity, operational storage, and measured footprint

### Lossless `QRB2` archive layout

`ContractEvidenceStore` keeps the exact independently verifiable `QRI2` catalog rows in SQLite (so `commitments()` requires zero archive reads) and stores cold historical bodies in a bounded `QRB2` file keyed by the original `QRF2` `archive_id`:

```
QRB2 = "QRB2" || mode(1B: 0=raw, 1=deflate) || u32be(uncompressed_len) || u32be(stored_len) || stored
```

- Eliminates the duplicate manifest and 34,176 B SLH signatures per range while reconstructing bit-exact `QRF2` bytes verified against `archive_id` on every replay.
- Enforces `maxOutputLength <= 130,000 B` and rejects trailing bytes inside and outside the deflate frame.
- Never discards conflicting records during compaction, orphan GC, replica healing, or authorized capacity expansion.

### Matched logical storage measurements (identical on Windows x64 and Linux POSIX)

**Fixture 1 — Exact STATE-05 two-range fixture** (one 256-state range `122,737 B` + one 3-state overlap `36,194 B`; vacuumed full-record SQLite baseline = **`180,224 B`**; `QRC1` local-pin checkpoint = `859 B`; `QRC1` SLH authority-signed checkpoint = `23,736 B`):

| Layout | Working SQLite (B) | Working DB vs Baseline | Cold Archive (B) | Combined (B) | Combined vs Baseline | Combined + Local-Pin CP | Combined + Authority CP |
|---|---:|---:|---:|---:|---:|---:|---:|
| Full-record SQLite baseline (vacuumed) | 180,224 | 0.00% | 0 | 180,224 | 0.00% | 181,083 | 203,960 |
| Split `raw-qrf2` (STATE-05 layout) | 106,496 | **-40.91%** | 158,931 | 265,427 | **+47.28%** | 266,286 (+47.75%) | 289,163 (+60.45%) |
| Split `body-raw` (`QRB2` uncompressed) | 106,496 | **-40.91%** | 89,329 | 195,825 | **+8.66%** | 196,684 (+9.13%) | 219,561 (+21.83%) |
| Split `body-deflate` (`QRB2` lossless zlib) | 106,496 | **-40.91%** | 40,348 | **146,844** | **-18.52%** | **147,703 (-18.04%)** | **170,580 (-5.35%)** |

**Fixture 2 — Three-range conflict-retaining fixture** (256-state + 3-state overlap + 1-state competing fork `35,508 B`; conflict preserved, `replay_status: 'conflict'`; full-record SQLite baseline = **`212,992 B`**):

| Layout | Working SQLite (B) | Cold Archive (B) | Combined (B) | Combined vs Baseline | Combined + Authority CP |
|---|---:|---:|---:|---:|---:|
| Split `raw-qrf2` | 143,360 (-32.69%) | 194,439 | 337,799 | +58.60% | 361,535 (+69.74%) |
| Split `body-raw` | 143,360 (-32.69%) | 90,036 | 233,396 | +9.58% | 257,132 (+20.72%) |
| Split `body-deflate` | 143,360 (-32.69%) | 40,765 | **184,125** | **-13.55%** | **207,861 (-2.41%)** |

### Cross-platform POSIX qualification (Gate 1)

- On Linux POSIX (WSL2 Ubuntu-24.04, kernel `6.18.58`, Node `v24.19.0`, OpenSSL `3.5.5`, Python `3.12.3`, SQLite `3.45.1`):
  - The unchanged Python STATE-05 reference (`core/sim/contract_range_archive.py`) passed **`67/67`** checks (`REFERENCE_PASS`), reproducing the exact committed byte counts (`index_sqlite_bytes: 106496`, `archive_payload_bytes: 158931`, `combined_logical_bytes: 265427`, `full_sqlite_bytes: 180224`). See [contracts-06-state05-posix.json](verification/contracts-06-state05-posix.json).
  - All **`21/21`** TypeScript contract tests (including OpenSSL 3.5.5 bidirectional interop, 6-process concurrent writer contention, encrypted backups, replication, and `dir_sync_mode: 'posix-dir-fsync'`) passed (`8.01 s`).
  - The POSIX storage benchmark ([contracts-06-storage-posix.json](verification/contracts-06-storage-posix.json)) matched the Windows logical byte counts byte-for-byte (`146,844 B`, `-18.52%`) under `dir_sync_mode: 'posix-dir-fsync'`.
- On Windows NTFS, `ContractEvidenceStore` runs natively with `linkSync` no-overwrite publication and file-handle `fsyncSync`, explicitly reporting `dir_sync_mode: 'windows-file-fsync-only'`.

### Multi-writer, replication, orphan GC, encrypted backups, and checkpoint transport (Gate 3)

- **Multi-process writer contention**: `PRAGMA busy_timeout` + bounded `BEGIN IMMEDIATE` busy-retry verified with 6 simultaneous OS processes concurrently ingesting distinct ranges into a shared SQLite catalog (`0` lost rows, `0` corruption, exact contiguous 1..6 replay).
- **Archive replication & self-healing**: optional `replicaArchiveDirs` replicate immutable archive objects on publish, fail over transparently during `replay()` if the primary archive loses or corrupts an object, and heal damaged copies via `verifyAndHealReplicas()`.
- **Safe orphan GC**: `collectOrphanArchives()` removes only unreferenced files while holding `BEGIN IMMEDIATE`, preserves active `.pending-*` temp files and all referenced/conflicting ranges.
- **Encrypted backups (`QBK1`)**: `createEncryptedBackup` / `restoreEncryptedBackup` use HKDF-SHA256 + AES-256-GCM with canonical header AAD and an embedded authenticated `QRC1` checkpoint; wrong key, tampered ciphertext, or tampered header fail closed.
- **Monotonic checkpoint transport**: `CheckpointTransportMonitor` rejects unauthenticated checkpoints, count rollbacks, same-count equivocations, and unauthorized overflow clearing.

## Isolated Bitcoin Core 31.1 regtest adapter qualification (Gate 2 & Gate 4)

[core/sim/contracts-adapters-regtest.ts](../core/sim/contracts-adapters-regtest.ts) runs an isolated offline Bitcoin Core `31.1` regtest (`networkactive=0`, wallet disabled, binary SHA-256 `f79eeb94e1379986df9f7be4c78c8fc8e18dc9be64a31cbaa8acad249d3db77a`), verifying **7** mined contract fixtures and **9** consensus/mempool rejection controls ([contracts-06-regtest-adapters.json](verification/contracts-06-regtest-adapters.json)):

| Adapter Fixture | Mined Transactions | Negative Mempool Control (`testmempoolaccept`) |
|---|---|---|
| Ordinary P2TR (`ordinary_p2tr`) | Funding + BIP322 `smp` enrollment + key-path spend | Wrong key spend -> `Invalid Schnorr signature` |
| MuSig2 3-of-3 (`musig2_3of3`) | BIP327 aggregate P2TR funding + 3-of-3 key-path Schnorr spend | Single-party signature -> `Invalid Schnorr signature` |
| Standard P2WSH DLC (`p2wsh_dlc_v0`) | 2-of-2 P2WSH funding + SLH-DSA oracle `UP` CET (`[0, 100,000]`) + locktime refund (`[40,000, 60,000]`) | 1-of-2 CET -> failed `CHECKMULTISIG`; early refund -> `non-final` |
| Experimental Taproot DLC (`taproot_dlc_experimental`) | MuSig2 internal key + grafted Q-Proof `OP_RETURN` adjunct + script-path CET (`[100,000, 0]`) | Spending `OP_RETURN` adjunct leaf -> `OP_RETURN was encountered` |
| Vault (`vault_allowlist_and_csv`) | Taproot vault funding + allowlisted withdrawal (`40,000` + `59,000` change) + 10-block CSV recovery | Early CSV recovery -> `non-BIP68-final` |
| Threshold 3-of-4 Rollover (`threshold_3of4_rollover_to_2of3`) | 3-of-4 Tapscript + top-up UTXO -> rotated 2-of-3 successor outpoint (`300,000`) + exit (`48,000`), verified with `v3` range + dual-quorum `v1` rollover | 2-of-4 spend -> `false/empty top stack element` |
| HTLC Channel Snapshot v2 (`channel_snapshot_v2_htlc`) | 2-of-2 funding (`500,000`) -> commitment tx (`to_local`, `to_remote`, Offered + Received HTLCs) bound to `qproof-channel-snapshot-v2` -> preimage claim + CLTV timeout | Wrong preimage -> `OP_EQUALVERIFY` failed; early CLTV timeout -> `non-final` |

## Generalized `k`-of-`n` v3 lifecycle, rollover, and channel snapshot v2 (Gate 4)

- **`core/src/contracts/quorum-rollover.ts`**:
  - `qproof-state-scope-v3` & `qproof-state-range-v3` (`QPROOF/STATE-RANGE/v3`): `1..16` distinct sorted SLH-DSA-SHA2-128f members, threshold `1 <= k <= n`, `n`-member conserving allocation vectors, explicit `assessQuorumSafety(n, k)` (`2k > n + f` uniqueness & `k <= n - f` liveness).
  - `qproof-contract-rollover-v1`: transitions from a `final` terminal state on `(old_scope, old_outpoint)` to a `genesis` state on `(new_scope, new_outpoint, new_roster)`, requiring qualifying SLH quorums from BOTH the outgoing roster (`QPROOF/CONTRACT-ROLLOVER-OUT/v1`) and incoming roster (`QPROOF/CONTRACT-ROLLOVER-IN/v1`) and exact conservation `old_total + topup_sats === new_total + exit_sats + rollover_fee_sats`.
- **`core/src/contracts/adapters/channel.ts`**:
  - Preserves v1 balance-snapshot-only adapter (`htlc_count = 0`) and adds opt-in `qproof-channel-snapshot-v2` binding `commitment_txid`, `commitment_number`, `to_local_sats`, `to_remote_sats`, `fee_reserve`, and up to 32 ordered `pending_htlcs` (`offered`/`received`) to a verified lifecycle head while explicitly tagging `lightning_enforcement: 'off-chain-checkpoint-only'` and `settlement: 'not-evaluated'`.

## Formal verification (Lean 4.35)

[docs/models/ContractLifecycle.lean](models/ContractLifecycle.lean) (`Lean 4.35.0`, `Std` only, `-DwarningAsError=true`) proves **25 theorems** with zero `sorry` and standard Lean foundations only (`propext`, `Classical.choice`, `Quot.sound`), alongside the unchanged 15 theorems in [docs/models/TaprootStanding.lean](models/TaprootStanding.lean) (**40 theorems total**):

1. Scope binding: `contextSeparation`, `scopeBindingRange`, `scopeBindingDirect`, `stateIdScopeBinding`.
2. Allocation conservation: `allocationConservation`, `contiguousConservation`.
3. Contiguous approved histories: `contiguousSeq`, `noExtensionAfterFinal`, `contiguousFromGenesisPositive`.
4. Equivalent batch segmentation: `segmentationConflictInvariant`, `segmentationReplayInvariant`.
5. Conditional uniqueness & tight quorum obstruction (all `n, k, f`): `quorumHonestIntersection`, `conditionalUniqueness`, `quorumObstruction`.
6. Retention of known conflicting commitments: `conflictRetentionAppend`.
7. Rejection of history regression & unauthorized overflow reset: `catalogCommitBinding`, `rejectTruncation`, `rejectHistoryRegression`, `rejectUnauthorizedOverflowReset`.
8. Membership evidence vs complete historical validity: `membershipDoesNotImplyFullValidity`, `noSettlementGuarantee`, `attainableLifecycle`.
9. Successor-outpoint rollover: `rolloverValueConservation`, `nonTerminalCannotRollover`, `rolloverUniqueUnderQuorum`.

Cryptographic assumptions (`StateHashModel`, `CatalogHashModel`, `QuorumAssumptions`, `RolloverOutAssumptions`) are explicit structure parameters, not global axioms. Proofs of these abstract models do **not** formally verify the TypeScript implementation, SQLite, OpenSSL, or `@noble/post-quantum`.

## Replay

```sh
set -eu
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci && npm run typecheck)
export QPROOF_TAPROOT_OPENSSL=1
(cd core && npm test)
(cd core && QPROOF_TEST_ALG=SLH-DSA-SHA2-128f npm test)
(cd core && node --import tsx sim/contracts-06-storage.ts)
BITCOIND=/path/to/bitcoind node --import tsx core/sim/contracts-adapters-regtest.ts
python3 core/sim/contract_range_archive.py   # POSIX host with OpenSSL >= 3.5
lean +leanprover/lean4:v4.35.0 -DwarningAsError=true docs/models/TaprootStanding.lean
lean +leanprover/lean4:v4.35.0 -DwarningAsError=true docs/models/ContractLifecycle.lean
sha256sum -c docs/verification/contracts-06-sha256.txt
```

## Remaining production-readiness boundaries

1. **Hardware power-loss testing**: SQLite `PRAGMA synchronous=FULL`, file/dir `fsync`, and abrupt child-process `exit(17)` are verified, but real disk/filesystem power-cut fault injection (e.g., dm-flakey / crashmonkey) remains outside local user-space testing.
2. **Native Lightning revocation/watchtower enforcement**: `qproof-channel-snapshot-v2` authenticates commitment-bound balances and pending HTLCs as off-chain checkpoints; BOLT revocation keys, breach penalty transactions, and interactive splicing remain outside Q-Proof.
3. **Independent third-party security review**: required before exposing `core/src/contracts/` from `core/src/index.ts` or integrating into production wallets.
