# QPA-09: independent theorem and integration audit

**Status: PASS. All integrated CI gates completed successfully.** This is an independent contributor-fork review of Q-Proof at upstream `a87198d203ce30a7cd6c1361e1fa200554266688` (CORE.md blob `97c7ad7f950970f1213c2d8084881aeb6ad98f06`). Upstream `6ba3979066d9c4773f98c1cbf34d3df65dbbedb6` was compared: its only changed file is ANNOUNCEMENT.md. Keep the original source pin for reproducibility; reassess any later upstream code changes before submission.

## Evidence and classification

[CLAIM-LEDGER.json](CLAIM-LEDGER.json) maps all 23 invariants and 3 theorems to source symbols, prior campaigns, specific declaration names, scoped statements and residual obligations. "Conditional" denotes a kernel-checkable contract lemma with explicit assumptions. "Bounded" denotes source review, finite tests and/or replay. Neither label establishes complete mechanized TypeScript refinement or quantum cryptographic security. The ledger assigns 17 conditional and 9 bounded claims. Multiple claims can share a lemma and several declarations restate earlier mathematics; the declaration count is not a count of novel independent security theorems.

| Claim | Evidence | Scoped result | Remaining obligation |
|---|---|---|---|
| INV 1 | QPA-03; bounded | Injectivity for accepted inert JSON values up to semantic object-member equality; integers safe, Unicode scalar strings, bounded dense arrays and plain records. | Full encoder/decoder refinement, arbitrary JavaScript objects and cross-runtime parsing remain open. |
| INV 2 | QPA-03,04,08; conditional | Different purpose tags yield distinct abstract framed preimages; legacy v1/v2 alias uses signed format; registry uses separate prefix. | Actual byte refinement and collision/security of digest constructions remain assumptions. |
| INV 3 | QPA-03,04; conditional | Context substitution requires a signature forgery under the fixed encoding and key algorithm. | Primitive security and independent ACVP/side-channel validation open. |
| INV 4 | QPA-04; conditional | Signed receipt/link network matches caller's network; a changed signed network changes the admitted preimage. | Correct chain/network selection, cryptographic binding and separate registry network assumptions. |
| INV 5 | QPA-04; conditional | The verified pair binds exact admitted claim and Bitcoin signature to the observed output under explicit collision/forgery assumptions. | BIP-322 sighash independent refinement, primitive qualification and historical ownership are separate. |
| INV 6 | QPA-05; conditional | Each admitted abstract path composes from the expected digest; bounded native parser/path replay. | Binary parser refinement and official OTS client interoperability open. |
| INV 7 | QPA-05; bounded | Parser admits SHA-256, append, prepend operations within byte/depth/message bounds. | Full grammar proof and strict varuint compatibility remain open. |
| INV 8 | QPA-06; bounded | Pinned checkpoint, linkage, work and mainnet difficulty arithmetic under valid observation assumptions. | MTP, future time, version/context checks and global best-chain discovery remain open. |
| INV 9 | QPA-05,06; conditional | Earliest eligible verified root height under one consistent chain view; reported unsigned hints do not determine eligibility. | Temporal binding, stable historical prefix and observation snapshot required. |
| INV 10 | QPA-06; conditional | Transaction inclusion and positive depth on selected chain under authenticated root and valid proof assumptions. | SPV alone cannot establish consensus validity or current UTXO status. |
| INV 11 | QPA-02,09; conditional | At most one key in a common effective candidate universe including each presented root, with the same chain/policy. | One base source answer can yield different effective views. Completeness or historical cutoff security is separate. |
| INV 12 | QPA-01,02,09; bounded | Minima/order result under a stable view, same admitted observations and fixed budget outcomes; issue/height hints do not rank roots. | Duplicate observations and resource guards matter; signatures and malformed or mutated fields may change admission. |
| INV 13 | QPA-02,07; conditional | Per-link output sum min(total,capacity); conditional selected-grant envelope for compatible independently signed rows. | Transaction-wide accounting and re-enrollment require versioned policy; no summed independent grants. |
| INV 14 | QPA-02,07,09; conditional | For admitted exact nonnegative values, local grant monotonicity/bounds with standing input no greater than claimed input. | Full DAG induction tied to actual implementation, safe arithmetic under valid BTC inputs, consistent view and caller accounting. |
| INV 15 | QPA-04,09; bounded | Verdict bound to requested txid and output index; recipient checked when supplied. | Caller must supply actual expected payment independently; inspector defaults are not payment authorization. |
| INV 16 | QPA-05,07,09; conditional | Patched path limit includes presented link and cached subtree depth; bounded signature-work and proof sizes. | Not a complete global time/memory bound; callback/source behavior and all parsing costs separate. |
| INV 17 | QPA-08; conditional | Verify signed head under independently supplied pinned ML-DSA key; optional local adjacent-head authentication. | TOFU, key rotation, global equivocation, freshness and signing infrastructure remain open. |
| INV 18 | QPA-08; conditional | Exact bounded shape, direction, sequence and root checks for current ledger schema. | Cryptographic collision resistance and end-to-end parser/algorithm refinement open. |
| INV 19 | QPA-08; bounded | Record digest equals independently computed expected digest; head/inclusion validated. | No proof of record completeness, wall-clock truth or historical standing from signature alone. |
| INV 20 | QPA-06,09; bounded | Mainnet requires declared validated header source except explicit test override; direct root boundary patched. | Kind tag cannot authenticate an arbitrary source implementation; actual trusted chain assumption and test-network distinctions remain. |
| INV 21 | QPA-05,06,09; conditional | Positive depth and valid policy required at root/custody decision boundaries; direct root admission now checked. | Caller-supplied funding height must be SPV checked and mature; policy source and snapshot are trusted inputs. |
| INV 22 | QPA-07,09; bounded | Visible valid same-sender overlap invalidates both under admitted resource bounds; unrelated signer does not trigger overlap veto. | Unrelated records can exhaust list limits; invisible conflicts and recipient/caller semantics remain local. |
| INV 23 | QPA-07,09; bounded | When supplied, actual output script must belong to caller's independently provided payee script set. | Optional guard; script control/unique owner and expected txid/recipient are caller obligations. |
| THM 1 | QPA-02,05,06,09; conditional | Late rival excluded by stable pre-compromise cutoff or a visible eligible earlier owner observation; unresolved earlier rival blocks positive decision. | Assume no rival pre-compromise receipt, signature security, temporal binding, stable prefix, actual admitted cutoff and appropriate evidence. |
| THM 2 | QPA-02,07,09; conditional | Honest key stands given valid receipt, least verified anchor, funded cutoff, all rival/unknown guards and successful resource evaluation. | Honest availability is conditional on admissible policy, usable evidence and no resource denial; zero standing cannot imply theft. |
| THM 3 | QPA-02,06,07,09; conditional | Positive grant has an authenticated positive predecessor path under local-step/rank premises; partially standing output may include other nonstanding roots. | Global conservation, exact per-output attribution, local evidence consistency, full evaluator refinement and cryptographic/consensus assumptions remain open. |

