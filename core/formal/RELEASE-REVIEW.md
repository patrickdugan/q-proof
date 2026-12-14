# QPA-10: Maintainer review and release readiness

**Disposition: REVIEW READY; RELEASE NOT QUALIFIED.**

This is a documentation and evidence handoff for the independent Q-Proof audit. The candidate is the exact [integrated commit a46447dd09f9](https://github.com/patrickdugan/q-proof/tree/a46447dd09f9982d28b4c3f95791a0e75a8e7e49), already reviewed in [draft PR #8](https://github.com/patrickdugan/q-proof/pull/8). QPA-10 changes no runtime source, wire format, signature primitive, policy semantics or prior test fixture. All implementation qualification is inherited from the pinned candidate; the release packet records and independently checks its evidence.

The upstream source baseline is [a87198d203ce](https://github.com/timechainimmortality/q-proof/tree/a87198d203ce30a7cd6c1361e1fa200554266688). A fresh comparison with upstream [6ba3979066d9](https://github.com/timechainimmortality/q-proof/tree/6ba3979066d9c4773f98c1cbf34d3df65dbbedb6) shows a single announcement-only commit. The contributor fork main remains at the original baseline. Recheck upstream drift before a real submission.

## Evidence to review

| Evidence | Observed result |
|---|---|
| Integrated candidate CI | [run 49313008720](https://github.com/patrickdugan/q-proof/actions/runs/49313008720), completed successfully |
| Lean 4.19.0 | 66 declarations in nine files; no placeholder axioms; standard foundations only |
| Specification map | 26/26 claims, 17 conditional contract claims and nine bounded implementation claims |
| Traceability | 52 claim-to-declaration references; 47 carried source blobs; 16 exact core mirrors |
| Integrated tests | 138/138: core 79, companion 13, shared engine 20, cloud 26; zero skips |
| Separate baseline controls | 3/3 in the integrated workflow |
| Native Bitcoin Core | Isolated regtest verification passed |
| Bounded model | 1,262,080 scenarios, zero reported violations of the seven registered properties |
| Seeded implementation simulation | 128 trials, zero reported failures |
| TypeScript and asset builds | Passed in the candidate CI checkout |

The declaration count includes supporting arithmetic, conditional contracts and restated lemmas. The proof system checks the abstract statements and their assumptions. A wallet implementation safety claim requires additional evidence. The model and simulations are bounded and do not constitute a statistical estimate of real-world payment safety.

[RELEASE-EVIDENCE.json](RELEASE-EVIDENCE.json) records the exact tested commit, completed run, declaration names, all 57 changed file blobs and the open release gates. [CLAIM-LEDGER.json](CLAIM-LEDGER.json) is the detailed theorem correspondence. [INTEGRATION-LOCK.json](INTEGRATION-LOCK.json) preserves earlier campaign pins.

## Recommended order of maintainer review

The integrated candidate changes eleven primary runtime files (143 added and 53 deleted lines), including nine core modules and two application callers. Ten further files synchronize the core mirror and manifest. The other 36 files are verification sources, reports, tests and CI. The prior seven draft PRs preserve the separable review history.

| Priority | Review unit | Maintainer decision |
|---|---|---|
| First | Specification and theorem wording | Agree on the ownership convention, assumptions and status semantics before describing any release as protected. |
| High | Standing policy, timestamp and chain observation contracts | Confirm conservative evidence handling, historical cutoff assumptions, consistency and failure behavior across clients. |
| High | Custody resource and accounting contracts | Confirm documented depth semantics and per-link value reporting; defer transaction-wide allocation changes to a versioned proposal. |
| Normal | Encoding and receipt compatibility | Review the admitted data contract and demonstrate preserved valid historic encodings and algorithm-aware recovery. |
| Normal | Registry verification | Confirm current producer schema, key trust and local continuity contracts; review operational and privacy assumptions separately. |
| Continuous | Lean, tests and reproducibility | Preserve the source pins, assumption ledger and scope limits in every accepted patch. |

These are proposed review priorities, not CVSS scores or evidence of production compromise. The individual contributions can be reviewed separately, with the consolidated branch providing evidence that their current versions work together. Existing implementation changes should receive maintainer review before release.

## Decisions and release gates

### G01 — Standing convention and documented semantics

Status: maintainer decision. Resolve multiple historical commitments, recovery/re-enrollment rules, conservative amounts, and user-facing standing labels.

### G02 — Mainnet historical evidence and chain-view contract

Status: open. Define independently authenticated historical cutoff, selected-chain consistency, revalidation and contextual header requirements.

### G03 — Cryptographic interoperability

Status: open. Independent PQ validation vectors, external BIP-322/OTS interoperability, algorithm-aware historical recovery corpus.

### G04 — Wallet/device integration

Status: open. Run full platform suites and native storage, backup, restore, migration and release build tests on supported devices; retain a rollback plan.

### G05 — Registry and operations

Status: open. Independent key pin policy, retention/availability, optional checkpoint continuity, privacy and operational assurance.

### G06 — Accounting and caller contract

Status: maintainer decision. Adopt per-link reporting and an explicit policy for compatible grants before claiming transaction-wide conservation.

### G07 — Build and review provenance

Status: open. Maintainer review of actual source diffs, dependency review and release artifact reproducibility; independent approval before publication.

### G08 — Formal assurance claims

Status: open. Maintain explicit assumptions and traceability; full implementation refinement or an independently accepted equivalent assurance argument before calling the wallet formally verified.

A successful result on any one gate does not close the others. The release decision requires maintainer acceptance and the appropriate independent evidence for each gate. Real-device, production infrastructure, external cryptographic and full consensus/implementation qualification remain open.

## Maintainer note for the README and CORE.md

Suggested scope wording for maintainer approval:

> Q-Proof supplies locally verifiable, dated ownership and custody evidence under the verifier's chosen standing convention. Its guarantees depend on authentic signatures, eligible historical timestamps, a consistent selected chain view, adequate evidence availability and bounded successful verification. The current core selects the earliest eligible key in the effective candidate set and treats unresolved competing evidence conservatively. Custody reports concern the presented link. Independent formal review checks scoped contracts and supporting mathematics. Bitcoin consensus, ownership recovery procedures and wallet operational security have their own assurance requirements.

Resolve the distinction between the existing single-key standing selector and the README's language about multiple historical commitments before adopting a single normative statement. Preserve backward-compatible receipt bytes and the existing protocol until maintainers make that decision. Any later change to standing semantics or accounting should be explicitly versioned and reviewed.

## Safe release workflow

Use the pinned candidate as the review baseline and keep release artifacts separate from research results. Review the small primary-source diff and accompanying evidence, obtain an independent second reviewer, run the supported platform and interoperability gates using non-production fixtures, and record the accepted source commit and artifact digests. Keep a reproducible prior release and an explicit rollback/migration decision. No release publication, upstream notification or production rollout has been authorized by this packet.

This handoff adds no new security reproduction cases. The current report and evidence remain on the contributor fork. `verify-release-evidence.mjs` provides a static check of the evidence inventory and verifies that the handoff changes only the designated release documentation/checker files relative to the tested candidate. It does not run the wallet or contact any service.

## Handoff integrity check

Independent remote-tree verification passed at `9850d2861827b247e681305ead699cb6c471bc55`: all 1,809 pre-existing candidate blob paths were unchanged, all 57 changed-file entries in the release evidence matched the tested candidate, and exactly three release-review files were added. The structured evidence totals and eight unresolved release gates were checked. The standalone Node checker is included for a local checkout; the executed check used the remote Git trees through the connector rather than the Node wrapper. No fresh runtime tests were needed for this documentation-only handoff; the exact parent candidate's full CI was independently inspected.
