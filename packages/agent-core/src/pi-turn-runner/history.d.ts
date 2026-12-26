import type { Agent, AgentMessage } from '@earendil-works/pi-agent-core';
import type { PiBeforeLlmCallReplaceMetadata, PiHistoryChangedHookInput } from './hooks.js';
import type { NonLLMTurnErrorKind } from './metrics.js';
import type { turnState } from './turn.js';

export interface turnHistory {
  replace(
    messages: AgentMessage[],
    previousMessages: AgentMessage[],
    metadata: PiBeforeLlmCallReplaceMetadata,
  ): Promise<void>;
  flushTail(): Promise<void>;
  deliveryFailed(): boolean;
}

export declare function newHistory(turn: turnState, agent: Agent): turnHistory;

export declare function historyFailureKind(error: unknown): NonLLMTurnErrorKind;
