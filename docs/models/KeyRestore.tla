------------------------------ MODULE KeyRestore ------------------------------
(* Restore from key words after a failed start, on the phone's stored Q-Proof key.
   The owner's key is "A". The phone stores "A", or a value that is definitively unusable ("bad"). The user types
   words for "A" or for another valid key "B". Reading the stored key may fail for a reason that passes
   ("unsure": a locked phone, a Keystore hiccup, an engine timeout), and the app may be killed at any step.
   DESIGN = "new" is the apps' design: only a definitive verdict counts as unusable, a key that reads back is kept,
   words must name the key on the phone's receipts, and the switch is one atomic write that keeps the old value.
   DESIGN = "old" is a naive restore: any read or engine failure counts as unusable, and replacing is
   delete-then-write. *)
EXTENDS TLC
CONSTANTS DESIGN
VARIABLES stored, prev, words, receipts, read, pc

vars == <<stored, prev, words, receipts, read, pc>>

Init == /\ stored \in {"A", "bad"}
        /\ prev = "none"
        /\ words \in {"A", "B"}
        /\ receipts \in BOOLEAN          \* the phone holds receipts, which name "A"
        /\ read = "none"
        /\ pc = "read"

Read == /\ pc = "read"
        /\ read' \in (IF stored = "A" THEN {"works", "unsure"} ELSE {"unusable", "unsure"})
        /\ pc' = "decide"
        /\ UNCHANGED <<stored, prev, words, receipts>>

Decide == /\ pc = "decide"
          /\ pc' = CASE DESIGN = "old" ->
                          IF words = stored THEN "done"
                          ELSE IF read = "works" THEN "done"            \* refused
                          ELSE "delete"                                 \* any failure: replace
                     [] OTHER ->
                          IF read = "works" THEN "done"                 \* keep and load the stored key
                          ELSE IF read = "unsure" THEN "done"           \* try again; never replace
                          ELSE IF receipts /\ words # "A" THEN "done"   \* words for another key: refused
                          ELSE "switch"
          /\ UNCHANGED <<stored, prev, words, receipts, read>>

(* Old design: the old value is removed, then the new one is written. *)
Delete == /\ pc = "delete" /\ stored' = "none" /\ pc' = "write"
          /\ UNCHANGED <<prev, words, receipts, read>>
Write  == /\ pc = "write" /\ stored' = words /\ pc' = "done"
          /\ UNCHANGED <<prev, words, receipts, read>>

(* New design: the new key is sealed first, then one commit switches to it and keeps the old value. *)
Switch == /\ pc = "switch" /\ stored' = words /\ prev' = stored /\ pc' = "done"
          /\ UNCHANGED <<words, receipts, read>>

(* The app is killed: whatever is stored stays as it is. *)
Crash == /\ pc \notin {"done", "crashed"} /\ pc' = "crashed"
         /\ UNCHANGED <<stored, prev, words, receipts, read>>

Next == Read \/ Decide \/ Delete \/ Write \/ Switch \/ Crash
        \/ (pc \in {"done", "crashed"} /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

(* A stored key that works is never replaced. *)
KeyNeverReplacedWhenGood == [][stored = "A" => stored' = "A"]_vars
(* The phone always holds a key. *)
NeverWithoutKey == stored # "none"
(* Words for another key never take over a phone whose receipts name the owner's key. *)
OwnKeyOnly == receipts => stored # "B"
=============================================================================
