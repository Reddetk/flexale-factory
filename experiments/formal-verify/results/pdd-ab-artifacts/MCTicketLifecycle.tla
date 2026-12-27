---------------------------- MODULE MCTicketLifecycle ----------------------------
(***************************************************************************)
(* Model-checking wrapper for the ticket transition model and its spec.     *)
(***************************************************************************)
EXTENDS TicketLifecycleSpec

\* synth: all safety checks that TLC checks on the full transition model.
SafetyInv ==
    /\ TypeOK
    /\ ResultMatchesRules
    /\ StateGuard
    /\ AllowedTransitions
    /\ GateRequired
    /\ AdrRequired
    /\ RefusalKeepsState
    /\ SuccessResult
    /\ DoneHasNoExit
    /\ UnknownStatesRejected
    /\ SelfTransitionRejected
    /\ ArchitectureDoesNotBlockNonGated
    /\ NonGatedDestinationsIgnoreFlags

=============================================================================