## Three security theorems

**THM 1.** Under authenticated, eligible anchor observations with a stable historical prefix, all rival anchors that can be made only after compromise lie beyond a safe cutoff. A verified earlier owner observation, or an unresolved earlier owner observation in the effective candidate set, independently blocks a rival from standing. This does not address rivals that already had valid pre-compromise receipts; that is the separate owner-multiple-binding convention.

**THM 2.** State the complete success guards. The honest root's signatures and anchor must check, the caller must have an admissible cutoff and confirmed funding at/below it, no earlier/tied or unresolved earlier rival may remain, and bounded evaluation must finish. The original unconditional-sounding retention statement is too broad. The pinned original and candidate fixtures deliberately show honest availability denied by a flood, with no transfer of standing to the rival inferred.

**THM 3.** A positive grant requires a positive contributing input. On a finite rank-decreasing proof graph, if every positive non-root node has a positively standing predecessor reached via an authenticated, correctly addressed and confirmed link, there is an authenticated positive path to an eligible root. This is a conditional graph induction. The local-step hypothesis remains a refinement obligation on the actual evaluator. The mixed-root fixture demonstrates why every root in a report need not stand when an output is partial. Whole-transaction accounting, conflicts across views and exact contribution attribution require further work (QPA-07).

The new Security.lean has ten kernel-checked declarations for these contracts, including a concrete two-view counterexample to global uniqueness. The actual root decision adds the presented receipt to the source answer. Two calls with an empty base answer can each accept a different signed root when the cutoff is later than both anchors; a shared effective universe rejects the later key. The counterexample is a local-view limitation already anticipated by upstream's threat model. It does not show a post-compromise takeover under a safe historical cutoff.

## New direct-boundary patch

The exported rootStanding previously assumed policy admission by its caller; direct calls could accept a malformed cutoff, disallowed trusted mainnet source, malformed funding height, absent candidate array, or a direct-call work limit that the default callback ignored. The new guard validates policy and funding-height shape, fails closed on absent/malformed candidate receipts, and uses policy.maxWork for the direct default charge. verifyCustody still supplies its shared budget. Synthetic signed fixtures exercise the original standing.ts under these conditions and repeat against the patch. This is defensive interface hardening, not a finding that a production payment path can be bypassed. Header trust is still an interface contract and callers must authenticate the chain and funding inclusion.

The older docs also disagree on whether multiple pre-Q-Day commitments all have standing. The deployed selector chooses the earliest eligible key and rejects ties. The README convention requires a maintainer decision before any semantic change. This branch leaves that rule intact.

## Integration and reproduction

