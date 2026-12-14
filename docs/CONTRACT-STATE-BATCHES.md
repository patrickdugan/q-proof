# QPROOF-STATE-02: signed state batches

Status: SIGNED_BATCH_REFERENCE_PASS / SYNTHETIC_PROFILE_PASS. Follow-up to [QPROOF-STATE-01](CONTRACT-LIFECYCLE.md), starting at 7e0316d5c22f4d33bb9200a06889fa8bb51fd47d. Real OpenSSL SLH-DSA signatures over synthetic contract data, with an independent local pin. This is an off-chain evidence experiment inside Q-Proof. It changes no production wallet, Type B/C receipts, Bitcoin rules or application protocols.

## What gets approved

The reference fixes a locally authenticated network, contract ID, funding outpoint, policy fingerprint, total amount and ordered roster of two distinct SLH shadow-key IDs. Each state has a sequence, previous-state ID, kind, application fingerprint, two allocation amounts and a fee reserve. The sum is the fixed funding amount. The model permits up to 256 states per batch and a 32-bit sequence number. It cannot extend a final intent. All state and scope IDs use domain-separated SHA-256 || SHA3-256 over exact bounded ASCII/integer JSON, following the existing dual-fingerprint convention. These domains and the state record are experimental, not an extension of an existing receipt wire format.

A complete contiguous transcript from the independently recognized prior state determines one seven-field statement: format, scope fingerprint, first sequence, count, previous-state ID, head-state ID and transcript fingerprint. Both members sign the statement using the FIPS 205 context QPROOF/STATE-BATCH/v1. Approval of the complete transcript is the stipulated meaning of this context. The verifier recomputes the whole statement, checks every state and predecessor, verifies the exact roster and checks both real signatures. The transcript is not compressed away. The current reference assumes the prior state and the roster have already been authenticated by an independent local verifier.

A batch certificate confirms approval of the disclosed history at the time of batch signing. It cannot establish that its intermediate states had been separately approved at the times they were created. In particular a recipient waiting for the next batch cannot treat an unapproved update as having immediate PQ authorization. Missing transcript data fails verification. A later head-only attestation has a separate context and cannot substitute for full batch approval; its semantics cover only the presented head. Direct per-state approval also uses a separate context. The experiment checks these distinctions with actual signatures.

## Measured bytes

All five batch sizes were actually signed and verified using two SLH-DSA-SHA2-128f keys. The direct signature column is arithmetic at two signatures per state; four direct state certificates were also actually signed and verified as controls. The full batch payload below is raw signatures plus canonical manifest plus canonical transcript. It excludes enclosing transport framing, public keys (assumed locally pinned), prior-state evidence, timestamps and any other chain/application evidence.

| States | Direct signature bytes | Batch signature bytes | Manifest bytes | Transcript bytes | Full batch payload | Payload per state |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 34,176 | 34,176 | 617 | 342 | 35,135 | 35,135 |
| 4 | 136,704 | 34,176 | 617 | 1,365 | 36,158 | 9,039.50 |
| 16 | 546,816 | 34,176 | 618 | 5,464 | 40,258 | 2,516.12 |
| 64 | 2,187,264 | 34,176 | 618 | 21,880 | 56,674 | 885.53 |
| 256 | 8,749,056 | 34,176 | 619 | 87,701 | 122,496 | 478.50 |

For 256 states, the signature component is 133.5 bytes per state, a factor of 256 smaller than two individual signatures per state. Against a byte-accounting baseline of the same transcript plus 256 pairs of raw signatures (8,836,757 bytes, excluding direct certificate headers and framing), the full batch payload is 98.614% smaller. This is a change in the time and unit of approval, not a lossless compression of individual historical signatures. The single-state batch is larger than the corresponding raw-signature-plus-state baseline.

## Signature profiles

An independent small experiment generated five messages and real signatures for each of three standard algorithms using the installed OpenSSL 3.5.5 provider. It measured median elapsed subprocess signing and verification time, including process startup and file access. Each message passed correct-context verification and rejected a different context and altered message. Each raw signature had the expected size.

| Scheme | Raw signature B | DER public key B | Median sign ms | Median verify ms |
|---|---:|---:|---:|---:|
| SLH-DSA-SHA2-128f | 17,088 | 50 | 19.089 | 5.460 |
| SLH-DSA-SHA2-128s | 7,856 | 50 | 312.806 | 5.978 |
| ML-DSA-65 | 3,309 | 1,974 | 5.383 | 4.557 |

