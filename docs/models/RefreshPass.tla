---------------------------- MODULE RefreshPass ----------------------------
(***************************************************************************)
(* Q-Proof companion apps (iPhone and Android): refresh, Verify, receipt   *)
(* replacement, timestamp upgrades, chain reorganisations and cancellation, *)
(* all interleaved in every possible order.                                *)
(*                                                                         *)
(* DESIGN = "new" is the apps' design: the pass result travels with the   *)
(* refresh itself, every write is kept only if the receipt and stamp it    *)
(* started from are unchanged, and a cancelled check withdraws a           *)
(* "confirmed" verdict. DESIGN = "old" is the same without those guards:   *)
(* one process-wide pass flag and result, and no guard on writes.          *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS DESIGN, MaxVer, MaxChain

VARIABLES
  digest,      \* version of the coin's current receipt
  stamp,       \* [d |-> receipt version it belongs to, n |-> upgrade count], or None
  check,       \* "none", "confirmed" or "unchecked"
  checkFor,    \* receipt version the check was computed for
  chain,       \* version of the best chain (a reorg makes it newer)
  passFlag,    \* old design only: process-wide "a refresh pass is on"
  passCache,   \* old design: process-wide cached header version; new: unused
  rPc, rHeaders, rSnap,   \* the refresh: step, its headers, what it read
  vPc, vStart, vHeaders   \* a Verify: step, chain at start, headers it used

vars == <<digest, stamp, check, checkFor, chain, passFlag, passCache,
          rPc, rHeaders, rSnap, vPc, vStart, vHeaders>>

None == [d |-> 100, n |-> 100]  \* no stamp
NoCheck == "none"
NoHeaders == 99

Init ==
  /\ digest = 0 /\ stamp = [d |-> 0, n |-> 0] /\ check = NoCheck /\ checkFor = 0
  /\ chain = 0 /\ passFlag = FALSE /\ passCache = NoHeaders
  /\ rPc = "idle" /\ rHeaders = NoHeaders /\ rSnap = [d |-> 0, s |-> None]
  /\ vPc = "idle" /\ vStart = 0 /\ vHeaders = NoHeaders

(* A header sync made on behalf of the refresh. *)
SyncForRefresh ==
  IF DESIGN = "old"
  THEN IF passFlag /\ passCache # NoHeaders THEN passCache ELSE chain
  ELSE IF rHeaders # NoHeaders THEN rHeaders ELSE chain

(* ---------------- the refresh pass ---------------- *)
RBegin == /\ rPc = "idle"
          /\ rPc' = "sync"
          /\ passFlag' = IF DESIGN = "old" THEN TRUE ELSE passFlag
          /\ passCache' = IF DESIGN = "old" THEN NoHeaders ELSE passCache
          /\ rHeaders' = NoHeaders
          /\ UNCHANGED <<digest, stamp, check, checkFor, chain, rSnap, vPc, vStart, vHeaders>>

RSync == /\ rPc = "sync"
         /\ rHeaders' = SyncForRefresh
         /\ passCache' = IF DESIGN = "old" THEN SyncForRefresh ELSE passCache
         /\ rPc' = "read"
         /\ UNCHANGED <<digest, stamp, check, checkFor, chain, passFlag, rSnap, vPc, vStart, vHeaders>>

RRead == /\ rPc = "read"
         /\ rSnap' = [d |-> digest, s |-> stamp]
         /\ rPc' = "write"
         /\ UNCHANGED <<digest, stamp, check, checkFor, chain, passFlag, passCache, rHeaders, vPc, vStart, vHeaders>>

(* Upgrade result and check verdict, both computed from what was read. *)
RWrite == /\ rPc = "write"
          /\ LET fresh == (digest = rSnap.d /\ stamp = rSnap.s)
                 next  == IF rSnap.s = None THEN [d |-> rSnap.d, n |-> 0]
                          ELSE [d |-> rSnap.d, n |-> IF rSnap.s.n < 2 THEN rSnap.s.n + 1 ELSE 2]  \* bounded for checking
             IN /\ stamp' = IF DESIGN = "old" \/ fresh THEN next ELSE stamp
                /\ check' = IF DESIGN = "old" \/ fresh
                            THEN IF rHeaders = chain THEN "confirmed" ELSE "unchecked"
                            ELSE check
                /\ checkFor' = IF DESIGN = "old" \/ fresh THEN rSnap.d ELSE checkFor
          /\ rPc' = "end"
          /\ UNCHANGED <<digest, chain, passFlag, passCache, rHeaders, rSnap, vPc, vStart, vHeaders>>

REnd == /\ rPc = "end"
        /\ rPc' = "idle"
        /\ passFlag' = IF DESIGN = "old" THEN FALSE ELSE passFlag
        /\ passCache' = IF DESIGN = "old" THEN NoHeaders ELSE passCache
        /\ rHeaders' = NoHeaders
        /\ UNCHANGED <<digest, stamp, check, checkFor, chain, rSnap, vPc, vStart, vHeaders>>

(* Leaving the app cancels the refresh at any step. In the old design the  *)
(* pass flag's clean-up needed a lock and could be skipped on cancellation. *)
RCancel == /\ rPc \in {"sync", "read", "write", "end"}
           /\ rPc' = "idle"
           /\ rHeaders' = NoHeaders
           \* As in the apps, a confirmed verdict is withdrawn when cancellation lands during the check itself.
           /\ check' = IF DESIGN = "new" /\ rPc = "write" /\ check = "confirmed" THEN "unchecked" ELSE check
           /\ UNCHANGED <<digest, stamp, checkFor, chain, passFlag, passCache, rSnap, vPc, vStart, vHeaders>>

(* ---------------- Verify, outside any refresh ---------------- *)
VBegin == /\ vPc = "idle"
          /\ vPc' = "sync" /\ vStart' = chain
          /\ UNCHANGED <<digest, stamp, check, checkFor, chain, passFlag, passCache, rPc, rHeaders, rSnap, vHeaders>>

VSync == /\ vPc = "sync"
         /\ vHeaders' = IF DESIGN = "old" /\ passFlag /\ passCache # NoHeaders THEN passCache ELSE chain
         /\ vPc' = "done"
         /\ UNCHANGED <<digest, stamp, check, checkFor, chain, passFlag, passCache, rPc, rHeaders, rSnap, vStart>>

VReset == /\ vPc = "done" /\ vPc' = "idle" /\ vHeaders' = NoHeaders
          /\ UNCHANGED <<digest, stamp, check, checkFor, chain, passFlag, passCache, rPc, rHeaders, rSnap, vStart>>

(* ---------------- the user and the world ---------------- *)
(* A new receipt for the coin: no timestamp and no verdict of its own yet. *)
Replace == /\ digest < MaxVer
           /\ digest' = digest + 1
           /\ stamp' = None /\ check' = NoCheck /\ checkFor' = digest + 1
           /\ UNCHANGED <<chain, passFlag, passCache, rPc, rHeaders, rSnap, vPc, vStart, vHeaders>>

Reorg == /\ chain < MaxChain /\ chain' = chain + 1
         /\ UNCHANGED <<digest, stamp, check, checkFor, passFlag, passCache, rPc, rHeaders, rSnap, vPc, vStart, vHeaders>>

Next == RBegin \/ RSync \/ RRead \/ RWrite \/ REnd \/ RCancel
        \/ VBegin \/ VSync \/ VReset \/ Replace \/ Reorg

Spec == Init /\ [][Next]_vars

(* ---------------- what must always hold ---------------- *)
(* A coin's stamp always belongs to its current receipt.                  *)
StampMatchesReceipt == stamp = None \/ stamp.d = digest
(* A verdict on display is always for the current receipt.               *)
VerdictMatchesReceipt == check = NoCheck \/ checkFor = digest
(* Verify checks against headers synced after it began, never older ones. *)
VerifyIsFresh == vPc = "done" => vHeaders >= vStart
(* A finished or cancelled refresh leaves nothing behind for others.     *)
NoLeftoverPass == rPc = "idle" => (rHeaders = NoHeaders /\ (~passFlag \/ passCache = NoHeaders))
=============================================================================
