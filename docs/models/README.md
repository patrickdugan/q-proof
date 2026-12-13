# Formal models

Machine-checked models of Q-Proof. Each proves its properties for the model as written; how closely a model matches the code is a separate question, and each file states what it leaves out.

## QProofStanding.spthy (Tamarin)

The standing rule as a protocol. An owner's Bitcoin key signs a commitment naming a shadow key; anyone can timestamp anything; after the receiver's Q-Day an attacker recovers every Bitcoin private key; any shadow key may be stolen. A receiver accepts a spend only with a commitment timestamped before its Q-Day and a signature from the committed shadow key, or from a key that shadow key handed the coin to.

Run: `tamarin-prover --prove QProofStanding.spthy` (Tamarin 1.10.0, Maude 3.5.1).

| Lemma | Result |
| --- | --- |
| After Q-Day, with the coin's Bitcoin key recovered, a spend signed by the owner's committed shadow key can still be accepted (no shadow key leaked) | verified (trace found) |
| A spend by a key the owner handed the coin to can be accepted | verified (trace found) |
| Every accepted spend was signed by the key it names, unless that key or the owner's committed shadow key was stolen | verified, all traces |
| With no shadow key of the coin stolen, every accepted spend names a key the owner committed to or handed the coin to, so a recovered Bitcoin key never yields standing for a new key | verified, all traces |

`QProofStanding_NoCutoff.spthy` is the same model with the receiver's Q-Day cutoff removed. Tamarin then falsifies both all-traces lemmas, finding the expected attack in 11 steps: a Bitcoin key recovered after Q-Day signs a new commitment, timestamps it, and spends. The cutoff is what the proof rests on.

Not modelled: Bitcoin's own transaction rules; the OpenTimestamps tree and block headers (a timestamp is an abstract event); fees and amounts; receivers with different Q-Days (each receiver applies the same rule with its own cutoff); more than one shadow key or commitment per coin; handovers more than one level deep.

## RefreshPass.tla (TLA+)

The apps' refresh, Verify, receipt replacement, timestamp upgrades, chain reorganisations and cancellation, interleaved in every order, within these bounds: one refresh and one Verify at a time, at most two receipt replacements and two reorganisations, upgrade count capped at two. `RefreshPass.cfg` checks the apps' design; `RefreshPass_unguarded.cfg` checks the same design without its guards (one process-wide header result, no guard on writes), to show what each guard is for.

Run: `java -cp tla2tools.jar tlc2.TLC -config RefreshPass.cfg -deadlock RefreshPass.tla` (TLA+ tools 1.8.0).

| Property | The apps' design | Without the guards |
| --- | --- | --- |
| A coin's stamp always belongs to its current receipt | holds | fails: a receipt replaced during a refresh gets the old stamp |
| A verdict on display is always for the current receipt | holds | fails, same sequence |
| Verify checks against headers synced after it began | holds (by construction: Verify always syncs for itself) | fails: Verify during a refresh reuses headers from before a reorg |
| A finished or cancelled refresh leaves no header result behind | holds (by construction: the result lives with the refresh) | fails: a cancelled refresh leaves its process-wide header result in place |

The apps' design holds all four over 6,938 distinct states.

## RefreshCancel.tla (TLA+)

A refresh checks each coin in turn, and whatever started it (a pull-to-refresh, a screen, the app in front) can go away at any moment. A check cut short withdraws Protected. The model lets the caller go away at every point while every check would succeed.

- `RefreshCancel.cfg` (the refresh runs in a task of its own, as in the apps): Protected is never withdrawn, and every refresh finishes. No error in 17 distinct states.
- `RefreshCancel_callertask.cfg` (the refresh runs in its caller's task): the invariant fails in three steps.

Bounds: 3 coins and 2 refreshes; the chain is assumed fine, so any withdrawal is spurious.

## KeyRestore.tla (TLA+)

Restoring from key words after a failed start. The phone stores the owner's key "A" or a definitively unusable value. The user types words for "A" or for another valid key "B". Reading the stored key may fail for a reason that passes (a locked phone, a Keystore hiccup, an engine timeout), and the app may be killed at any step.

- `KeyRestore.cfg` (the apps' design): no error in 67 distinct states. A key that reads back is never replaced (`KeyNeverReplacedWhenGood`), the phone always holds a key (`NeverWithoutKey`), and words for another key never take over a phone whose receipts name the owner's key (`OwnKeyOnly`).
- `KeyRestore_naive.cfg` (any read failure counts as unusable; replacing is delete-then-write): each of the three properties fails on its own.

Bounds and conditions: one restore; two keys; "receipts" means the phone holds receipts naming the owner's key. The model takes as given that the platform's single write (one SharedPreferences commit, one SecItemUpdate) is atomic, and that a definitive verdict ("unusable") is reached only for a value that can never be read again. With no receipts on the phone, words for another valid key can replace an unusable stored value; nothing on the phone can tell those words apart from the owner's.

## Running them

TLA+: `java -cp tla2tools.jar tlc2.TLC -config <file>.cfg -deadlock <model>.tla` with the TLA+ tools 1.8.0 (Java 11 or later). Tamarin: `tamarin-prover --prove <model>.spthy` with Tamarin 1.10.0 and Maude 3.5.1. Each run's output is in `docs/verification/`.
