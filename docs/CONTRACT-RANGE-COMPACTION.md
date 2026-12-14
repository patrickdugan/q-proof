# QPROOF-STATE-04: compact signed range evidence

Status: RANGE_REFERENCE_PASS. Based on STATE-03 at 173b41ed4d4a57b6840899c53b771383b2ebf0db. This independent off-chain reference studies compact retention for generic contract agreements using actual SLH-DSA-SHA2-128f signatures over synthetic fixtures. The existing Q-Proof core, Type B/C formats, wallet and Bitcoin consensus are unchanged.

## Three evidence levels

The STATE-02 flat transcript fingerprint requires the complete transcript to recompute. It does not offer a selective opening interface. This stage introduces a separate v2 signed range format rather than claiming to compress previously issued STATE-02 certificates. Reuse the exact STATE-02 scope and state-body encodings, with the independently authenticated fixed two-party roster, funding amount, prior state and scope as premises.

* Full range: check every body, allocation and predecessor under the STATE-02 relation; derive the v2 manifest and verify both original SLH signatures.
* Compact index: retain the signed manifest, ordered 64-byte state IDs and final state body. Recompute the Merkle root and check the exact head body, including its sequence, predecessor and terminal flag. This authenticates the index and head, not the semantics of omitted bodies. A verifier that previously validated the full range may keep a locally trusted record of that fact, subject to the storage and independent checkpoint assumptions in STATE-03. This experiment does not implement that record or its persistence.
* Selective opening: retain or receive a signed manifest, one sequence, its state ID and a Merkle path. Independently verify the original signatures and membership. This proves approval of a slot commitment within the signed range, without revealing its state body. It does not establish that the committed state is well formed, its history is available, or any actual allocation was valid.

For full semantic replay, retain or obtain the full bodies and prior state. Compaction of the local working index is useful when the full material can be archived separately; archival availability is an independent requirement. An authenticated index from a new peer cannot be used as a substitute for full history validation. New v2 signatures are needed; old flat v1 certificates retain their own verification relation.

## Candidate range encoding

The canonical manifest has exactly eight fields: format (qproof-state-range-v2), scope (dual state-scope fingerprint), first (positive uint32 sequence), count (1 to 256), previous (prior state ID), head (last state ID), terminal (boolean) and root (64-byte dual Merkle root, hex). All fields bind the exact signed range. The context is QPROOF/STATE-RANGE/v2. The end sequence must fit in uint32.

Let D(tag,data) be SHA256(ASCII(tag) || LF || data) concatenated with SHA3-256 of the same input. Let S be the 64 raw scope bytes, followed by first and count as four-byte unsigned big-endian integers. For each real index i starting at zero, the leaf is D("QPROOF/RANGE-LEAF/v2", S || u32(i) || state_id_bytes). Pad to the next power of two with D("QPROOF/RANGE-PAD/v2", S || u32(i)). An internal node is D("QPROOF/RANGE-NODE/v2", left || right). A membership path has exactly ceil(log2(count)) siblings in leaf-to-root order. Ordering is positional. The full index checks canonical padding; an individual opening verifies its claimed membership against the signed root, not the consistency of every unseen leaf.

The existing two SLH-DSA-128f signatures remain 34,176 raw bytes in total. The reference defines candidate byte accounting with four-byte magic tags and four-byte big-endian length framing for variable-length JSON fields. Full records include framed manifest, raw signatures, framed prior body and framed state transcript. Compact records include framed manifest, signatures, packed 64-byte state IDs and framed head body. Openings include framed manifest, signatures, four-byte sequence, 64-byte state ID and raw siblings. These are measured encoder lengths, not a qualified wire decoder. The reference verifies typed objects and has no production parser, storage or transport API.

## Measured retention costs

Both signers actually signed each reported range. The full and compact columns refer to the exact same signed v2 manifest and original signatures.

| States | Full framed range | Compact index with head | Selective opening | Merkle path |
|---:|---:|---:|---:|---:|
| 1 | 35,376 B | 35,220 B | 34,880 B | 0 B |
| 3 | 36,058 B | 35,348 B | 35,008 B | 128 B |
| 16 | 40,499 B | 36,182 B | 35,137 B | 256 B |
| 64 | 56,915 B | 39,254 B | 35,265 B | 384 B |
| 255 | 122,394 B | 51,480 B | 35,394 B | 512 B |
| 256 | 122,737 B | 51,544 B | 35,394 B | 512 B |

