---- MODULE TicketLifecycle ----
EXTENDS Naturals, Sequences

VARIABLE state, actor, gates, adr, arch, prev

States == {"To Do", "In Dev", "In Review", "In QA", "Blocked", "Done"}
Actors == {"worker", "companion"}
Gates == {"build", "merge", "accept"}

vars == <<state, actor, gates, adr, arch>>

Init ==
  /\ state = "To Do"
  /\ actor = "worker"
  /\ gates = [g \in Gates |-> FALSE]
  /\ adr = FALSE
  /\ arch \in BOOLEAN
  /\ prev = "To Do"

SetActor(a) ==
  /\ a \in Actors
  /\ actor' = a
  /\ state' = state
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

SetGate(g) ==
  /\ g \in Gates
  /\ actor' = "companion"
  /\ gates' = [gates EXCEPT ![g] = TRUE]
  /\ state' = state
  /\ adr' = adr
  /\ arch' = arch

SetAdr ==
  /\ actor' = "companion"
  /\ adr' = TRUE
  /\ state' = state
  /\ gates' = gates
  /\ arch' = arch

Start ==
  /\ state = "To Do"
  /\ actor' = "companion"
  /\ state' = "In Dev"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

BuildPass ==
  /\ state = "In Dev"
  /\ actor = "companion"
  /\ gates["build"]
  /\ (~arch \/ adr)
  /\ actor' = "companion"
  /\ state' = "In Review"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

MergePass ==
  /\ state = "In Review"
  /\ actor = "companion"
  /\ gates["merge"]
  /\ actor' = "companion"
  /\ state' = "In QA"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

AcceptPass ==
  /\ state = "In QA"
  /\ actor = "companion"
  /\ gates["accept"]
  /\ actor' = "companion"
  /\ state' = "Done"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

Rework ==
  /\ state \in {"In Review", "In QA"}
  /\ actor' = "companion"
  /\ state' = "In Dev"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

Block ==
  /\ state \in {"To Do", "In Dev", "In Review", "In QA"}
  /\ actor' = "companion"
  /\ state' = "Blocked"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

UnblockToDev ==
  /\ state = "Blocked"
  /\ actor' = "companion"
  /\ state' = "In Dev"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

UnblockToReview ==
  /\ state = "Blocked"
  /\ gates["build"]
  /\ (~arch \/ adr)
  /\ actor' = "companion"
  /\ state' = "In Review"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

UnblockToQA ==
  /\ state = "Blocked"
  /\ gates["build"]
  /\ gates["merge"]
  /\ (~arch \/ adr)
  /\ actor' = "companion"
  /\ state' = "In QA"
  /\ gates' = gates
  /\ adr' = adr
  /\ arch' = arch

Next ==
  /\ prev' = state
  /\ \/ Start
     \/ BuildPass
     \/ MergePass
     \/ AcceptPass
     \/ Rework
     \/ Block
     \/ UnblockToDev
     \/ UnblockToReview
     \/ UnblockToQA
     \/ (\E g \in Gates : SetGate(g))
     \/ SetAdr
     \/ SetActor("worker")

TypeOK ==
  /\ state \in States
  /\ actor \in Actors
  /\ adr \in BOOLEAN
  /\ arch \in BOOLEAN
  /\ gates \in [Gates -> BOOLEAN]

InvGates ==
  /\ (state = "In Review" => gates["build"])
  /\ (state = "In QA" => gates["build"] /\ gates["merge"])
  /\ (state = "Done" => gates["build"] /\ gates["merge"] /\ gates["accept"])

InvArch ==
  (state \in {"In Review", "In QA", "Done"} /\ arch) => adr

InvWorkerGuard ==
  actor = "worker" => state = prev

Spec == Init /\ [][Next]_vars
====
