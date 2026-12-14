# QPROOF-DLC-01: conditional contract entitlement

Status: REFERENCE_PASS, application integration unqualified. Based on qualified generic Taproot standing at cf0de7edc4ae8804169efe32a9736470f56f128e. This independent reference extends the application semantics, not the production wallet, Type B/C custody graph or Bitcoin consensus. There is no dependency on a computation VM.

## Why DLCs and general Taproot

The pinned DLC specification uses a 2-of-2 P2WSH funding output, mutually agreed CETs and a timelocked refund. That conventional profile can use a separately authenticated and timestamped agreement without a Taproot leaf; its funding authority needs a separately reviewed P2WSH relation. Taproot DLCs can instead use the generic adjunct, provided their setup and actual funding relation are supported. The Taproot extension is not a drop-in change to the published P2WSH DLC transaction or negotiation format. Preserve the original DLC adaptor signatures and settlement rules. Rebuilding the Taproot output changes the affected transaction graph and signatures.

Contract participants agree to an application digest before funding. The existing Taproot ContractPolicy.application_digest field is the intended point of attachment. In a two-party DLC require both actual counterparties to consent, with identities and authority independently established. A permissionless spending condition or bare aggregate key is insufficient evidence of the identities of the original counterparties. Do not turn the application result into a Type B root or transferable balance.

## Executable reference

[core/sim/dlc_standing.py](../core/sim/dlc_standing.py) implements a deliberately small profile: two parties, one oracle, finite enumerated ASCII outcomes, one funding amount, and height-only CET/refund schedule. It uses actual SLH-DSA-SHA2-128f verification with OpenSSL. It does not parse DLC messages or Bitcoin transactions.

The candidate terms record has exact keys:

- format = qproof-enumerated-dlc-terms-v1; network = display-order genesis hash (32 bytes); event_id = opaque 32-byte event identifier; announcement = opaque 64-byte dual fingerprint of an independently authenticated announcement; oracle_key_id = existing key_ plus SHA-384 of the DER public key.
- parties = two objects {id,payout_script,collateral_sats} with distinct strictly sorted 32-byte identity IDs and distinct fixed script bytes. Scripts in this reference have P2TR or P2WPKH shapes only. This is a byte-level restriction, not a proof of script control.
- funding_sats = positive bounded integer; outcomes = 1 to 256 strictly sorted {label,payouts} records, with two integer payouts in party order. Each payout is zero or at least 1,000 sats. This conservative research restriction avoids unspecified dust handling; it is not a general Bitcoin dust rule. Principal is the sum of collateral, and every row pays exactly that principal. Funding may include an additional closing fee reserve.
- cet_height and refund_height are integer block-height schedule bounds, strictly ordered and below 500,000,000. They are abstract schedule eligibility points, not a Bitcoin transaction finality implementation.

Define application_digest = SHA256(data) || SHA3-256(data), hex encoded, where data is ASCII("QPROOF/DLC-TERMS/v1\n") || canonical(terms). All fields are constrained ASCII strings or bounded integers; canonical sorted-key JSON agrees with the existing canonical grammar for this subset. The terms and amount must match independent local pins obtained from qualified contract agreement and the chain view. The reference does not verify that provenance. A future adapter must recheck both pins and the target output under the current recognized contract view. No peer-supplied standing flag can substitute for it.

### One PQ oracle signature per event

Use a separately enrolled SLH oracle identity. Its relationship to the classical DLC oracle, exact announcement, event definition, allowed outcomes and pre-compromise provenance must be independently authenticated. The prototype's announcement fingerprint and event ID are opaque pinned inputs. Defining and verifying their exact DLC TLV mapping is a future gate.

A new signature domain QPROOF/DLC-ORACLE-OUTCOME/v1 binds canonical {format: qproof-dlc-oracle-outcome-v1, network, event_id, announcement, oracle_key_id, outcome}. It carries no contract ID, collateral, payout or counterparty identity. All contracts referencing the same event and oracle can reuse one public signature. The oracle need not learn their terms. The raw SLH signature is 17,088 bytes, the existing DER public-key encoding is 50 bytes. These are off-chain costs; any timestamp publication, transport framing or actual CET fee is separate. This new statement does not replace the conventional Schnorr oracle attestation or enable a CET.

### Result semantics

For a fixed independently authenticated view, verify all bounded delivered candidate records under the pinned oracle key and context. Ignore malformed or invalid records; an excess of 32 records returns unresolved. Repeated copies of the same valid outcome do not create conflict. Two distinct verified outcomes return oracle-conflict regardless of order. A unique verified outcome at or after the CET schedule point returns event-entitlement with the exact payout allocation; before that, or with no verified outcome, return pending. After the refund schedule point a separate refund_schedule_eligible field returns the agreed collateral-return allocation. An event entitlement and that schedule flag can coexist.

