# Verification of the Q-Proof core

Three kinds of check, all rerunnable by anyone. They give strong evidence, short of a full
proof and of an independent audit.

## 1. Unit tests: `npm test`

Tests with real cryptography (secp256k1, ML-DSA-65, OpenTimestamps proofs, Merkle branches). Each
names the invariant or theorem it exercises (CORE.md). Among them:

- the critical re-rooting attack replayed: an attacker re-roots a receipted output
  after Q-Day and gets "signed", never "standing";
- receipts made by earlier versions of the apps verify unchanged;
- Bitcoin's genesis checkpoint accepts real block 1 and refuses a forged nonce and a lowered difficulty.

## 2. Exhaustive model check: `npm run model` (sim/model.py)

A model of root standing and custody, checked over **every** scenario within these bounds:

- one output, an honest owner, an attacker and block heights 0 to 6;
- the owner commits at any height or never, timestamped or not, and may bind a second key of its own;
- the attacker learns the key after any block or never, and commits at any later height;
- the attacker's timestamp may be real, missing or a forged height hint;
- the source is complete or withholds the owner's receipt;
- the verifier's cutoff is unset or at any height;
- the spend is confirmed or not.
- the attacker may flood the output with more receipts than a verifier checks;
- the verifier's headers may not reach back to the owner's timestamp;
- the output itself may be confirmed at block 0 or block 3.

That is 1,262,080 scenarios. Each is checked against the core's rule and, to show what each of its guards is for,
against a weaker rule (without the flood, unchecked-evidence and funding-height guards) and a naive one (any
signature-valid receipt is a root).

| Property | Statement | Core | Weaker rule | Naive rule |
|---|---|---|---|---|
| P1 | THM 1, no takeover | 0 violations | 5,040 | 179,200 |
| P2 | INV 11, one owner per output | 0 | 19,460 | 1,230,848 |
| P3 | THM 2, the owner keeps standing | 0 | 0 | 0 |
| P4 | THM 3, nothing passes through unconfirmed spends | 0 | 0 | 630,784 |
| P5 | INV 12, order independence | 0 | 0 | 0 |
| P6 | THM 1, sharp form: an attacker stands only if the owner was not timestamped before Q-Day, or the source is incomplete and the cutoff is later than Q-Day | 0 | 5,040 | 193,536 |
| P7 | S4: with a cutoff set, nothing stands for an output first confirmed after it | 0 | 7,682 | 236,544 |

P6 is why assumption A4 is in CORE.md. A verifier with no cutoff and an incomplete source cannot be
protected, and the core reports "conflicts-unknown" in that case rather than "standing". The model prints the
first counterexample for every violated property; the output is `docs/verification/core-model.txt`.

## 3. Randomized attack runs on the real code: `npm run sim -- <trials> <seed>` (sim/attack.ts)

Each trial is a fresh chain with real signatures and timestamps, and a random schedule:

- the honest owner commits or not;
- Q-Day falls at a random block;
- the attacker makes receipts that are timestamped, untimestamped, carry a forged height hint, or carry
  a junk proof;
- the attacker's and the owner's spends compete for the output, and each is mined or left unconfirmed;
- an amount is tampered with;
- a proof is shown on the wrong page;
- the source is complete or withholding;
- the verifier's cutoff falls before, at or after Q-Day.

Invariants I1 to I6 (THM 1, INV 14, INV 10, INV 15, INV 13, THM 2) are checked after every trial.

| Run | Trials | Failures |
|---|---|---|
| `npm run sim -- 2000 1` | 2,000 | 0 |

Any failure prints its trial and seed; the same seed replays it exactly. The output is
`docs/verification/core-sim.txt`.

## What these checks do not cover

- The model is bounded: one output, seven heights, one attacker. Larger worlds are argued in CORE.md's
  proofs, not checked.
- The cryptographic assumptions (A1, A2) are assumed, not tested.
- One author wrote the code, the model and the harness; agreement among them is weaker evidence than an
  independent review.

## What the simulation does not model

The simulation and the model check the core's rules on one verifier's view. They do not model:

- two verifiers that each see a different link for the same transaction (INV 22 is local; INV 23, the payee's
  own script, is what makes that harmless, and it is covered by unit tests, not by the model);
- reorgs and stale header sources (switchToHeavier is covered by unit tests);
- the app's storage, backups, approvals and timestamp fetching.

Rerun them on the code you are checking and compare with `docs/verification/`.
