# QPROOF-STATE-05: persistent compact range index and historical archive

Status: REFERENCE_PASS. Continues STATE-04 at 94477451358071cf8c2bc06632bb4761fde1b9d1. This is an opt-in, local Python/SQLite/POSIX reference for synthetic, mutually signed contract-state records. It does not change the Q-Proof production core, existing receipt/custody formats, Bitcoin transactions or spending rules.

## Implementation

[contract_range_archive.py](../core/sim/contract_range_archive.py) implements bounded decoders for the STATE-04 QRF2 full range, QRI2 compact index and QRO2 selective opening. The reader checks the framing, length bounds, exact canonical JSON re-encoding, expected field structure and the original cryptographic relation. Raw signatures are fixed-width SLH-DSA-SHA2-128f signatures. The full, index and opening limits are 160,000, 60,000 and 40,000 bytes respectively; a range is limited to 256 states.

Only a verified full range may be imported. The SQLite catalog stores the signed compact index, a domain-separated range ID derived from the manifest, the content ID of the exact full record and its local arrival ordinal. Full records are kept separately in a content-addressed archive directory. Archive publication precedes the SQLite transaction commit, with file and directory synchronization and no-overwrite publication in the local POSIX implementation. A publication interrupted before catalog commit may leave an orphan file. Orphans have no recognition semantics; subsequent import can reuse a matching object. Orphan collection and concurrent writers are outside this reference.

Two view operations have deliberately different result types and evidence requirements:

* Commitment view: re-verify the signatures and Merkle indexes. Same-slot inconsistent commitments produce portable pairs of signed openings without requiring historical bodies. A commitment-only view grants no full history, allocation or current state verdict.
* Full replay: recover every referenced full record, check the content ID, re-verify the range and require its reconstructed compact index to equal the stored bytes. Replay complete body-level history against the original genesis and independently retained head floor. Missing/corrupt bodies, inconsistent records or incomplete histories cannot establish a valid prefix.

The original roster, scope and genesis are independently pinned. The fixed capacity (1 to 32 catalog records) is also pinned. A new valid distinct range beyond that capacity latches an overflow refusal. The latch persists on reopen; the reference does not retain the overflow record or offer an eviction policy. Previously retained commitment-conflict evidence remains reportable.

## Independent catalog checkpoint

A head floor alone is insufficient to retain knowledge of equivocation. The experiment demonstrates that losing a previously observed conflicting record may leave the formerly recognized head unchanged. The earlier head floor therefore does not detect that loss.

Define the empty catalog commitment as the domain-separated dual fingerprint of the local scope/genesis/capacity pin. For each catalog arrival, extend the previous commitment using the ordered tuple of that commitment, the manifest-derived range ID and the exact archive content ID under a distinct domain. An independently retained catalog checkpoint contains the count, commitment and overflow flag. On reopen or import, the stored prefix must reproduce that checkpoint, and an observed overflow flag may not revert to false.

Under binding digests, the trusted local ordering and the supplied authentic external checkpoint, an earlier catalog or different retained prefix cannot reproduce the newer pinned prefix. The check is independent of the application head and still covers a conflict that did not advance it. This is a local append-only knowledge checkpoint, not an externally agreed ordering of deliveries, consensus, a signed state-head replacement or proof of completeness. The caller must independently authenticate and retain the checkpoint, including its most recently observed conflict/overflow information. Authenticating or atomically publishing that independent checkpoint is not implemented. A stale checkpoint cannot protect observations made after it. Loss of both the local store and the independently retained checkpoint remains unresolved.

## Measured storage

The same synthetic 256-state full range is 122,737 bytes. Its compact index is 51,544 bytes (58.0045% smaller), and a complete selective opening is 35,394 bytes.

A second fixture retains that range and a separately signed three-state overlapping range. It compares the compact SQLite file with a full-record SQLite file using the same schema and catalog fields; the full baseline is vacuumed. No history was discarded to obtain the comparison.