At 256 states, the authenticated working index is 58.0045% smaller (71,193 bytes saved), or 201.34 bytes per state instead of 479.44. This excludes the independently pinned roster, scope, timestamps, any archive copies and storage overhead. Retaining an external archive still incurs its storage cost. The index grows linearly in count. A verifier that already holds the authenticated manifest and signatures needs only the additional raw sequence, ID and path fields (580 bytes at 256 states) to check membership. A standalone opening includes the signatures, so its size is much larger.

## Conflict evidence and the limit of compaction

Under the candidate range approval convention, two valid openings for the same scope and sequence with different state IDs establish inconsistent signed slot commitments. Different segmentation of the same approved state does not cause a conflict. The measured synthetic pair, from a 256-state range and a one-state overlapping range, occupies 70,274 bytes including both signature pairs. This is evidence of inconsistent commitments by the pinned roster, not a conclusion about which allocation is valid. Retaining authenticated indexes permits construction of such openings for their slots without fetching full state bodies.

The negative scope control uses a synthetic signed slot commitment with no matching disclosed body. Its selective opening verifies; full and head-body verification refuse it. This demonstrates the necessary distinction between membership and semantic replay. Cryptography authenticates what the signers committed to; body-level validity still requires the bodies and the application relation. A head-only checkpoint also cannot recover or prove the earlier approved states. A compact working index should therefore never replace an archive when complete replay or application-level dispute evidence is required.

This reference qualifies same-slot commitment conflicts only. It does not replace the complete STATE-03 cross-batch journal, prove durable conflict retention, decide parent/terminal conflicts for arbitrary disconnected histories, or solve withholding, global freshness or storage rollback.

## Executed evidence

Python 3.13.5, OpenSSL 3.5.5. Two complete runs generated fresh ephemeral fixture keys and produced byte-identical receipts. All 651 assertions passed: six full-range checks, six compact-index checks, six independently signed openings, 595 path checks, three overlap checks, four evidence-scope controls, three terminal checks, and 28 negative header/index/opening/signature controls. All real slots in all six measured ranges were opened and checked against their roots; the 595 path checks do not each reverify SLH signatures. The original STATE-02 71-check batch and STATE-03 139-check journal were independently rerun, each reproducing its committed receipt exactly in the same environment.

Run from the repository root:

    python3 core/sim/contract_range_reference.py > /tmp/contract-range.json
    cmp /tmp/contract-range.json docs/verification/contract-range-reference.json

The existing contract_batch_reference.py is the sole project-local dependency. It matches Git blob fe242448a1bbed95b1db674ff1f1ab65c9da3d18. A different compatible OpenSSL version may alter the environment field. No fixture private keys or signatures are distributed.

| Path | Git blob SHA-1 | SHA-256 |
|---|---|---|
| core/sim/contract_range_reference.py | 6d275b7aaffaf2850ff5bf1b4bebdb31bf33dd64 | af5be16343008f2b16cf34785e405c2df14e11cef44d944763be26bda5c46570 |
| docs/verification/contract-range-reference.json | 7ddd318c3d1cf6a4fe49b13249944d97203cdb0b | 3080dee6dfcaf195c130745f94bbf09eb24a1116217eb4f9624631d2a9d9ad69 |

## STATE-05 gate

Qualify a separate persistent working-index and archive interface under explicit local trust and availability assumptions. Initially validate complete v2 transcripts, retain their original signed manifests and indexed commitments, and record independently authenticated checkpoints. Recheck the complete retained evidence and refuse unavailable or inconsistent histories. Test overlap and terminal rules, archive corruption and ordinary process interruption with synthetic fixtures. Compare working-set storage against full retained storage including archive copies. Add canonical bounded decoders and cross-check the candidate against the pinned Q-Proof TypeScript shadow verifier. Keep the evidence levels separate in types and API results.

Applications such as renewable DLCs, vaults and channel snapshots can choose what evidence they must retain. The current model has no application-specific state machine, full funding standing integration, native Bitcoin test, Lean proof or independent third-party review. TypeScript interoperability and persistent compaction remain unqualified. No mainnet use, spend authority, global freshness or consensus-level enforcement is claimed.
