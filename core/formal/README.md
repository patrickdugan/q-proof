# Independent verification: standing and fan-out (QPA-02)

**Status: 12 Lean declarations kernel-checked; standalone arithmetic replay PASS; full upstream cryptographic/native suite pending.**

This directory is an upstream-oriented contribution for Q-Proof, with no dependency on QproofVM or a different protocol. The source is pinned to `a87198d203ce30a7cd6c1361e1fa200554266688`. The existing production implementation and wire formats are unchanged. This is an incremental review, not a security certification.

## Formal contracts

* Standing.lean: five kernel-checked declarations for common-view uniqueness, exclusion by cutoff, earlier rival, unchecked rival, and late funding. Valid and unchecked anchors are abstract predicates. This is a necessary-condition mainnet model, not a proof of signatures, timestamps, evidence completeness or TypeScript refinement.
* Allocation.lean: seven kernel-checked declarations for the natural-number fan-out algorithm, length, conservation, capacity and monotonicity via a prefix grant, prefix decomposition and a fee bound. The arithmetic correspondence assumes nonnegative integers and sums within Bitcoin's monetary bound. No global multi-link accounting theorem is asserted.

The first file is adapted from the earlier independent [QPA-01 work](https://github.com/patrickdugan/QproofVM/tree/4e2eaff0cacfb7e7c8a56b3e675f33bbebf66f3a/research/qproof-upstream-audit-01). Its 6,728 synthetic standing source-body/oracle comparisons passed. The first CI attempt failed on a reserved Lean identifier (`prefix`); renaming it to `preceding` preserved every statement. Push [run 49273371112](https://github.com/patrickdugan/q-proof/actions/runs/49273371112) and PR [run 49273379569](https://github.com/patrickdugan/q-proof/actions/runs/49273379569) passed at commit `68eea2a85afd8bcdb85455ab38edeb3dd70b663a`. The push job log independently confirms Lean 4.19.0 (6caaee842e94), 12/12 declarations, only `propext` and `Quot.sound` in the union of printed axiom dependencies, and no `sorryAx`.

## Independent allocation replay

The replay reads the exact pinned custody.ts Git blob, extracts the pure allocate function, removes only its TypeScript signature, and compares with an independent prefix-sum formula. The audit function ran in an isolated JavaScript runtime against the fetched source. The standalone Node wrapper also passed in the cited push CI run, including the original Git blob check and every count below.

| Check | Count |
|---|---:|
| Output vectors (length 0–5, amounts 0–4) | 3,906 |
| Exact oracle comparisons | 48,853 |
| Conservation checks | 48,853 |
| Output capacity checks | 234,425 |
| Adjacent-total monotonicity checks | 215,820 |
| Monetary-bound cases (included above) | 25 |

All checks passed. See allocate-results.json. No private keys, live networks, Bitcoin transactions or signature oracles were involved.

## Maintainer review notes

1. README's multiple pre-Q-Day commitments policy differs from CORE.md INV 11 / A5 and standing.ts S3, which choose the earliest verified key and reject ties. Please clarify which convention is normative. A documentation-only update is appropriate if current code is intended.
2. THM 2 is a conditional availability result. Its statement should include funding and anchor confirmations, admissible policy, usable header evidence, resource bounds, and no unresolved earlier competing timestamp. The selection function deliberately refuses a verdict when these fail.
3. INV 11 is scoped to a common effective candidate universe; each verification adds its presented root. State this explicitly wherever unique ownership is described.
4. INV 13 and INV 14 establish bounds for a single link. A complete transaction-level aggregation contract for multiple independently authorized input owners needs its own statement and proof. In particular, left-to-right allocation is not additive across independent totals: `allocate([5,5], 5) + allocate([5,5], 5) = [10,0]` (componentwise), whereas `allocate([5,5], 10) = [5,5]`. A consumer cannot infer a transaction-wide conserved allocation merely by summing per-link grants. Specify how applications aggregate, reject, or constrain multiple links before extending the theorem. This arithmetic observation alone does not establish a real wallet vulnerability.
5. Clarify confirmation depth terminology: the implementation counts the containing block (tip minus height plus one), whereas policy.ts comments say blocks on top. Align the prose with the intended convention; changing the arithmetic would be a separate semantic decision.

These are proposed clarifications, with no change to security-sensitive runtime code. Further source and caller review is required to assess practical effects.

## Reproduce

From the fork checkout:
```sh
node core/formal/allocate-replay.mjs
lean core/formal/Standing.lean
lean core/formal/Allocation.lean
cd core
npm ci --ignore-scripts
npm test
npm run typecheck
npm run model
```

Use the lockfile and Lean 4.19.0. Preserve actual test logs and axiom inventories. Next, refine the arithmetic proof against the implementation's admitted transaction values, prove the standing equivalence under its actual observation and guard contract, and separately review multi-sender custody semantics and callers. Keep real cryptography and chain validity as explicit proof obligations. Use synthetic fixtures only.
