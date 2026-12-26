/**
 * Event-driven, lock-free turn state machine (Pony-style actor mailbox).
 *
 * One FIFO mailbox per instance; every event is handled synchronously to
 * completion, so no handler ever awaits long-running work. Async work (LLM
 * calls, PTC programs) is started as an effect and reports back by posting an
 * event, so a steer or a PTC result never waits behind running code. All
 * state lives in the instance: there is no module-level singleton.
 */

export type TurnMachineEvent =
  | { readonly type: 'user-message'; readonly id: string; readonly text: string }
  | { readonly type: 'steer'; readonly id: string; readonly text: string }
  | { readonly type: 'assistant-end'; readonly id: string }
  | { readonly type: 'ptc-invocation'; readonly id: string; readonly program: string }
  | {
      readonly type: 'ptc-result';
      readonly id: string;
      readonly text: string;
      readonly isError?: boolean;
    }
  | { readonly type: 'cancel' };

export type TurnEffect =
  | {
      readonly type: 'assistant-turn';
      readonly turnId: string;
      readonly trigger: TurnMachineEvent['type'];
      readonly inputs: readonly string[];
    }
  | { readonly type: 'deliver-steer'; readonly id: string; readonly text: string }
  | { readonly type: 'start-ptc'; readonly id: string; readonly program: string }
  | { readonly type: 'cancel-ptc'; readonly ids: readonly string[] };

export interface TurnMachineSnapshot {
  readonly assistantTurnActive: boolean;
  readonly activeTurnId?: string;
  readonly runningPtc: readonly string[];
  readonly pendingResults: number;
  readonly mailboxDepth: number;
  readonly turnsStarted: number;
  readonly processed: number;
  readonly cancelled: boolean;
}

export interface TurnEventMachine {
  post(event: TurnMachineEvent): void;
  snapshot(): TurnMachineSnapshot;
  subscribe(listener: (effect: TurnEffect) => void): () => void;
  dispose(): void;
}

export function createTurnEventMachine(): TurnEventMachine {
  const mailbox: TurnMachineEvent[] = [];
  const listeners = new Set<(effect: TurnEffect) => void>();
  const runningPtc: string[] = [];
  const pendingResults: { readonly id: string; readonly text: string; readonly isError?: boolean }[] =
    [];
  let assistantTurn: { readonly turnId: string; readonly inputs: string[] } | undefined;
  let draining = false;
  let disposed = false;
  let cancelled = false;
  let turnsStarted = 0;
  let processed = 0;

  const emit = (effect: TurnEffect): void => {
    for (const listener of [...listeners]) {
      try {
        listener(effect);
      } catch {
        // A broken observer never breaks the machine.
      }
    }
  };

  const startTurn = (trigger: TurnMachineEvent['type'], inputs: readonly string[]): void => {
    turnsStarted += 1;
    const turnId = `turn-${turnsStarted}`;
    assistantTurn = { turnId, inputs: [...inputs] };
    emit({ type: 'assistant-turn', turnId, trigger, inputs: [...inputs] });
  };

  const handle = (event: TurnMachineEvent): void => {
    if (cancelled) return;
    switch (event.type) {
      case 'cancel': {
        cancelled = true;
        assistantTurn = undefined;
        pendingResults.length = 0;
        mailbox.length = 0;
        const ids = runningPtc.splice(0);
        if (ids.length > 0) emit({ type: 'cancel-ptc', ids });
        return;
      }
      case 'user-message':
      case 'steer': {
        // No concurrent assistant turn: the event immediately starts one.
        if (!assistantTurn) {
          startTurn(event.type, [event.text]);
          return;
        }
        // A turn is active: hand the steer to it at once, never block.
        assistantTurn.inputs.push(event.text);
        emit({ type: 'deliver-steer', id: event.id, text: event.text });
        return;
      }
      case 'ptc-invocation': {
        // After each PTC invocation the assistant turn is cut short; the
        // program runs detached and reports back as an event.
        assistantTurn = undefined;
        runningPtc.push(event.id);
        emit({ type: 'start-ptc', id: event.id, program: event.program });
        return;
      }
      case 'ptc-result': {
        const index = runningPtc.indexOf(event.id);
        if (index >= 0) runningPtc.splice(index, 1);
        if (!assistantTurn) {
          startTurn('ptc-result', [event.text]);
          return;
        }
        pendingResults.push(
          event.isError === undefined
            ? { id: event.id, text: event.text }
            : { id: event.id, text: event.text, isError: event.isError },
        );
        return;
      }
      case 'assistant-end': {
        if (!assistantTurn) return;
        assistantTurn = undefined;
        if (pendingResults.length > 0) {
          const results = pendingResults.splice(0);
          startTurn(
            'ptc-result',
            results.map((result) => result.text),
          );
        }
        return;
      }
    }
  };

  const drain = (): void => {
    if (draining) return;
    draining = true;
    try {
      while (mailbox.length > 0 && !disposed) {
        const event = mailbox.shift()!;
        processed += 1;
        handle(event);
      }
    } finally {
      draining = false;
    }
  };

  return {
    post(event) {
      if (disposed) return;
      mailbox.push(event);
      drain();
    },
    snapshot() {
      return {
        assistantTurnActive: assistantTurn !== undefined,
        ...(assistantTurn ? { activeTurnId: assistantTurn.turnId } : {}),
        runningPtc: [...runningPtc],
        pendingResults: pendingResults.length,
        mailboxDepth: mailbox.length,
        turnsStarted,
        processed,
        cancelled,
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      mailbox.length = 0;
      listeners.clear();
      assistantTurn = undefined;
      pendingResults.length = 0;
      runningPtc.length = 0;
    },
  };
}
