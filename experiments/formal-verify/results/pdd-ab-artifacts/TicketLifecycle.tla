---------------------------- MODULE TicketLifecycle ----------------------------
(***************************************************************************)
(* Standalone model of one call to attemptTransition. The caller supplies  *)
(* every input, and ticketState records the returned state.                 *)
(*                                                                         *)
(* Idealizations:                                                          *)
(* - The reason string is represented by "" for a successful call and by   *)
(*   "refused" for a refused call. Only presence and absence are modeled.  *)
(* - Missing actor is represented by the default "worker"; "other" covers  *)
(*   any other non-companion actor.                                        *)
(* - Every input is one atomic call; the function has no internal awaits.  *)
(*                                                                         *)
(* Every definition is synthetic from TASK.md; crosscheck/replay.mjs ties  *)
(* recorded calls to this model.                                           *)
(***************************************************************************)

\* synth: the six ticket states from TASK.md.
TicketStates == {"To Do", "In Dev", "In Review", "In QA", "Blocked", "Done"}

\* synth: unknown inputs must be rejected, so the input domain adds one unknown value.
InputStates == TicketStates \union {"Unknown"}

\* synth: companion, the default worker, and any other non-companion actor.
Actors == {"companion", "worker", "other"}

\* synth: destinations that require the QA gate.
GatedStates == {"In Review", "In QA", "Done"}

\* synth: one concrete nonempty refusal reason is enough to model presence.
Reasons == {"", "refused"}

\* synth: the allowed Sprint-board transitions from TASK.md.
AllowedPairs ==
    {<<"To Do", "In Dev">>, <<"To Do", "Blocked">>,
     <<"In Dev", "In Review">>, <<"In Dev", "Blocked">>,
     <<"In Review", "In QA">>, <<"In Review", "In Dev">>,
     <<"In Review", "Blocked">>,
     <<"In QA", "Done">>, <<"In QA", "In Dev">>, <<"In QA", "Blocked">>,
     <<"Blocked", "In Dev">>, <<"Blocked", "In Review">>,
     <<"Blocked", "In QA">>}

\* synth: membership in the transition table.
AllowedPair(from, to) == <<from, to>> \in AllowedPairs

\* synth: the complete acceptance guard for one call.
CanTransition(from, to, actor, gatePassed, adrAccepted, archTriggered) ==
    /\ actor = "companion"
    /\ AllowedPair(from, to)
    /\ (to \in GatedStates => gatePassed)
    /\ ((to \in GatedStates /\ archTriggered) => adrAccepted)

\* synth: recorded input and output of the most recent call.
VARIABLES ticketState, last

\* synth: the complete model state tuple.
vars == <<ticketState, last>>

\* synth: before any call, the ticket starts in To Do and no result exists.
Init ==
    /\ ticketState = "To Do"
    /\ last = [called |-> FALSE,
               from |-> "To Do",
               to |-> "To Do",
               actor |-> "worker",
               gatePassed |-> FALSE,
               adrAccepted |-> FALSE,
               archTriggered |-> FALSE,
               ok |-> FALSE,
               resultState |-> "To Do",
               reason |-> ""]

\* synth: one call checks the rules and records its result.
AttemptTransition(from, to, actor, gatePassed, adrAccepted, archTriggered) ==
    LET accepted == CanTransition(from, to, actor, gatePassed,
                                   adrAccepted, archTriggered)
        nextState == IF accepted THEN to ELSE from
    IN /\ from \in InputStates
       /\ to \in InputStates
       /\ actor \in Actors
       /\ gatePassed \in BOOLEAN
       /\ adrAccepted \in BOOLEAN
       /\ archTriggered \in BOOLEAN
       /\ ticketState' = nextState
       /\ last' = [called |-> TRUE,
                   from |-> from,
                   to |-> to,
                   actor |-> actor,
                   gatePassed |-> gatePassed,
                   adrAccepted |-> adrAccepted,
                   archTriggered |-> archTriggered,
                   ok |-> accepted,
                   resultState |-> nextState,
                   reason |-> IF accepted THEN "" ELSE "refused"]

\* synth: the caller can supply any combination of modeled inputs.
Next ==
    \E from \in InputStates :
    \E to \in InputStates :
    \E actor \in Actors :
    \E gatePassed \in BOOLEAN :
    \E adrAccepted \in BOOLEAN :
    \E archTriggered \in BOOLEAN :
        AttemptTransition(from, to, actor, gatePassed,
                          adrAccepted, archTriggered)

\* synth: safety-only behavior; fairness is not needed for safety invariants.
Spec == Init /\ [][Next]_vars

=============================================================================