SLH-128s trades about 54% of raw signature bytes for substantially longer signing on this host. It is not currently supported by the pinned Q-Proof shadow-key implementation. ML-DSA-65 is supported there for older keys, and uses a different security assumption. This profile makes no recommendation to change Q-Proof's default or enroll new keys under another algorithm. The batch verifier uses SLH-128f exclusively. These measurements are neither a mobile benchmark nor a statistically robust performance comparison. The reference profile tests only the OpenSSL provider, not cross-library interoperability. No secret keys or signatures are retained.

## Application boundaries

A two-party DLC amendment, vault approval journal or periodic channel snapshot can use a shared batch when all parties have independently reviewed the entire agreed content. A channel requiring individually authenticated immediate updates needs a different approval policy. For Lightning, a batch is an overlay record and has no effect on the underlying commitment or HTLC protocol. Funding changes, successor outpoints, actual withdrawal execution and rollover require distinct authenticated relations. An entitlement record is not a spend or settlement verdict.

Before integrating with the lifecycle journal, define an authenticated batch evidence type whose full original certificate remains available. Conflicts must be compared across overlapping state sequences and predecessors, irrespective of how parties partition the history into batches. A different batch segmentation is not by itself a conflicting state. An overlapping incompatible state is evidence of a conflict. A valid signature on a detached manifest is not sufficient to append unvalidated transcript contents. Preserve gaps and unresolved predecessor evidence, the locally acknowledged head, conflict retention and fail-closed storage bounds. The present reference does not implement those cross-batch journal semantics or durable storage. It has no global freshness claim. Real integration must also recheck the original standing relation, exact local roster authentication and the current chain view.

## Verification

Python 3.13.5, OpenSSL 3.5.5. The signed-batch reference completed 71 checks and two runs with fresh ephemeral keys produced identical JSON receipts. Tests include complete histories at every reported size, removed or reordered states, invalid conservation, terminal states, manifest tampering (including genuinely signed inconsistent statements), scope, wrong signers, cross-context confusion, and independently pinned successor batches. The separate profile completed 60 checks. Its timing values are host observations and do not need to reproduce exactly.

Replay from the repository root:

    python3 core/sim/contract_batch_reference.py > /tmp/contract-batch.json
    cmp /tmp/contract-batch.json docs/verification/contract-batch-reference.json
    python3 core/sim/contract_signature_profile.py

A compatible different OpenSSL version may change the version string in the first receipt. Compare profile algorithm identifiers, expected lengths and check counts, and retain the new timing observations separately.

| File | SHA-256 of local tested bytes |
|---|---|
| core/sim/contract_batch_reference.py | f740ac9142d742ad10640c999e9eec75140dc6cb7fdbc1840da97566d3e06cfb |
| docs/verification/contract-batch-reference.json | 0ccfe675f22e3ce9476fd8302b7d317315ca7f853176c0ac6c2ff22c3fd3a83f |
| core/sim/contract_signature_profile.py | 5e1ff787603282a2f6319bbd8a7ac0f960d3bf1def902fa9410556cc7f3f46dd |
| docs/verification/contract-signature-profile.json | f57c77d32fbc214e4cf3216a5e59c4e0b3a60351732a555f1429e2361f080012 |

Remote Git blob identities: fe242448a1bbed95b1db674ff1f1ab65c9da3d18, 0ec014d4c8d63d0ad9988d94300175e809019727, c831b77849fef20a0216af9ffb86de5e61464654, 13f78b3e3b472a08f01fa427d520b008e488d81d, respectively.

## Next gate

QPROOF-STATE-03 should qualify the fixed-roster SLH-128f signed-batch relation inside an opt-in TypeScript module using the pinned upstream shadow verifier. Test the domain and canonical byte correspondence independently, integrate with a retained local journal and explicit predecessor pins, and prove cross-batch conflict and continuity properties in a bounded formal model. Keep head-only snapshots separately typed. Investigate checkpoint cadence and selective disclosure only with explicit application requirements and data-availability guarantees. Validate synthetic DLC, vault and channel snapshots without changing their underlying settlement protocols.

No TypeScript runtime, upstream signature interop, Lean proof, persistence, independent audit or native Bitcoin Core qualification ran for this new stage. The earlier generic Taproot and lifecycle results remain separate. No live funds or consensus-level enforcement are claimed.
