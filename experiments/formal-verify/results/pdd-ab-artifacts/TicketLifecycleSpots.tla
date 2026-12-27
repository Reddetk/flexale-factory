-------------------------- MODULE TicketLifecycleSpots --------------------------
(***************************************************************************)
(* Concrete behaviors pinned as state invariants over every reachable      *)
(* call in TicketLifecycle. Each conjunct names the input and its result.  *)
(***************************************************************************)
EXTENDS TicketLifecycle

\* synth: companion with a passed gate moves In Dev to In Review when architecture is not triggered.
SpotAcceptHasGate ==
    (last.called /\ last.from = "In Dev" /\ last.to = "In Review"
        /\ last.actor = "companion" /\ last.gatePassed
        /\ ~last.archTriggered)
        => (last.ok /\ last.resultState = "In Review" /\ last.reason = "")

\* synth: a worker cannot move a card, even with every flag set.
SpotRejectWorker ==
    (last.called /\ last.from = "In Dev" /\ last.to = "In Review"
        /\ last.actor = "worker" /\ last.gatePassed
        /\ last.adrAccepted /\ last.archTriggered)
        => (~last.ok /\ last.resultState = "In Dev" /\ last.reason # "")

\* synth: a companion without the gate cannot move to In Review.
SpotRejectMissingGate ==
    (last.called /\ last.from = "In Dev" /\ last.to = "In Review"
        /\ last.actor = "companion" /\ ~last.gatePassed)
        => (~last.ok /\ last.resultState = "In Dev" /\ last.reason # "")

\* synth: a triggered architecture requires an accepted ADR for Done.
SpotRejectMissingAdr ==
    (last.called /\ last.from = "In QA" /\ last.to = "Done"
        /\ last.actor = "companion" /\ last.gatePassed
        /\ last.archTriggered /\ ~last.adrAccepted)
        => (~last.ok /\ last.resultState = "In QA" /\ last.reason # "")

\* synth: gated Done succeeds with gate and accepted ADR.
SpotAcceptDoneWithAdr ==
    (last.called /\ last.from = "In QA" /\ last.to = "Done"
        /\ last.actor = "companion" /\ last.gatePassed
        /\ last.archTriggered /\ last.adrAccepted)
        => (last.ok /\ last.resultState = "Done" /\ last.reason = "")

\* synth: rework to In Dev ignores gate and ADR flags.
SpotReworkIgnoresFlags ==
    (last.called /\ last.from = "In Review" /\ last.to = "In Dev"
        /\ last.actor = "companion" /\ ~last.gatePassed
        /\ last.archTriggered /\ ~last.adrAccepted)
        => (last.ok /\ last.resultState = "In Dev" /\ last.reason = "")

\* synth: Blocked ignores gate and ADR flags.
SpotBlockedIgnoresFlags ==
    (last.called /\ last.from = "In Dev" /\ last.to = "Blocked"
        /\ last.actor = "companion" /\ ~last.gatePassed
        /\ last.archTriggered /\ ~last.adrAccepted)
        => (last.ok /\ last.resultState = "Blocked" /\ last.reason = "")

\* synth: Done has no outgoing transition.
SpotDoneHasNoExit ==
    (last.called /\ last.from = "Done" /\ last.to = "In Dev"
        /\ last.actor = "companion" /\ last.gatePassed)
        => (~last.ok /\ last.resultState = "Done" /\ last.reason # "")

\* synth: a self-transition is refused.
SpotSelfTransitionRefused ==
    (last.called /\ last.from = "In Dev" /\ last.to = "In Dev"
        /\ last.actor = "companion" /\ last.gatePassed)
        => (~last.ok /\ last.resultState = "In Dev" /\ last.reason # "")

\* synth: an unknown source state is refused and returned unchanged.
SpotUnknownFromRefused ==
    (last.called /\ last.from = "Unknown" /\ last.to = "In Dev"
        /\ last.actor = "companion" /\ last.gatePassed)
        => (~last.ok /\ last.resultState = "Unknown" /\ last.reason # "")

\* synth: Blocked to In QA needs the gate and is accepted with a passed gate.
SpotBlockedToQaNeedsGate ==
    /\ (last.called /\ last.from = "Blocked" /\ last.to = "In QA"
        /\ last.actor = "companion" /\ last.gatePassed
        /\ last.archTriggered /\ last.adrAccepted)
        => (last.ok /\ last.resultState = "In QA")
    /\ (last.called /\ last.from = "Blocked" /\ last.to = "In QA"
        /\ last.actor = "companion" /\ ~last.gatePassed)
        => (~last.ok /\ last.resultState = "Blocked")

\* synth: all concrete behaviors above hold on every call.
SpotsInv ==
    /\ SpotAcceptHasGate
    /\ SpotRejectWorker
    /\ SpotRejectMissingGate
    /\ SpotRejectMissingAdr
    /\ SpotAcceptDoneWithAdr
    /\ SpotReworkIgnoresFlags
    /\ SpotBlockedIgnoresFlags
    /\ SpotDoneHasNoExit
    /\ SpotSelfTransitionRefused
    /\ SpotUnknownFromRefused
    /\ SpotBlockedToQaNeedsGate

=============================================================================
