-- Pure Lean model of TUI quiescence, Escape interruption, Goal pause and the
-- "Response complete" notification (`terminal-notifications.ts`).
--
-- Quiescence means no active running task, no queued follow-up and no pending
-- reminder, and the last Turn was not interrupted by Escape.

inductive QEvent
  | escape
  | pauseGoal
  | modelPauseGoal
  | naturalEnd
  | startTask
  | finishTask
  | enqueue
  | drainQueue
  deriving Repr, BEq, DecidableEq

structure QState where
  runningTasks : Nat := 0
  queued : Nat := 0
  pendingReminders : Nat := 0
  interrupted : Bool := false
  goalPaused : Bool := false
  deriving Repr, BEq, DecidableEq

def apply : QState → QEvent → QState
  | s, .escape => { s with runningTasks := 0, interrupted := true }
  | s, .pauseGoal => { s with goalPaused := true }
  | s, .modelPauseGoal => { s with goalPaused := true }
  | s, .naturalEnd => { s with interrupted := false, runningTasks := 0 }
  | s, .startTask => { s with runningTasks := s.runningTasks + 1 }
  | s, .finishTask => { s with runningTasks := s.runningTasks - 1 }
  | s, .enqueue => { s with queued := s.queued + 1 }
  | s, .drainQueue => { s with queued := 0 }

def Quiescent (s : QState) : Prop :=
  s.runningTasks = 0 ∧ s.queued = 0 ∧ s.pendingReminders = 0 ∧ s.interrupted = false

def shouldNotifyTurnComplete (s : QState) : Bool :=
  s.runningTasks == 0 && s.queued == 0 && s.pendingReminders == 0 && !s.interrupted

-- Escape only interrupts the live Turn; it never pauses the Goal.
theorem escape_does_not_pause_goal (s : QState) :
    (apply s .escape).goalPaused = s.goalPaused := rfl

def isGoalPauseEvent : QEvent → Bool
  | .pauseGoal => true
  | .modelPauseGoal => true
  | _ => false

-- Only `/goal pause` or the model may pause the Goal.
theorem non_pause_events_keep_goal_paused (s : QState) (e : QEvent)
    (h : isGoalPauseEvent e = false) :
    (apply s e).goalPaused = s.goalPaused := by
  cases e <;> simp_all [apply, isGoalPauseEvent]

-- Escape is never quiescence: the harness must not treat it as such.
theorem escape_not_quiescent (s : QState) : ¬ Quiescent (apply s .escape) := by
  intro h
  simp [Quiescent, apply] at h

-- "Response complete" only fires at quiescence, and quiescence always fires it.
theorem notify_only_on_quiescent (s : QState) :
    shouldNotifyTurnComplete s = true → Quiescent s := by
  intro h
  simp only [shouldNotifyTurnComplete, Bool.and_eq_true, beq_iff_eq] at h
  rcases h with ⟨⟨⟨hr, hq⟩, hp⟩, hi⟩
  have hi' : s.interrupted = false := by simpa using hi
  exact ⟨hr, hq, hp, hi'⟩

theorem quiescent_notifies (s : QState) (h : Quiescent s) :
    shouldNotifyTurnComplete s = true := by
  rcases h with ⟨hr, hq, hp, hi⟩
  simp [shouldNotifyTurnComplete, hr, hq, hp, hi]
