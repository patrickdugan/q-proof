# QPROOF-STATE-01: bounded contract lifecycle evidence

Status: SYMBOLIC_REFERENCE_PASS / FINITE_CHECK_PASS. This is a separate, opt-in research branch in Q-Proof, based on the qualified generic Taproot extension at cf0de7edc4ae8804169efe32a9736470f56f128e. No production code, existing receipt format, custody accounting or Bitcoin spending rule changes. No computation VM dependency.

## Purpose and interface

The original Taproot relation authenticates the setup and funding of one contract. A long-lived contract also needs to record subsequent agreements about allocation, application terms or a final intent. The smallest useful common interface is a signed, ordered history of amendments to a fixed funding agreement.

This reference is deliberately a closed mathematical model. The original funding outpoint, network, policy, total amount, participant roster and genesis state are independently pinned. The roster has one to eight distinct ordered abstract participant keys; all of them must approve every amendment. This is not a threshold-wallet implementation. An amendment contains a version, exact network/contract/funding/policy scope, sequence number, previous state identifier, kind (amend or final), application-state identifier, allocation in roster order and fee reserve. Allocation plus reserve must equal the fixed total, with nonnegative integer amounts. The genesis state is a trusted setup input and cannot be imported as an amendment.

The model uses injective length-prefixed symbolic state identifiers and a test-only exact-message certificate oracle. The oracle is not a cryptographic verifier. In a real extension use independently enrolled PQ keys, upstream canonical encoding, a fresh domain for state statements and dual fingerprints; bind the precise application state to the agreement. Reuse a qualified funding relation rather than accepting a peer's claim of root standing. Agree on per-party shadow identities and their consent during original enrollment; the present generic Taproot protocol binds one shadow authority, so it does not supply this multi-party policy automatically. Post-compromise state authorization would rely on those uncompromised, previously authenticated PQ authorities. No new classical signatures after compromise establish new original participants.

## Local history semantics

- Ingest each structurally valid, fully authorized state certificate into a retained local journal, even if predecessors have not arrived. Repeated certifications of the exact same state body are duplicates. Invalid records do not introduce conflicts.
- Two distinct authenticated bodies for one sequence or predecessor constitute a local conflict. A signed extension of a terminal intent is also conflicting. Conflict does not disappear when funding or timestamp evidence temporarily leaves the chain view, provided the journal survives.
- Evaluate the whole retained bounded set. Require a contiguous predecessor chain from the pinned genesis. A gap is incomplete. A locally acknowledged head must appear in the chain; a truncated archive cannot silently roll back to an older state. A capacity overflow fails closed. The experiment bounds sequence at 16 and retained bodies at 32.
- Recognition of the funding root is an independent premise. A valid state history with an unrecognized root cannot yield recognized entitlement. If the root reappears, replay the retained evidence. Conflicts are reported separately from root recognition.
- Report known-prefix or terminal-intent, never a globally latest state. A peer can withhold a signed suffix; an acknowledged head establishes only a local lower bound. No finite delivered certificate set establishes that no additional state exists without further assumptions.

All updates conserve the fixed funding amount. The model has no rollover, splicing, deposit, withdrawal, key rotation, unilateral update or transfer of standing balance. Terminal intent is an agreement record, not evidence that a transaction closed the contract. Chain inclusion, exact spending transaction, confirmed payouts, unspentness, fees, finality and any remedy require separate qualified relations. A valid application record cannot by itself authorize a Bitcoin spend.

The pure journal operations model retained local evidence. There is no implemented durable store, cross-process locking, authenticated backups, proof of archive completeness, or rollback-resistant persistence. The checkpoint and initial pins are independently trusted. Losing both the journal and the checkpoint defeats the local rollback condition.

## What this gives ordinary financial contracts

For a vault, a state can represent a jointly approved withdrawal or a change to a permitted destination policy, scoped to the original funding. An actual withdrawal or changed funding set requires a separate successor-funding relation and exact transaction verification.

A renewable DLC can commit to revised terms and allocations under the original agreement. An oracle's event signature and evidence of CET/refund eligibility remain independent, as in the QPROOF-DLC-01 reference on its own branch. A rollover that consumes the funding outpoint needs a new authenticated funding record.

A Lightning-style channel can use PQ-signed balance snapshots or checkpointed state evidence. This model does not implement Lightning commitment transactions, HTLCs, revocations, breach remedies, splices or unilateral closes. A signed checkpoint establishes entitlement at that checkpoint; it leaves intervening updates unqualified. The latest observed state is distinct from the state actually settled on chain. Applying a new state convention must preserve the native channel protocol.

