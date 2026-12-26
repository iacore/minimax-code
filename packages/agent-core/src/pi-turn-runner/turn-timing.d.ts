import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { AssistantMessageEvent } from '@earendil-works/pi-ai';

import type { PiTurnTiming, TurnVisibleTextMark } from './types.js';

export type TurnRequestPhase = 'initial' | 'iteration' | 'compaction';

export declare const TURN_REQUEST_PHASE: unique symbol;

export declare function readTurnRequestPhase(options: unknown): TurnRequestPhase | undefined;

export declare function withTurnRequestPhase(
  inner: StreamFn,
  phaseOf: () => TurnRequestPhase,
  header: string | undefined,
): StreamFn;

export declare function isEffectiveOutputEvent(event: AssistantMessageEvent): boolean;

export interface GatewayServerTiming {
  readonly gwMs: number;
  readonly upMs: number;
}

export declare function parseGatewayServerTiming(
  value: string | undefined,
): GatewayServerTiming | undefined;

export declare function responseHeader(
  headers: Readonly<Record<string, string>> | undefined,
  name: string,
): string | undefined;

export declare function managedTransportMs(
  headerWaitMs: number,
  timing: GatewayServerTiming | undefined,
): number | undefined;

export declare function createTurnVisibleTextMark(): TurnVisibleTextMark;

export type TurnPrepareStage =
  | 'accepted'
  | 'assembling'
  | 'preparing'
  | 'persisting'
  | 'dispatching';

export declare function turnPrepareStages(
  timing: PiTurnTiming,
  marks: {
    readonly runningAtMs: number | undefined;
    readonly firstRequestAtMs: number;
    readonly compacted: boolean;
  },
): Array<{ readonly stage: TurnPrepareStage; readonly ms: number }>;
