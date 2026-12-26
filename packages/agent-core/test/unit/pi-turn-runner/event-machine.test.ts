import { describe, expect, it } from 'vitest';

import {
  createTurnEventMachine,
  type TurnEffect,
  type TurnMachineEvent,
} from '../../../src/pi-turn-runner/event-machine.js';

function collect(machine = createTurnEventMachine()) {
  const effects: TurnEffect[] = [];
  machine.subscribe((effect) => effects.push(effect));
  return { machine, effects };
}

describe('event-driven turn state machine', () => {
  it('1. starts an assistant turn immediately for a user message on idle', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'hello' });
    expect(effects).toEqual([
      { type: 'assistant-turn', turnId: 'turn-1', trigger: 'user-message', inputs: ['hello'] },
    ]);
    expect(machine.snapshot()).toMatchObject({
      assistantTurnActive: true,
      activeTurnId: 'turn-1',
      turnsStarted: 1,
      processed: 1,
    });
  });

  it('2. a steer during a running PTC program starts a new assistant turn immediately', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'run it' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'await tools.bash({})' });
    expect(machine.snapshot()).toMatchObject({
      assistantTurnActive: false,
      runningPtc: ['p1'],
    });
    machine.post({ type: 'steer', id: 's1', text: 'also check X' });
    expect(effects.at(-1)).toEqual({
      type: 'assistant-turn',
      turnId: 'turn-2',
      trigger: 'steer',
      inputs: ['also check X'],
    });
    // The PTC program is still running; the steer did not wait for it.
    expect(machine.snapshot().runningPtc).toEqual(['p1']);
    expect(machine.snapshot().assistantTurnActive).toBe(true);
  });

  it('3. PTC invocation cuts the assistant turn short and starts detached PTC', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'return 1' });
    expect(machine.snapshot().assistantTurnActive).toBe(false);
    expect(machine.snapshot().runningPtc).toEqual(['p1']);
    expect(effects.at(-1)).toEqual({ type: 'start-ptc', id: 'p1', program: 'return 1' });
  });

  it('4. a PTC result with no concurrent turn starts an assistant turn as a system turn', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'return 1' });
    machine.post({ type: 'ptc-result', id: 'p1', text: '1' });
    expect(effects.at(-1)).toEqual({
      type: 'assistant-turn',
      turnId: 'turn-2',
      trigger: 'ptc-result',
      inputs: ['1'],
    });
    expect(machine.snapshot()).toMatchObject({
      assistantTurnActive: true,
      runningPtc: [],
      pendingResults: 0,
    });
  });

  it('5. a PTC result during a concurrent turn waits FIFO and starts the next turn on assistant-end', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'return 1' });
    machine.post({ type: 'steer', id: 's1', text: 'steer' });
    machine.post({ type: 'ptc-result', id: 'p1', text: 'result-1' });
    expect(machine.snapshot()).toMatchObject({ assistantTurnActive: true, pendingResults: 1 });
    expect(effects.filter((effect) => effect.type === 'assistant-turn')).toHaveLength(2);
    machine.post({ type: 'assistant-end', id: 'turn-2' });
    expect(effects.at(-1)).toEqual({
      type: 'assistant-turn',
      turnId: 'turn-3',
      trigger: 'ptc-result',
      inputs: ['result-1'],
    });
  });

  it('6. a steer during an active assistant turn is delivered immediately, never queued', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'steer', id: 's1', text: 'new instruction' });
    expect(effects.at(-1)).toEqual({ type: 'deliver-steer', id: 's1', text: 'new instruction' });
    expect(machine.snapshot().turnsStarted).toBe(1);
  });

  it('7. events posted from an effect listener are processed FIFO without recursion', () => {
    const machine = createTurnEventMachine();
    const order: string[] = [];
    machine.subscribe((effect) => {
      order.push(`effect:${effect.type}`);
      if (effect.type === 'assistant-turn' && effect.trigger === 'user-message') {
        machine.post({ type: 'ptc-invocation', id: 'p1', program: 'x' });
        machine.post({ type: 'steer', id: 's1', text: 'steer' });
      }
    });
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    expect(order).toEqual([
      'effect:assistant-turn',
      'effect:start-ptc',
      'effect:assistant-turn',
    ]);
    expect(machine.snapshot().turnsStarted).toBe(2);
  });

  it('8. multiple PTC results preserve FIFO order when the next turn starts', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'a' });
    machine.post({ type: 'ptc-invocation', id: 'p2', program: 'b' });
    machine.post({ type: 'steer', id: 's1', text: 'hold turn open' });
    machine.post({ type: 'ptc-result', id: 'p2', text: 'second' });
    machine.post({ type: 'ptc-result', id: 'p1', text: 'first' });
    machine.post({ type: 'assistant-end', id: 'turn-2' });
    expect(effects.at(-1)).toEqual({
      type: 'assistant-turn',
      turnId: 'turn-3',
      trigger: 'ptc-result',
      inputs: ['second', 'first'],
    });
    expect(machine.snapshot().runningPtc).toEqual([]);
  });

  it('9. cancel aborts running PTC and ignores later events', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'long' });
    machine.post({ type: 'cancel' });
    expect(effects.at(-1)).toEqual({ type: 'cancel-ptc', ids: ['p1'] });
    const before = machine.snapshot();
    machine.post({ type: 'steer', id: 's1', text: 'ignored' });
    const after = machine.snapshot();
    expect(after).toEqual({ ...before, processed: before.processed + 1 });
    expect(after).toMatchObject({ cancelled: true, runningPtc: [], assistantTurnActive: false });
  });

  it('10. machines are independent instances: no module-level singleton state', () => {
    const first = collect();
    const second = collect();
    first.machine.post({ type: 'user-message', id: 'm1', text: 'first' });
    expect(first.machine.snapshot().turnsStarted).toBe(1);
    expect(second.machine.snapshot().turnsStarted).toBe(0);
    expect(second.effects).toEqual([]);
    second.machine.post({ type: 'ptc-invocation', id: 'p1', program: 'second' });
    expect(first.machine.snapshot().runningPtc).toEqual([]);
    expect(second.machine.snapshot().runningPtc).toEqual(['p1']);
  });

  it('11. two PTC invocations in sequence both run: no per-turn exclusivity', () => {
    const { machine, effects } = collect();
    machine.post({ type: 'user-message', id: 'm1', text: 'go' });
    machine.post({ type: 'ptc-invocation', id: 'p1', program: 'first' });
    machine.post({ type: 'ptc-invocation', id: 'p2', program: 'second' });
    expect(machine.snapshot().runningPtc).toEqual(['p1', 'p2']);
    expect(effects.filter((effect) => effect.type === 'start-ptc')).toEqual([
      { type: 'start-ptc', id: 'p1', program: 'first' },
      { type: 'start-ptc', id: 'p2', program: 'second' },
    ]);
  });

  it('12. snapshots and counters stay consistent across a full event sequence', () => {
    const { machine } = collect();
    const events: TurnMachineEvent[] = [
      { type: 'user-message', id: 'm1', text: 'a' },
      { type: 'ptc-invocation', id: 'p1', program: 'x' },
      { type: 'steer', id: 's1', text: 'b' },
      { type: 'ptc-result', id: 'p1', text: 'r' },
      { type: 'assistant-end', id: 'turn-2' },
      { type: 'assistant-end', id: 'turn-3' },
    ];
    for (const event of events) machine.post(event);
    expect(machine.snapshot()).toMatchObject({
      assistantTurnActive: false,
      runningPtc: [],
      pendingResults: 0,
      mailboxDepth: 0,
      turnsStarted: 3,
      processed: 6,
      cancelled: false,
    });
  });
});
