---- MODULE SessionLifecycle ----
EXTENDS Naturals

VARIABLES exists, hasKey, dirty, leaked

vars == <<exists, hasKey, dirty, leaked>>

TypeOK ==
  /\ exists \in BOOLEAN
  /\ hasKey \in BOOLEAN
  /\ dirty \in BOOLEAN
  /\ leaked \in BOOLEAN

Init ==
  /\ exists = FALSE
  /\ hasKey = FALSE
  /\ dirty = FALSE
  /\ leaked = FALSE

Create ==
  /\ ~exists
  /\ exists' = TRUE
  /\ hasKey' = FALSE
  /\ dirty' = FALSE
  /\ leaked' = FALSE

SetKey ==
  /\ exists
  /\ hasKey' = TRUE
  /\ dirty' = TRUE
  /\ UNCHANGED <<exists, leaked>>

RemoveKey ==
  /\ exists
  /\ hasKey
  /\ hasKey' = FALSE
  /\ dirty' = TRUE
  /\ UNCHANGED <<exists, leaked>>

Delete ==
  /\ exists
  /\ exists' = FALSE
  /\ hasKey' = FALSE
  /\ dirty' = FALSE
  /\ leaked' = FALSE

Next == Create \/ SetKey \/ RemoveKey \/ Delete

Spec == Init /\ [][Next]_vars

\* Safety invariants (mapped 1-to-1 to SessModel in verify_models_tests.blood).
NoDeletedSessionLeak == ~leaked
SetAlwaysMarksDirty == (exists /\ hasKey) => dirty
NoOrphanKey == (~exists) => ~hasKey

====
