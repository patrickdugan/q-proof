---------------------------- MODULE RefreshCancel ----------------------------
(* A refresh checks each coin in turn. Whatever started it (a pull-to-refresh, a screen, the app in front) can go
   away at any moment. A check cut short withdraws Protected. With OwnTask the refresh runs in a task of its own,
   as the apps do, and the caller going away only stops it waiting. Without it, the refresh runs in its caller's
   task, and the caller going away cuts the check short. Every check here would succeed: the chain is fine, so
   Protected should never be withdrawn. *)
EXTENDS Naturals, FiniteSets
CONSTANTS Coins, OwnTask
VARIABLES verdict, pc, callerGone, refreshes

vars == <<verdict, pc, callerGone, refreshes>>
Order == CHOOSE f \in [1..Cardinality(Coins) -> Coins] : \A i, j \in DOMAIN f : i # j => f[i] # f[j]
N == Cardinality(Coins)

Init == /\ verdict = [c \in Coins |-> "confirmed"]
        /\ pc = 0                 \* 0: idle; k in 1..N: checking coin Order[k]
        /\ callerGone = FALSE
        /\ refreshes = 0

Start == /\ pc = 0 /\ refreshes < 2
         /\ pc' = 1 /\ callerGone' = FALSE /\ refreshes' = refreshes + 1
         /\ UNCHANGED verdict

CheckDone == /\ pc \in 1..N
             /\ verdict' = [verdict EXCEPT ![Order[pc]] = "confirmed"]
             /\ pc' = IF pc = N THEN 0 ELSE pc + 1
             /\ UNCHANGED <<callerGone, refreshes>>

CallerGoes == /\ pc \in 1..N /\ ~callerGone
              /\ callerGone' = TRUE
              /\ IF OwnTask
                    THEN UNCHANGED <<verdict, pc>>           \* the refresh carries on
                    ELSE /\ verdict' = [verdict EXCEPT ![Order[pc]] = "unchecked"]  \* the check is cut short
                         /\ pc' = 0
              /\ UNCHANGED refreshes

Next == Start \/ CheckDone \/ CallerGoes \/ (pc = 0 /\ refreshes = 2 /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(CheckDone)

NeverWithdrawn == \A c \in Coins : verdict[c] = "confirmed"
EveryRefreshFinishes == [](pc # 0 => <>(pc = 0))
=============================================================================
