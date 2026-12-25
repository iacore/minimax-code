import type { AgentHostSteeringMessage } from '@mavis/harness';
import { describe, expect, it, vi } from 'vitest';

import { createTurnController } from '../turn-controller/turn.controller.js';
import { createSteerSessionService } from './steer-session.service.js';
import type { SteerRetractResult } from '../../contracts.js';

function steering(
  producerId: string,
  idempotencyKey: string,
  text: string,
): AgentHostSteeringMessage {
  return {
    producerId,
    idempotencyKey,
    userMessageId: `user-${idempotencyKey}` as AgentHostSteeringMessage['userMessageId'],
    message: { text },
    genuineUserQueryText: text,
    provenance: { source: 'api', routingFingerprint: `api:${idempotencyKey}` },
  };
}

describe('createSteerSessionService.retract', () => {
  function service(overrides: {
    readonly activeTurnId?: string | null;
    readonly retract?: SteerRetractResult;
    readonly receipt?: { readonly turnId: string };
  } = {}) {
    const retractSteering = vi.fn(async () =>
      overrides.retract ?? { status: 'retracted' as const, turnId: 'turn-1' },
    );
    const releaseSteeringReceipt = vi.fn(async () => undefined);
    const steer = createSteerSessionService({
      turns: {
        activeTurnId: () =>
          overrides.activeTurnId === null ? undefined : (overrides.activeTurnId ?? 'turn-1'),
        steerActiveTurn: vi.fn(async () => ({ status: 'not-running' as const })),
        retractSteering: (input) => retractSteering(input),
      },
      activation: {
        execute: vi.fn(async () => ({ accepted: false as const, reason: 'active-turn' as const })),
      },
      receipts: {
        findSteeringReceipt: vi.fn(async () =>
          overrides.receipt ? { ...overrides.receipt } : undefined,
        ),
        reserveSteeringReceipt: vi.fn(async () => ({ status: 'not-accepted' as const })),
        releaseSteeringReceipt: (input) => releaseSteeringReceipt(input),
      },
    });
    return { steer, retractSteering, releaseSteeringReceipt };
  }

  const input = { sessionId: 'session-1', producerId: 'mcode', idempotencyKey: 'run_action_1' };

  it('retracts the active Turn steer and releases its reserved receipt', async () => {
    const { steer, retractSteering, releaseSteeringReceipt } = service({
      receipt: { turnId: 'turn-1' },
    });

    await expect(steer.retract(input)).resolves.toEqual({
      status: 'retracted',
      turnId: 'turn-1',
    });
    expect(retractSteering).toHaveBeenCalledWith({
      sessionId: 'session-1',
      turnId: 'turn-1',
      producerId: 'mcode',
      idempotencyKey: 'run_action_1',
    });
    expect(releaseSteeringReceipt).toHaveBeenCalledWith({
      sessionId: 'session-1',
      clientRequestId: 'steer:mcode\u0000run_action_1',
      turnId: 'turn-1',
    });
  });

  it('answers not-running without touching the controller or receipts', async () => {
    const { steer, retractSteering, releaseSteeringReceipt } = service({
      activeTurnId: null,
    });

    await expect(steer.retract(input)).resolves.toEqual({ status: 'not-running' });
    expect(retractSteering).not.toHaveBeenCalled();
    expect(releaseSteeringReceipt).not.toHaveBeenCalled();
  });

  it.each(['in-flight', 'not-found'] as const)(
    'passes through %s without releasing a receipt',
    async (status) => {
      const { steer, releaseSteeringReceipt } = service({
        retract: { status },
        receipt: { turnId: 'turn-1' },
      });

      await expect(steer.retract(input)).resolves.toEqual({ status });
      expect(releaseSteeringReceipt).not.toHaveBeenCalled();
    },
  );
});

describe('turn controller retractSteering', () => {
  function setup() {
    const controller = createTurnController({
      renew: async () => true,
      renewalIntervalMs: 60_000,
    });
    const turn = controller.register({
      sessionId: 'session-1',
      turnId: 'turn-1',
      leaseId: 'lease-1',
      acceptedSequence: 1,
      acceptedAtMs: 1,
      busyReason: 'turn',
    });
    const retract = (idempotencyKey: string, turnId = 'turn-1') =>
      controller.retractSteering({
        sessionId: 'session-1',
        turnId,
        producerId: 'mcode',
        idempotencyKey,
      });
    return { controller, turn, retract };
  }

  it('removes an admitted steer before the runner drains it', async () => {
    const { controller, turn, retract } = setup();
    const message = steering('mcode', 'run_action_1', 'focus on the tests');
    await expect(
      controller.steerActiveTurn({ sessionId: 'session-1', turnId: 'turn-1', message }),
    ).resolves.toEqual({ status: 'accepted', turnId: 'turn-1' });

    expect(retract('run_action_1')).toEqual({ status: 'retracted', turnId: 'turn-1' });
    expect(controller.scope(turn).drainSteering()).toEqual([]);
    expect(retract('run_action_1')).toEqual({ status: 'not-found' });
    controller.complete(turn);
    await controller.close();
  });

  it('answers in-flight once the runner claimed the steer', async () => {
    const { controller, turn, retract } = setup();
    const message = steering('mcode', 'run_action_1', 'focus on the tests');
    await controller.steerActiveTurn({ sessionId: 'session-1', turnId: 'turn-1', message });
    expect(controller.scope(turn).drainSteering()).toEqual([message]);

    expect(retract('run_action_1')).toEqual({ status: 'in-flight' });
    controller.complete(turn);
    await controller.close();
  });

  it('admits the same key again after a retraction', async () => {
    const { controller, turn, retract } = setup();
    const message = steering('mcode', 'run_action_1', 'focus on the tests');
    await controller.steerActiveTurn({ sessionId: 'session-1', turnId: 'turn-1', message });
    expect(retract('run_action_1')).toEqual({ status: 'retracted', turnId: 'turn-1' });

    await expect(
      controller.steerActiveTurn({ sessionId: 'session-1', turnId: 'turn-1', message }),
    ).resolves.toEqual({ status: 'accepted', turnId: 'turn-1' });
    expect(controller.scope(turn).drainSteering()).toEqual([message]);
    controller.complete(turn);
    await controller.close();
  });

  it('answers not-running without an active Turn and not-found for another Turn', async () => {
    const { controller, turn, retract } = setup();
    expect(retract('run_action_1', 'turn-other')).toEqual({ status: 'not-found' });
    expect(retract('unknown')).toEqual({ status: 'not-found' });
    controller.complete(turn);
    await controller.close();

    const idle = createTurnController({ renew: async () => true });
    expect(
      idle.retractSteering({
        sessionId: 'session-1',
        turnId: 'turn-1',
        producerId: 'mcode',
        idempotencyKey: 'run_action_1',
      }),
    ).toEqual({ status: 'not-running' });
  });
});
