# QPROOF-STATE-03: retained signed-batch journal

Status: SIGNED_JOURNAL_REFERENCE_PASS. Builds on STATE-02 at 09bdbece7554277d6f0f80592d6a182f91e35cee. This Python/OpenSSL/SQLite experiment is independent of the production core and the underlying financial contract. All data and ephemeral keys in the qualification are synthetic. No live funds, Bitcoin transaction operations, or Type B/C changes.

## Evidence relation

Reuse the exact STATE-02 fixed two-member unanimous scope, state and signed manifest. Each journal record includes the complete prior-state body, full contiguous state transcript, manifest and two canonical unpadded base64url SLH-DSA-SHA2-128f signatures. The prior body establishes the referenced predecessor identifier; it is not an accepted state merely because a later batch names it. Only the states inside the signed transcript count as approvals. The verifier recomputes the manifest, checks every state and verifies both actual FIPS 205 signatures using the independently pinned public-key roster.

The journal retains original verified records even if their predecessors have not arrived. The batch identifier is a domain-separated dual fingerprint of the verified manifest. Equivalent certificates with the same manifest are deduplicated after signature verification; different batch segmentations can both be retained. At replay, each distinct state is indexed by its authenticated state identifier, sequence and predecessor. Overlapping transcripts that agree on state bodies contribute one approval per state. Distinct approved bodies at one sequence or with the same predecessor are a conflict, independently of batch segmentation. An authenticated final intent precludes a subsequently approved amendment, even in a disconnected suffix.

Replay requires a contiguous chain from the pinned genesis and checks two independently meaningful lower bounds: the acknowledgement stored in the local database and a checkpoint supplied from outside that database. A known conflict takes precedence over a gap in otherwise valid, in-budget evidence. A disconnected transcript gives incomplete; a contiguous history omitting either checkpoint gives checkpoint-missing. A complete replay yields known-batch-prefix or terminal-intent. The latter still refers to the approved intent, not to the settlement of an actual Bitcoin transaction. These results cannot establish the globally newest state or whether withheld evidence exists.

## Persistence and its boundary

The reference uses an isolated local SQLite file with explicit exclusive initialization and reopen, serialized BEGIN IMMEDIATE operations and synchronous=FULL. Metadata pins the original scope and genesis. Every replay re-verifies all stored batch records and the relationship between the stored identifier and the signed manifest. An acknowledgement advances only during a successful full replay in the same transaction. An independent external checkpoint is required for every view and acknowledgement; callers must retain it separately. Database loss does not authorize automatic initialization or a new contract pin.

The archive admits at most 32 complete records of at most 160,000 bytes each; each contains at most 256 states. A 33rd distinct valid record latches archive-budget, persisting the refusal across reopen. It does not retain that overflow record. Capacity limits are an experimental resource bound, not a solution for indefinitely running channels. Redundant segmentations consume capacity even when their states agree. Future compaction must preserve the original signed evidence needed for conflict detection, or give an explicitly weaker evidence guarantee. No automatic pruning is implemented.

This implementation assumes a trustworthy local filesystem, SQLite and verifier process, with independently authenticated original scope, genesis and roster. Acknowledgement pins detect truncation behind the retained checkpoint; they do not prove the database is intact or prevent malicious deletion of a previously observed conflict. Losing the independent checkpoint and journal defeats that lower-bound protection. Records are stored as plaintext synthetic data; production access control, encrypted backups, concurrent process qualification, power-loss testing, authenticated storage and rollback-resistant state are not implemented. A storage or verification error cannot establish an approved history.

## Qualification

Python 3.13.5, SQLite 3.46.1, OpenSSL 3.5.5. Two complete executions generated independent ephemeral SLH key pairs and reproduced byte-identical JSON receipts.

| Check family | Passed |
|---|---:|
| Journal continuity and verified ingestion | 4 |
| Equivalent segmentation and duplicate recognition | 4 |
| Conflicting approved states and terminal intent | 4 |
| Acknowledgement and external checkpoint | 7 |
| Reopen, interruption and abrupt process exit | 5 |
| Invalid signature, context or record controls | 8 |
| Invalid stored evidence and identifier controls | 2 |
| Scope pin and explicit initialization | 3 |
| Archive budget and durable overflow refusal | 35 |
| Full 256-state record | 2 |
| Pure replay permutations across delivered subsets of four real signed transcripts | 65 |
| Total | 139 |

The actual process-interruption control starts a transaction in a separate Python process, performs an uncommitted operation on a private temporary fixture database and terminates before commit. Reopen preserves the original acknowledged history. This is a process-exit control, not a power-failure or malicious-storage experiment.

The measured complete 256-state journal record occupies 134,158 bytes, about 524.05 bytes per state, including canonical JSON and base64url signatures plus the prior-state witness. It is a different representation from the STATE-02 raw-signature payload. The previous 71-check STATE-02 signed-batch reference was rerun and its receipt matched exactly. STATE-01 model results are separate; this stage does not count them as new tests.

Replay from the repository root:

    python3 core/sim/contract_batch_journal.py > /tmp/contract-batch-journal.json
    cmp /tmp/contract-batch-journal.json docs/verification/contract-batch-journal.json
    python3 core/sim/contract_batch_reference.py > /tmp/contract-batch.json
    cmp /tmp/contract-batch.json docs/verification/contract-batch-reference.json

A different compatible OpenSSL or SQLite version may change the environment fields; compare substantive counts and lengths. Temporary fixture databases and keys are discarded.

| File | Git blob SHA-1 | SHA-256 |
|---|---|---|
| core/sim/contract_batch_journal.py | 92113b9b047aea3fe20796a63abe320473accd3b | 2be5c7990dc5c087b728e28f7b272f35e129cef1b1e17e83375015801f2493b2 |
| docs/verification/contract-batch-journal.json | 111fca71c99270bdced6b2fbc53413c356bfbc4e | c8ebf0d71e95799cd17fee94b8a0ff3868afd75d9afc6e0e02cad9646bcad7bf |

## Next gate

STATE-04 should evaluate bounded retention and independently authenticated checkpoints for longer histories, quantify compaction versus retained conflict evidence, and qualify an opt-in TypeScript adapter using the upstream canonical encoding and shadowVerify. The local journal must consume independently verified original contract standing and enrollment, with separate application policy checks and a consistent view. Keep native application settlement separate. A checkpoint for a range can certify the entire range only when the exact approved evidence and its verification relation are available; a head-only certificate has its narrower meaning.

The current reference has no TypeScript interoperability, Lean verification, original standing integration, native chain or timestamp checks, or production persistence. The previous Taproot qualification is inherited and was not rerun. No spend authorization or consensus-level PQ enforcement is claimed.