The same interface is useful for escrow and jointly controlled treasury agreements. Application digests and interpretation rules must be separately specified and authenticated.

## Quorum result

For n distinct fixed members and approval sets of size at least k, the minimum intersection is max(0,2k-n). With at most f equivocating members, every pair has an honest member in common exactly when 2k>n+f. This precludes two conflicting certificates at one slot only if honest members approve at most one incompatible body at that slot under the same scope, and persist that decision. To make approval possible with f absent members, k<=n-f is necessary and sufficient at the level of member counts. Both bounds admit an integer k precisely when n>3f.

This follows from |A intersect B|=|A|+|B|-|A union B| and a pair of k-subsets with union as large as possible. When the minimum intersection is at most f, there exists a choice of faulty members covering it. It is a combinatorial obstruction to a quorum-only safety argument, not a cryptographic attack. These conditions do not prove an asynchronous distributed protocol live, or an n-of-n wallet capable of threshold spending. The executable lifecycle reference retains unanimity and does not adopt threshold policies.

| Members n | Fault bound f | Thresholds satisfying both bounds |
|---:|---:|---|
| 2 | 1 | None |
| 3 | 1 | None |
| 4 | 1 | 3 |
| 7 | 2 | 5 |

For a two-party DLC or channel, unanimous approval gives the strongest simple shared agreement convention, but either party can withhold future approvals. Keep availability claims separate from evidence recognition.

## Executed evidence and reproduction

Both standalone sources were executed twice in the JavaScript tool runtime, with byte-identical serialized results. The exact source and receipt bytes were fetched from the remote after committing. These are model checks, not cryptographic qualification or CI results.

| Check family | Passed |
|---|---:|
| Baseline, scope, invalid certificates | 35 |
| Acknowledged head, retained conflict, bounds | 13 |
| All delivered subsets of five candidate records | 32 |
| All permutations of those subsets | 326 |
| Allocation conservation | 5 |
| Conflict monotonicity within the bounded set | 51 |
| Lifecycle total | 462 |
| Quorum combinatorial checks, n=1..8 | 18,084 |

The 326 permutations include empty and partial views. Tests cover conflicting signed states, replay, invalid records, loss of root recognition, recovery of the root view, signed extensions after terminal intent, withheld ancestors and acknowledged-head regression. Conflict monotonicity applies to retained, valid, in-budget evidence; archive overflow is a distinct fail-closed status.

Replay with Node >=22 from the repository root:

    node core/sim/contract_lifecycle_model.cjs > /tmp/lifecycle.json
    cmp /tmp/lifecycle.json docs/verification/contract-lifecycle-model.json
    node core/sim/contract_quorum_bounds.cjs > /tmp/quorum.json
    cmp /tmp/quorum.json docs/verification/contract-quorum-bounds.json

| File | Git blob SHA-1 |
|---|---|
| core/sim/contract_lifecycle_model.cjs | 287e55d938510d575de8a52ad59c15a64d4f17db |
| docs/verification/contract-lifecycle-model.json | 4eeb7b6ec2aca2a6c8519ceff8f6711f7ce04c73 |
| core/sim/contract_quorum_bounds.cjs | 57235b9e22635f43969cbbc205cd0274653fa38a |
| docs/verification/contract-quorum-bounds.json | ebfc4d5d499886ccf658f544c447efd455649095 |

## Next qualification gate

Specify a bounded opt-in state record in upstream TypeScript using canonical data, the qualified original contract enrollment, exact per-party PQ authorization and a local retained evidence store. Review how to authenticate the roster, transition semantics, application identifier and terminal state. Independently test durable replay, restart and conflict retention. A signed state must stay separate from any spend or payout verdict. Add actual SLH signatures through the existing implementation, independent interoperability controls and a formal model of history consistency, conditional uniqueness and local knowledge under withholding.

For performance, two SLH-DSA-SHA2-128f signatures per update would be 34,176 raw signature bytes. That is arithmetic based on the existing signature format, not a benchmark. Study off-chain checkpointing and batching as explicit policy choices, measuring the coverage lost between checkpoints; do not claim checkpoint signatures authenticate unapproved intermediate states. Additional timestamp publication, if required, has its own cost.

After this gate, qualify separate synthetic vault, enumerated DLC and channel-state adapters; preserve all prior Q-Proof semantics. Actual native Bitcoin tests, real signatures, TypeScript integration, persistence, application-specific state machines, Lean verification and upstream review remain open for this campaign. No mainnet use or consensus-level PQ enforcement is claimed.