| Measurement | Logical bytes |
|---|---:|
| Full range records in archive | 158,931 |
| Compact index payloads | 86,896 |
| Full-record SQLite baseline | 180,224 |
| Working-index SQLite | 106,496 |
| Working-index SQLite plus archived full records | 265,427 |

The working database is 40.91% smaller. The complete split store is 47.28% larger than the full-record SQLite baseline because it retains both the independently verifiable working index and the original full records. These are logical file sizes for one local fixture, excluding filesystem allocation overhead, temporary publication files, database journals, independent checkpoints and external replication. No aggregate storage or replay-speed advantage is claimed.

## Qualification

Two fresh executions using newly generated ephemeral two-member SLH fixture keys produced identical receipts. The 67 checks cover the following groups:

| Check family | Passed |
|---|---:|
| Canonical decoder round trips and negative controls | 30 |
| Journal operations and restart | 10 |
| Catalog checkpoints | 4 |
| Commitment conflicts and terminal states | 6 |
| Archive availability, corruption and evidence separation | 6 |
| Interrupted process and orphan publication | 5 |
| Capacity/overflow | 5 |
| Matched storage comparison | 1 |
| Total | 67 |

The process interruption test starts a separate Python process, interrupts an uncommitted transaction in a private fixture database and verifies the retained history on reopen. The archive publication test independently checks an unreferenced publication followed by normal import. No power-loss, concurrent writer, distributed backup or production storage certification is claimed.

Prior STATE-04 range (651 checks), STATE-03 journal (139 checks), and STATE-02 batch (71 checks) references were rerun against their exact pinned source bytes. All three receipts matched their original committed values byte for byte. Python compilation of the new source also passed. Total checks across these four executed campaigns: 928, counting each distinct campaign once.

Replay from repository root with Python 3.13.5, OpenSSL 3.5.5 with SLH-DSA support, and SQLite 3.46.1:

    python3 core/sim/contract_range_archive.py > /tmp/contract-range-archive.json
    cmp /tmp/contract-range-archive.json docs/verification/contract-range-archive.json
    python3 -m py_compile core/sim/contract_range_archive.py

The source imports the three existing reference modules. The receipt contains environment and SQLite file-size observations; different filesystem/SQLite settings may change logical file sizes. Ephemeral fixture keys and temporary databases are discarded.

| Path | Git blob SHA-1 | SHA-256 |
|---|---|---|
| core/sim/contract_range_archive.py | 71c7c78370c722cd81fa88de407e1d9db3956798 | 1eb7c1c0f466f7ae7384cc9fc0fabdbfb367cbb9cb52655e3f5f4baa05775acd |
| docs/verification/contract-range-archive.json | 21a4c860470faf4864eb39688e9f6b07620c6944 | aa9a930ef7f3405bc1e548d32c7d8d580527b930e3dd1183d937a3926692eeb1 |

Exact reference dependency blobs: contract_batch_reference.py fe242448a1bbed95b1db674ff1f1ab65c9da3d18; contract_batch_journal.py 92113b9b047aea3fe20796a63abe320473accd3b; contract_range_reference.py 6d275b7aaffaf2850ff5bf1b4bebdb31bf33dd64.

## STATE-06 gate

Specify a bounded checkpoint export and independent verifier in opt-in TypeScript against the pinned upstream canonical encoding and shadow signature implementation. Cross-check canonical fixtures and hashes across runtimes; distinguish commitment-only and fully replayed evidence in the API. Qualify an independently authenticated checkpoint publication/storage interface, including restart and rollback tests with the independent checkpoint retained. Study safe capacity expansion and archival availability separately from local recognition. Preserve existing evidence and explicitly measure any new storage tradeoff.

TypeScript interoperability, Lean verification, native Bitcoin qualification, original contract standing integration, production persistence and independent audit remain open. No mainnet use, global freshness, custody value transfer, spend authority or consensus-level post-quantum enforcement is claimed.
