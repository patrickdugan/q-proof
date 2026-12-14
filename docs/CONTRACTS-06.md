# QPROOF-CONTRACTS-06: native contract evidence library, persistent archive, formal proofs, and Bitcoin contract adapters

Status: **QUALIFICATION_PASS (opt-in research library)**. Continues `research/contract-lifecycle-01` (`d9d0d326aa3bffc178aed8c4a0c6d5b57b83f264`, draft PR #13) on continuation branch `research/contract-evidence-06`, consolidating `research/taproot-standing-adjunct` (`cf0de7ed`), `research/p2tr-musig-standing-01` (`d794dcde`, draft PR #12), and `research/contract-standing-dlc-01` (`1da038dc`, draft PR #11).

All new TypeScript code lives strictly under opt-in [core/src/contracts/](../core/src/contracts/). Q-Proof's production entry point ([core/src/index.ts](../core/src/index.ts)), top-level core files, wallets, Type B receipts, Type C custody links, lockfiles, and the POSIX Python archive reference ([core/sim/contract_range_archive.py](../core/sim/contract_range_archive.py)) are unchanged. No EspressoVM, QproofVM, BitVM, or external computation backend dependency is introduced.

## Evidence-layer separation

Every public type and verifier verdict keeps three layers distinct:

1. **Original standing / enrollment authority**: independently established via `verifyContractStanding` (`core/src/taproot/standing.ts`), ordinary P2TR BIP322 simple key-path enrollment (`output-key-only`), or MuSig2 n-of-n participant consent.
2. **Off-chain contract state approval**: strictly typed as `commitment-membership-only` (selective `QRO2` opening), `compact-index-only` (`QRI2` Merkle index + head body), `full-range-replay` (`QRF2`), or `full-history-replay` (`inspectHistory` / `ContractEvidenceStore.replay`). Losing standing recognition sets `entitlement_recognized: false` while preserving reported lifecycle conflicts.
3. **Actual Bitcoin settlement**: every off-chain verdict explicitly returns `settlement: 'not-evaluated'`. Off-chain state approvals never authorize spends, substitute for chain inclusion/unspentness checks, or modify Bitcoin consensus enforcement.

## Implementation and verification coverage matrix

| Area | Modules / Models | Verification & Controls | Observed Result |
|---|---|---|---|
| Phase 0 baseline | Existing `core` + STATE-01..05 + sibling P2TR/DLC refs | `tsc --noEmit`, `QPROOF_TAPROOT_OPENSSL=1 npm test`, Lean 4.35, Python/Node refs | `67/67` core tests; STATE-01 `462` + `18,084`; STATE-02 `71` + `60`; STATE-03 `139`; STATE-04 `651`; P2TR/MuSig2 `39`; DLC `410`; STATE-05 POSIX discrepancy on Windows documented below |
| Phase A native TS evidence library | [types.ts](../core/src/contracts/types.ts), [range.ts](../core/src/contracts/range.ts), [codec.ts](../core/src/contracts/codec.ts), [index.ts](../core/src/contracts/index.ts) | [contracts-range.test.ts](../core/test/contracts-range.test.ts), [contracts-interop.test.ts](../core/test/contracts-interop.test.ts) | `6/6` test groups pass (0 skipped): v1 batch/head/direct + context isolation; v2 ranges (`1/3/16/64/255/256`, exact STATE-04 byte counts); bounded `QRF2`/`QRI2`/`QRO2`/`QRB2`/`QRC1` decoders & negative controls; Taproot standing composition; bidirectional Python/OpenSSL 3.5.7 <-> TypeScript SLH-DSA byte-exact interop |
| Phase B persistent archive & checkpoints | [archive.ts](../core/src/contracts/archive.ts), [contracts-06-storage.ts](../core/sim/contracts-06-storage.ts) | [contracts-archive.test.ts](../core/test/contracts-archive.test.ts), [contracts-06-storage.json](verification/contracts-06-storage.json) | `3/3` test groups pass: catalog continuity, equivalent overlaps, conflict retention, missing/corrupt bodies, trailing-byte rejection in deflate archives, regression refusal behind external `QRC1` checkpoints (authority-signed & local-pin), abrupt child-process `exit(17)` rollback, orphan publication recovery, durable capacity exhaustion, and roster-signed capacity expansion preserving conflicts |
| Phase C Lean 4 formal proofs | [ContractLifecycle.lean](models/ContractLifecycle.lean), [TaprootStanding.lean](models/TaprootStanding.lean) | `lean +v4.35.0 -DwarningAsError=true` + `#print axioms` audit, [contracts-06-lean.json](verification/contracts-06-lean.json) | `22/22` new theorems + `15/15` existing Taproot theorems pass with 0 warnings, 0 `sorry`, and standard Lean axioms only (`propext`, `Classical.choice`, `Quot.sound`) |
| Phase D Bitcoin contract adapters | [adapters/interface.ts](../core/src/contracts/adapters/interface.ts), [p2tr-musig.ts](../core/src/contracts/adapters/p2tr-musig.ts), [dlc.ts](../core/src/contracts/adapters/dlc.ts), [vault.ts](../core/src/contracts/adapters/vault.ts), [channel.ts](../core/src/contracts/adapters/channel.ts) | [contracts-adapters.test.ts](../core/test/contracts-adapters.test.ts) | `6/6` test groups pass: BIP322 official vectors + 18 profile rejections + signed P2TR enrollment; BIP327 5 valid + 5 error vectors + 7 participant-policy controls + 3-of-3 MuSig2 enrollment; DLC `p2wsh-dlc-v0` vs `taproot-dlc-experimental` + exhaustive `8×31` outcome/height matrix + OpenSSL SLH oracle interop + lifecycle binding; vault allowlist/ceiling withdrawal intent; balance-snapshot-only channel adapter |
| Full regression suite | All `core/test/*.test.ts` | `QPROOF_TAPROOT_OPENSSL=1 npm test` (default & `QPROOF_TEST_ALG=SLH-DSA-SHA2-128f`) | `82/82` pass (0 failed, 0 skipped) in both default and `SLH-DSA-SHA2-128f` modes; `tsc --noEmit` 0 diagnostics |

## Persistent archive, checkpoints, and measured storage

### Why STATE-05 grew combined storage by +47.28% and how `QRB2` resolves it

In STATE-05, each retained range stored the full `QRI2` index (manifest + two 17,088-byte SLH-DSA signatures = 34,176 B + packed state IDs + head body) in SQLite AND stored the complete `QRF2` record (duplicating the exact same manifest and 34,176 B of SLH signatures plus uncompressed ASCII JSON bodies) in the archive directory.

`ContractEvidenceStore` preserves the exact `QRI2` catalog rows (so `commitments()` remains independently verifiable without reading the archive) and introduces a bounded cold body archive format `QRB2`:

```
QRB2 = "QRB2" || mode(1B: 0=raw, 1=deflate) || u32be(uncompressed_len) || u32be(stored_len) || stored
```

- `QRB2` stores only `frame(prior) || frame(states)`, eliminating the duplicate manifest and 34,176 B signatures per range.
- In `body-deflate` mode, the body payload is losslessly RFC-1950 zlib compressed (`maxOutputLength` bounded to 130,000 B, with trailing-byte rejection inside and outside the deflate frame).
- On `replay()`, `reconstructFullFromIndexAndBody` reassembles the bit-for-bit exact `QRF2` bytes from `(QRI2.manifest, QRI2.signatures)` + `QRB2`, verifies `archiveId(reconstructed) === aid`, and runs full `decodeFullRange` + `inspectHistory`.
- Conflicting records are **never** discarded during compaction or authorized capacity expansion.

### Matched logical storage measurements (Node v24.19.0 built-in `node:sqlite`, Windows x64)

**Fixture 1 — Exact STATE-05 two-range fixture** (one 256-state range `122,737 B` + one 3-state overlap `36,194 B`; full-record SQLite baseline vacuumed = **`180,224 B`**; `QRC1` local-pin checkpoint = `859 B`; `QRC1` SLH authority-signed checkpoint = `23,736 B`):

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

### Checkpoint export/import (`QRC1`) and explicitly authorized capacity expansion

- `QRC1` exports `{ format: 'qproof-catalog-checkpoint-v1', scope, genesis, capacity, count, catalog, overflow, head_floor }` in two explicit trust modes:
  - `authority-signed`: SLH-DSA-SHA2-128f signature under context `QPROOF/CATALOG-CHECKPOINT/v1` verified against an independently pinned authority public key (`23,736 B`).
  - `local-pin`: verified against a locally retained dual-hash pin digest under `QPROOF/CATALOG-CHECKPOINT-PIN/v1` (`859 B`).
- `expandCapacity` requires both pinned roster SLH keys to sign `qproof-capacity-expansion-v1` under `QPROOF/CAPACITY-EXPANSION/v1` binding `(scope, genesis, old_capacity, new_capacity, catalog_count, catalog_commitment, prior_overflow)`. The expansion is appended to `catalog_events` and folded into the catalog chain via `QPROOF/INDEX-CATALOG-EXPAND/v1`, raising capacity (up to 256) and clearing the overflow latch without dropping any retained range or conflict. Unilateral database edits to `current_capacity` or `overflow` fail closed on reopen.

### Windows vs POSIX persistence discrepancy

Reproducing `core/sim/contract_range_archive.py` directly on Windows fails at `sync_archive()` because Win32 rejects `os.open(dir, os.O_RDONLY)` with `PermissionError` (caught by `ingest` -> `'unresolved'`). The POSIX Python reference is preserved untouched.

`ContractEvidenceStore` runs natively on Windows NTFS and POSIX using `linkSync` no-overwrite atomic publication and `fsyncSync` on the archive file descriptor before linking. On POSIX (`process.platform !== 'win32'`) it additionally calls `fsyncSync` on the parent directory (`dir_sync_mode: 'posix-dir-fsync'`); on Windows it records `dir_sync_mode: 'windows-file-fsync-only'` explicitly rather than claiming POSIX directory-fsync guarantees. (The local WSL2 Ubuntu-24.04 container ships Node v18.19.1 and OpenSSL 3.0.13, lacking `node:sqlite` and SLH-DSA, so live POSIX execution of `ContractEvidenceStore` and STATE-05 requires a POSIX host with Node >= 22 and OpenSSL >= 3.5.)

## Formal verification (Lean 4.35)

[docs/models/ContractLifecycle.lean](models/ContractLifecycle.lean) (Lean `4.35.0`, `Std` only, checked with `-DwarningAsError=true`) proves 22 theorems with zero `sorry` and only standard Lean foundations (`propext`, `Classical.choice`, `Quot.sound`), alongside the unchanged 15 theorems in [docs/models/TaprootStanding.lean](models/TaprootStanding.lean):

1. **Scope binding**: `contextSeparation`, `scopeBindingRange`, `scopeBindingDirect`, `stateIdScopeBinding`.
2. **Allocation conservation**: `allocationConservation`, `contiguousConservation`.
3. **Contiguous approved histories**: `contiguousSeq`, `noExtensionAfterFinal`, `contiguousFromGenesisPositive`.
4. **Equivalent batch segmentation**: `segmentationConflictInvariant`, `segmentationReplayInvariant`.
5. **Conditional uniqueness & tight quorum obstruction (all `n, k, f`)**: `quorumHonestIntersection` (`2k > n + f`), `conditionalUniqueness` (under parameterized `QuorumAssumptions`), and converse `quorumObstruction` (`2k ≤ n + f`).
6. **Retention of known conflicting commitments**: `conflictRetentionAppend`.
7. **Rejection of history regression & unauthorized overflow reset**: `catalogCommitBinding`, `rejectTruncation`, `rejectHistoryRegression`, `rejectUnauthorizedOverflowReset`.
8. **Membership evidence vs complete historical validity**: `membershipDoesNotImplyFullValidity` (constructive witness for any binding `StateHashModel`), `noSettlementGuarantee`, and non-vacuity witness `attainableLifecycle`.

Cryptographic assumptions (`StateHashModel`, `CatalogHashModel`, `QuorumAssumptions`) are explicit structure parameters, not global axioms. Proofs of these abstract mathematical models do **not** verify the TypeScript implementation, SQLite, OpenSSL, or `@noble/post-quantum`.

## Canonical interoperability fixture bundle and replay

[docs/verification/contracts-06-interop-fixtures.json](verification/contracts-06-interop-fixtures.json) contains public-only fixtures generated from ephemeral OpenSSL 3.5.7 SLH-DSA keys (immediately discarded; zero secret material included), cross-verified by both Python (`contract_range_archive.py`) and TypeScript (`core/test/contracts-interop.test.ts`).

Replay from repository root (LF checkout, Node >= 22, Python 3.12+, OpenSSL 3.5+, Lean 4.35.0):

```sh
set -eu
(cd cloud && npm ci --ignore-scripts)
(cd core && npm ci && npm run typecheck)
export QPROOF_TAPROOT_OPENSSL=1
(cd core && npm test)
(cd core && QPROOF_TEST_ALG=SLH-DSA-SHA2-128f npm test)
(cd core && node --import tsx sim/contracts-06-storage.ts)
lean +leanprover/lean4:v4.35.0 -DwarningAsError=true docs/models/TaprootStanding.lean
lean +leanprover/lean4:v4.35.0 -DwarningAsError=true docs/models/ContractLifecycle.lean
sha256sum -c docs/verification/contracts-06-sha256.txt
```

## Unresolved qualification gates

1. **POSIX live qualification of `ContractEvidenceStore` and STATE-05**: test `ContractEvidenceStore` on a POSIX host with Node >= 22 (`dir_sync_mode: 'posix-dir-fsync'`) and re-run `core/sim/contract_range_archive.py` on a POSIX host with OpenSSL >= 3.5.
2. **Native Bitcoin Core regtest transaction fixtures for adapters**: run isolated regtest experiments for actual P2WSH DLC funding/CET/refund transactions, experimental Taproot DLC funding, BIP322 simple P2TR spends, MuSig2 key-path spends, and vault withdrawal transactions (synthetic fixtures only; no mainnet funds).
3. **Production storage & multi-writer qualification**: power-loss testing, concurrent writer locking, encrypted backups, archive replication/availability monitoring, orphan garbage collection, and authenticated external checkpoint transport remain outside this research stage.
4. **Generalization beyond fixed two-party unanimous rosters**: `ContractScope` and `QRF2`/`QRI2`/`QRO2` currently pin a two-member unanimous SLH roster; multi-party `k`-of-`n` lifecycle rosters and dynamic key rotation / rollover across successor funding outpoints need separate versioned formats.
5. **Lightning native protocol integration**: `adapters/channel.ts` is strictly limited to authenticated balance snapshots (`htlc_count = 0`); HTLC scripts, revocation secrets, breach remedies, and splices remain intentionally out of scope.
6. **Independent third-party security review**: required before any opt-in module is exposed from `core/src/index.ts` or integrated into shipped wallets.
