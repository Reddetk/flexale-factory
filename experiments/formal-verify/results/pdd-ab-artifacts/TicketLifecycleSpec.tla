-------------------------- MODULE TicketLifecycleSpec ---------------------------
(***************************************************************************)
(* Intended behavior of attemptTransition, written independently from      *)
(* TicketLifecycle: the table and guards below restate TASK.md directly.   *)
(***************************************************************************)
EXTENDS TicketLifecycle

\* synth: the Sprint-board transition table from intent, independent of the model.
SpecAllowed ==
    {<<"To Do", "In Dev">>, <<"To Do", "Blocked">>,
     <<"In Dev", "In Review">>, <<"In Dev", "Blocked">>,
     <<"In Review", "In QA">>, <<"In Review", "In Dev">>,
     <<"In Review", "Blocked">>,
     <<"In QA", "Done">>, <<"In QA", "In Dev">>, <<"In QA", "Blocked">>,
     <<"Blocked", "In Dev">>, <<"Blocked", "In Review">>,
     <<"Blocked", "In QA">>}

\* synth: only these destinations need the gate, and the ADR when architecture triggers.
SpecRequiresGate(to) == to \in {"In Review", "In QA", "Done"}

\* synth: a call succeeds exactly when the actor, table, gate and ADR rules allow it.
SpecAccepts(from, to, actor, gatePassed, adrAccepted, archTriggered) ==
    /\ actor = "companion"
    /\ <<from, to>> \in SpecAllowed
    /\ (SpecRequiresGate(to) => gatePassed)
    /\ ((SpecRequiresGate(to) /\ archTriggered) => adrAccepted)

\* synth: every model variable stays in its intended domain.
TypeOK ==
    /\ ticketState \in InputStates
    /\ last.called \in BOOLEAN
    /\ last.from \in InputStates
    /\ last.to \in InputStates
    /\ last.actor \in Actors
    /\ last.gatePassed \in BOOLEAN
    /\ last.adrAccepted \in BOOLEAN
    /\ last.archTriggered \in BOOLEAN
    /\ last.ok \in BOOLEAN
    /\ last.resultState \in InputStates
    /\ last.reason \in Reasons

\* synth: the result and its reason match the intended decision for every call.
ResultMatchesRules ==
    last.called =>
        /\ last.ok = SpecAccepts(last.from, last.to, last.actor,
                                 last.gatePassed, last.adrAccepted,
                                 last.archTriggered)
        /\ last.resultState = (IF last.ok THEN last.to ELSE last.from)
        /\ ticketState = last.resultState

\* synth: only companion can make a successful move.
StateGuard ==
    (last.called /\ last.ok) => last.actor = "companion"

\* synth: every successful move follows the transition table.
AllowedTransitions ==
    (last.called /\ last.ok) => <<last.from, last.to>> \in SpecAllowed

\* synth: every successful move to a gated destination passed the gate.
GateRequired ==
    (last.called /\ last.ok /\ SpecRequiresGate(last.to)) => last.gatePassed

\* synth: an architecture trigger also requires an accepted ADR for gated destinations.
AdrRequired ==
    (last.called /\ last.ok /\ SpecRequiresGate(last.to) /\ last.archTriggered)
        => last.adrAccepted

\* synth: a refused call keeps the from state and gives a nonempty reason.
RefusalKeepsState ==
    (last.called /\ ~last.ok) =>
        /\ last.resultState = last.from
        /\ last.reason # ""
        /\ ticketState = last.from

\* synth: a successful call returns to and has no refusal reason.
SuccessResult ==
    (last.called /\ last.ok) =>
        /\ last.resultState = last.to
        /\ last.reason = ""

\* synth: Done has no outgoing transition, so every call from Done is refused.
DoneHasNoExit ==
    (last.called /\ last.from = "Done") =>
        /\ ~last.ok
        /\ last.resultState = "Done"
        /\ last.reason # ""

\* synth: unknown from or to states are always refused with a nonempty reason.
UnknownStatesRejected ==
    (last.called /\ (last.from \notin TicketStates \/ last.to \notin TicketStates)) =>
        /\ ~last.ok
        /\ last.resultState = last.from
        /\ last.reason # ""

\* synth: a successful move never equals its own source state.
SelfTransitionRejected ==
    (last.called /\ last.ok) => last.from # last.to

\* synth: an architecture trigger does not block a non-gated destination.
ArchitectureDoesNotBlockNonGated ==
    (last.called /\ last.archTriggered /\ ~SpecRequiresGate(last.to)) =>
        (last.ok = (last.actor = "companion" /\ <<last.from, last.to>> \in SpecAllowed))

\* synth: rework to In Dev and moves to Blocked ignore gate and ADR flags.
NonGatedDestinationsIgnoreFlags ==
    (last.called /\ last.to \in {"In Dev", "Blocked"}) =>
        (last.ok = (last.actor = "companion" /\ <<last.from, last.to>> \in SpecAllowed))

=============================================================================
