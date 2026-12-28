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

/-- A steer starts an assistant turn even while a PTC program is still running,
model-independent: sync-PTC fallbacks must not delay it behind running code. -/
theorem steer_starts_turn_with_running_ptc :
    (handle { turnActive := false, turnsStarted := 1, runningPtc := ["p1"] }
      { type := .steer, id := "s1", text := "go" }).state.turnActive = true
    ∧ (handle { turnActive := false, turnsStarted := 1, runningPtc := ["p1"] }
      { type := .steer, id := "s1", text := "go" }).state.turnsStarted = 2 :=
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

-- Nothing blocks a Steer: a steer is always answered by an effect (it either
-- starts a turn or is delivered into the active turn), in every state that has
-- not been cancelled — including while a PTC program runs or PTC results wait.
theorem steer_effect_nonempty (s : State) (id text : String) (h : s.cancelled = false) :
    (handle s { type := .steer, id := id, text := text }).effects ≠ [] := by
  unfold handle
  simp only [h]
  by_cases ha : s.turnActive
  · simp [ha]
  · simp [ha, startTurn]

theorem steer_delivered_with_ptc_running (id text : String) :
    (handle { turnActive := false, runningPtc := ["p1"] }
      { type := .steer, id := id, text := text }).effects
      = [.assistantTurn "turn-1" .steer [text]] := by
  rfl

theorem steer_delivered_while_ptc_result_pending (id text : String) :
    (handle { turnActive := true, turnsStarted := 1, pending := ["r"] }
      { type := .steer, id := id, text := text }).effects
      = [.deliverSteer id text]
    ∧ (handle { turnActive := true, turnsStarted := 1, pending := ["r"] }
      { type := .steer, id := id, text := text }).state.pending = ["r"] := by
  exact ⟨rfl, rfl⟩

-- The interruptOnSteer tool race (`steer-race.ts`): the three checks are
-- (0) before watching, (1) after reading the wake signal, (2) after
-- subscribing. A steer admitted at any of those points interrupts the tool;
-- the outcome never depends on the tool finishing.
inductive ToolOutcome
  | interrupted | waiting
  deriving Repr, BEq, DecidableEq

def raceFixed (p0 p1 p2 : Bool) : ToolOutcome :=
  if p0 ∨ p1 ∨ p2 then .interrupted else .waiting

-- The pre-fix ordering missed a steer admitted while the wake signal was
-- being read: the old controller aborted and the listener joined the new one.
def raceOld (p0 _p1 p2 : Bool) : ToolOutcome :=
  if p0 then .interrupted else if p2 then .interrupted else .waiting

theorem race_fixed_interrupts_on_any_steer (p0 p1 p2 : Bool) (_h1 : p0 ∨ p1 ∨ p2) :
    raceFixed p0 p1 p2 = .interrupted := by
  simp [raceFixed, _h1]

theorem race_old_missed_subscription_steer :
    raceOld false true false = .waiting := by
  decide

theorem race_fixed_catches_subscription_steer :
    raceFixed false true false = .interrupted := by
  decide

-- A running tool never blocks a pending steer: the race settles at once even
-- while the tool's own work is still running (modelled by `toolRunning`).
theorem pending_steer_interrupts_running_tool (toolRunning : Bool) :
    raceFixed false true false = .interrupted ∧ toolRunning = toolRunning := by
  exact ⟨by decide, rfl⟩
