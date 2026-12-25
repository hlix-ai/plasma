---- MODULE RateLimit ----
EXTENDS Naturals

CONSTANTS MaxRequests, WindowLen, MaxTime, Clients

VARIABLES
  t,
  winStart,
  winCount,
  lastClient,
  lastAllowed,
  lastRem

vars == <<t, winStart, winCount, lastClient, lastAllowed, lastRem>>

TypeOK ==
  /\ t \in 0..MaxTime
  /\ winStart \in [Clients -> 0..MaxTime]
  /\ winCount \in [Clients -> 0..MaxRequests]
  /\ lastAllowed \in BOOLEAN
  /\ lastRem \in 0..MaxRequests

Init ==
  /\ t = 0
  /\ winStart = [c \in Clients |-> 0]
  /\ winCount = [c \in Clients |-> 0]
  /\ lastClient = "none"
  /\ lastAllowed = TRUE
  /\ lastRem = MaxRequests

Request(c) ==
  LET active == winCount[c] > 0 /\ t >= winStart[c] /\ (t - winStart[c]) < WindowLen
      effStart == IF active THEN winStart[c] ELSE t
      effCount == IF active THEN winCount[c] ELSE 0
  IN IF effCount >= MaxRequests
     THEN /\ winStart' = [winStart EXCEPT ![c] = effStart]
          /\ winCount' = [winCount EXCEPT ![c] = effCount]
          /\ lastClient' = c
          /\ lastAllowed' = FALSE
          /\ lastRem' = 0
          /\ UNCHANGED t
     ELSE /\ winStart' = [winStart EXCEPT ![c] = effStart]
          /\ winCount' = [winCount EXCEPT ![c] = effCount + 1]
          /\ lastClient' = c
          /\ lastAllowed' = TRUE
          /\ lastRem' = MaxRequests - (effCount + 1)
          /\ UNCHANGED t

Tick ==
  /\ t < MaxTime
  /\ t' = t + 1
  /\ lastClient' = "none"
  /\ UNCHANGED <<winStart, winCount, lastAllowed, lastRem>>

Next == (\E c \in Clients : Request(c)) \/ Tick

Spec == Init /\ [][Next]_vars

\* Safety invariants (mapped 1-to-1 to packages/core/tests/verify_models_tests.blood).
BoundedCount == \A c \in Clients : winCount[c] <= MaxRequests
ExactRemaining ==
  (lastClient \in Clients /\ lastAllowed) =>
    lastRem = MaxRequests - winCount[lastClient]
WindowResetsAfterExpiry ==
  \A c \in Clients :
    (lastClient = c /\ ~lastAllowed /\ winCount[c] > 0) =>
      (t >= winStart[c] /\ (t - winStart[c]) < WindowLen)
ClientIsolation ==
  \A c1, c2 \in Clients :
    (c1 # c2 /\ lastClient = c1 /\ ~lastAllowed) => winCount[c1] = MaxRequests

\* Liveness property for unbounded cyclic clock variants:
\* When a client is blocked, advancing time + retrying eventually admits it.
EventuallyAdmitted(c) ==
  (lastClient = c /\ ~lastAllowed) ~> (lastClient = c /\ lastAllowed)

====