This last rule matters for ordinary DLCs: the passage of a refund timelock does not make a CET invalid, and lack of delivered oracle evidence does not establish that an oracle never attested. The schedule flag is neither exclusive ownership nor proof that a valid refund transaction exists. An independently authenticated spend, exact payout scripts/values/fees and the canonical chain must be checked separately. Oracle signature validity establishes what the pinned oracle reported, not the truth of the external event. Equivocation is detected only for delivered evidence. A future persistent evidence store must retain conflicts and handle withholding; a local result is not a global absence claim.

## Executed checks

Python 3.13.5, OpenSSL 3.5.5 (27 Jan 2026). Two fresh runs produced identical receipt bytes despite independent ephemeral key generation. All keys are temporary synthetic experiment keys, discarded after execution. No live funds or network services.

| Group | Passed |
|---|---:|
| Real SLH, exact key/signature sizes and allocations | 7 |
| Scope and signature controls | 10 |
| Independent pin controls | 3 |
| Schema controls | 8 |
| Budget | 1 |
| Duplicate/order/conflict | 3 |
| Refund and event timing | 4 |
| Exhaustive local outcome-set/height cases (8 subsets x 31 heights) | 248 |
| Conservation in returned allocations | 126 |
| Total | 410 |

Replay from repository root:

    python3 core/sim/dlc_standing.py > /tmp/dlc-standing.json
    cmp /tmp/dlc-standing.json docs/verification/dlc-standing-reference.json

The receipt records the OpenSSL version; a different compatible version may change that field. Exact SHA-256 of tested LF source: 5318e49708c107c970a2820f0dc10015e57fabe01303571b99ab972891470548. Receipt: f2decfbef29bf998a60024ec4997cba56d2b655b88b1271c09c35cc5dc2a2365.

## Next three generic qualification tracks

**P2TR single-key enrollment.** Implement a narrowly scoped BIP322 simple key-path verification arm for ordinary P2TR in a reviewed versioned receipt policy. Verify the actual output script and signature against the exact claim binding, and preserve the existing shadow signature, timestamp, cutoff, competition and custody invariants. Do not treat a general script-path satisfiability proof as ownership. Test official vectors, wrong network/output/claim, legacy compatibility and isolated regtest. Ordinary already-funded key-only outputs need no adjunct; they require authenticated pre-compromise receipt evidence. For a newly constructed key-only output optionally consider a tree containing just the adjunct; the current graft requires a nonempty original tree, so this variant requires its own tests.

**MuSig2 contract consent.** Define an explicit BIP327 n-of-n aggregate-internal-key policy with individually authenticated participant identities, exact compressed participant keys, ordering and tweak context. Recompute aggregate key using a reviewed implementation and official vectors, then bind the actual internal key and Taproot output. Require each original member's independently verified setup consent. Use the generic adjunct for new contracts. Keep n-of-n separate from k-of-n script thresholds. Do not infer participant identities from one aggregate signature. A pure key-path aggregate funding profile may use independent off-chain evidence without an adjunct. Compare key-only and tree-based profiles. No new signing or nonce-generation code is needed to qualify the public verification relation.

**DLC native integration.** Port this reference into an opt-in TypeScript application adapter; use existing shadowVerify and canonical/hash functions and cross-check against the Python/OpenSSL controls. Authenticate classical oracle announcement and corresponding PQ key enrollment before funding, specify exact event ID and canonical announcement mapping, and prove both counterparties' consent to terms with a verified funding relation. Test conventional P2WSH and Taproot separately, with actual isolated regtest DLC fixtures and reviewed libraries. Parse exact signed offer/accept terms, check funding bytes, CET/refund output mapping, fee/dust treatment and mature canonical settlement evidence. Never infer the selected outcome solely from the payout transaction. Preserve the independent PQ event signature and the agreed schedule, distinguish recognition of entitlement from actual confirmed payouts, and test reorgs, late events, missing evidence and conflicting oracles. Numeric outcomes, multi-oracle policies, collaborative closes, negotiated amendments and rolling contracts need separate qualification. Keep the production entry point and Type B/C formats unchanged until reviewed.

## Sources and limits

- Q-Proof generic contract standing: cf0de7edc4ae8804169efe32a9736470f56f128e, docs/TAPROOT-STANDING.md and docs/TAPROOT-QUALIFICATION.md.
- DLC specification: https://github.com/discreetlogcontracts/dlcspecs/tree/9cd9148938c616690c79d99ec6f330e213c246c5 (Introduction.md, Transactions.md, Oracle.md, Protocol.md).
- Bitcoin BIPs: https://github.com/bitcoin/bips/tree/c1adae92e056679a24d0849d46a9909e5f3cbf93 (BIP322 v2.1.0, BIP327 v1.0.5).

No TypeScript runtime, existing standing integration, actual DLC transactions, adaptor signatures, Lean, or native Core checks ran for this new campaign. The prior generic Taproot qualification is inherited, not rerun. The proposed BIP322 and MuSig2 tracks are design gates only. All new evidence is a reference for defensive verification. Existing Bitcoin consensus and economic recovery limitations remain unchanged.
