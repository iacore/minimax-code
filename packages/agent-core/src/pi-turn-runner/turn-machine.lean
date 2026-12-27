-- Pure Lean model of the event-driven turn state machine
-- (`packages/agent-core/src/pi-turn-runner/event-machine.ts`).
-- Theorems below are checked by `bun run check:lean` (part of `bun run verify`).

inductive EvType
  | userMessage | steer | assistantEnd | ptcInvocation | ptcResult | cancel
  deriving Repr, BEq, DecidableEq

structure Event where
  type : EvType
  id : String := ""
  text : String := ""
  deriving Repr, BEq, DecidableEq

structure State where
  turnActive : Bool := false
  turnsStarted : Nat := 0
  runningPtc : List String := []
  pending : List String := []
  cancelled : Bool := false
  processed : Nat := 0
  deriving Repr, BEq, DecidableEq

inductive Effect where
  | assistantTurn (turnId : String) (trigger : EvType) (inputs : List String)
  | deliverSteer (id text : String)
  | startPtc (id program : String)
  | cancelPtc (ids : List String)
  deriving Repr, BEq, DecidableEq

structure Step where
  state : State
  effects : List Effect := []
  deriving Repr, BEq

def startTurn (s : State) (trigger : EvType) (inputs : List String) : Step :=
  let n := s.turnsStarted + 1
  { state := { s with turnsStarted := n, turnActive := true },
    effects := [.assistantTurn (s!"turn-{n}") trigger inputs] }

def handle (s : State) (e : Event) : Step :=
  if s.cancelled then { state := { s with processed := s.processed + 1 } }
  else
    let s1 := { s with processed := s.processed + 1 }
    match e.type with
    | .cancel =>
      { state := { s1 with cancelled := true, turnActive := false, pending := [], runningPtc := [] },
        effects := (if s1.runningPtc.isEmpty then [] else [.cancelPtc s1.runningPtc]) }
    | .userMessage | .steer =>
      if !s1.turnActive then startTurn s1 e.type [e.text]
      else { state := s1, effects := [.deliverSteer e.id e.text] }
    | .ptcInvocation =>
      { state := { s1 with turnActive := false, runningPtc := s1.runningPtc ++ [e.id] },
        effects := [.startPtc e.id e.text] }
    | .ptcResult =>
      let running := s1.runningPtc.filter (· != e.id)
      let s2 := { s1 with runningPtc := running }
      if !s2.turnActive then startTurn s2 .ptcResult [e.text]
      else { state := { s2 with pending := s2.pending ++ [e.text] } }
    | .assistantEnd =>
      if !s1.turnActive then { state := s1 }
      else if s1.pending.isEmpty then { state := { s1 with turnActive := false } }
      else startTurn { s1 with pending := [] } .ptcResult s1.pending

-- Theorems
theorem steer_starts_turn_when_idle :
    (handle {} { type := .steer, id := "s1", text := "hi" }).state.turnActive = true :=
  by decide

theorem steer_delivered_while_active :
    (handle { turnActive := true, turnsStarted := 1 } { type := .steer, id := "s1", text := "x" }).effects
      = [.deliverSteer "s1" "x"]
    ∧ (handle { turnActive := true, turnsStarted := 1 } { type := .steer, id := "s1", text := "x" }).state.turnsStarted = 1 :=
  by decide

theorem ptc_invocation_cuts_turn_short :
    (handle { turnActive := true, turnsStarted := 1 } { type := .ptcInvocation, id := "p1", text := "prog" }).state.turnActive = false
    ∧ (handle { turnActive := true, turnsStarted := 1 } { type := .ptcInvocation, id := "p1", text := "prog" }).state.runningPtc = ["p1"] :=
  by decide

theorem ptc_result_with_idle_turn_starts_turn :
    (handle { runningPtc := ["p1"] } { type := .ptcResult, id := "p1", text := "1" }).state.turnActive = true
    ∧ (handle { runningPtc := ["p1"] } { type := .ptcResult, id := "p1", text := "1" }).state.runningPtc = [] :=
  by decide

theorem ptc_result_while_active_is_pending :
    (handle { turnActive := true, turnsStarted := 1, runningPtc := ["p1"] } { type := .ptcResult, id := "p1", text := "r" }).state.pending = ["r"] :=
  by decide

theorem assistant_end_drains_pending_fifo :
    (handle { turnActive := true, turnsStarted := 1, pending := ["second", "first"] } { type := .assistantEnd, id := "t" }).effects
      = [.assistantTurn "turn-2" .ptcResult ["second", "first"]] :=
  by decide

theorem cancel_ignores_later_events :
    (handle { cancelled := true } { type := .steer, id := "s1", text := "ignored" }).effects = []
    ∧ (handle { cancelled := true } { type := .userMessage, id := "m1", text := "ignored" }).state.turnsStarted = 0 :=
  by decide

theorem two_ptc_invocations_run :
    let s1 := (handle { turnActive := true, turnsStarted := 1 } { type := .ptcInvocation, id := "p1", text := "a" }).state
    let s2 := (handle s1 { type := .ptcInvocation, id := "p2", text := "b" }).state
    s2.runningPtc = ["p1", "p2"] :=
  by decide

theorem cancel_emits_cancel_ptc_with_running :
    (handle { turnActive := true, runningPtc := ["p1", "p2"] } { type := .cancel }).effects = [.cancelPtc ["p1", "p2"]] :=
  by decide