Seven earlier fork PRs remain independently reviewable. [INTEGRATION-LOCK.json](INTEGRATION-LOCK.json) records exact source commit and original Git blob for each of 47 carried-over files; their individual workflows remain on their own branches. The integration commit copies those blobs, reconciles the app source manifest and adds the new direct-boundary patch and unified CI. Verify source pins, source parity, the exact formal declaration inventory and independent controls. The original allocation replay pins the entire custody source, so replay it against the restored upstream blob, then restore the candidate. Re-run the canonical replay against its exact baseline and the integrated candidate. Other previously isolated baseline controls remain recorded in their original PRs.

The unified workflow checks all nine Lean source files with Lean 4.19.0, the integrated core suite and TypeScript, native Core 31.3 regtest, the cloud and companion suites, rebuilt companion engine in bare VM and explorer/Lambda build. It also replays the upstream finite model and a bounded seeded simulation. Gate status is determined by checked logs, not by this plan. No mainnet funds, live AWS requests, deployment, or upstream PR submission. Generated deployment assets are built in CI but not committed.

## Qualification limits

A theorem map and abstract lemmas do not prove a real wallet's safety. External primitives, complete parser/implementation refinement, consistent chain/evidence snapshots, persistent cutoff and registry checkpoint policy, full mainnet contextual header validation, OS-level backup/storage, infrastructure privacy, official OTS interoperability and application/real-device qualification remain open. The integrated branch is a proposed review packet; acceptance and upstream release policy remain maintainer decisions.

## Executed qualification

The first [push run 49312264464](https://github.com/patrickdugan/q-proof/actions/runs/49312264464) exposed two unclosed reflexive inequality goals in the new concrete two-view witness. The fix closes them using Nat.le_refl without changing statements. The corrected commit `2cf411845173c068b21cf6980cd51ed5f8be5bd1` was exercised by [push run 49312418609](https://github.com/patrickdugan/q-proof/actions/runs/49312418609), job 151733257903. The observed step results are:

| Gate | Conclusion |
|---|---|
| Set up job | success |
| Run actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 | success |
| Check locked blobs, source mirrors and claim references | success |
| Check every Lean declaration with axiom inventory | success |
| Replay pinned arithmetic and canonical controls | success |
| Install checksum-pinned Bitcoin Core | success |
| Install locked dependencies | success |
| Replay original root-standing boundary controls | success |
| Integrated core suite and TypeScript | success |
| Companion and shared engine tests | success |
| Cloud and explorer build and cloud qualification | success |
| Bounded model and real-code seeded simulation | success |
| Recheck source lock after all temporary baseline swaps | success |
| Post Run actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 | success |
| Complete job | success |

The initial lock check verified 47 carried source blobs against their original Git commits, 16 synchronized core/app source files, all 26 claim identifiers, nine Lean files, 66 declarations and 52 claim-to-declaration references. The corrected run passed the complete Lean check, including the no-sorryAx gate, as well as the original root-boundary controls, integrated core suite with the native regtest fixture, companion and rebuilt engine suites, cloud tests and asset builds. The model/simulation and final lock check passed as well.

Selected completed-run log evidence:

```text
{"lockedBlobs":47,"sourceMirrorFiles":16,"claims":26,"conditional":17,"bounded":9,"leanFiles":9,"declarations":66,"claimDeclarationReferences":52}
"oracleChecks": 48853,
"validEncodingComparisons": 2853,
# {"baseline":true,"policyCases":4,"fundingCases":3,"evidenceCases":1,"defaultBudgetCases":1}
# {"sameSourceDifferentEffectiveView":2,"sharedUniverseUnique":true,"cutoff":true,"completeIgnored":true,"floodDenial":true}
# tests 3
# pass 3
# fail 0
# skipped 0
# {"nativeChain":"regtest","workChecks":7,"positiveSPV":4,"orphanSPV":2,"orphanCoreProofRejections":2,"oldHeight":102,"newHeight":102}
# {"baseline":false,"policyCases":4,"fundingCases":3,"evidenceCases":1,"defaultBudgetCases":1}
# {"sameSourceDifferentEffectiveView":2,"sharedUniverseUnique":true,"cutoff":true,"completeIgnored":true,"floodDenial":true}
# tests 79
# pass 79
# fail 0
# skipped 0
# tests 13
# pass 13
# fail 0
# skipped 0
# tests 20
# pass 20
# fail 0
# skipped 0
# tests 26
# pass 26
# fail 0
# skipped 0
CORE (core/src): 1262080 scenarios; violations P1=0, P2=0, P3=0, P4=0, P5=0, P6=0, P7=0; split views (informational) 8500
WEAKER (without the guards): 1262080 scenarios; violations P1=5040, P2=19460, P3=0, P4=0, P5=0, P6=5040, P7=7682; split views (informational) 28436
NAIVE: 1262080 scenarios; violations P1=179200, P2=1230848, P3=0, P4=630784, P5=0, P6=193536, P7=236544; split views (informational) 1230848
"failures": 0
{"lockedBlobs":47,"sourceMirrorFiles":16,"claims":26,"conditional":17,"bounded":9,"leanFiles":9,"declarations":66,"claimDeclarationReferences":52}
```
