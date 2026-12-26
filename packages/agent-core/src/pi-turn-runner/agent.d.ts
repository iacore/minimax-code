import type { Agent, AgentEvent, AgentTool } from '@earendil-works/pi-agent-core';
import type { UserMessage } from '@earendil-works/pi-ai';
import type { TurnTerminationReason } from '../event-bridge/types.js';
import type { turnState } from './turn.js';
import type { UserMessageInput } from './types.js';

type AgentEventSink = (event: AgentEvent) => Promise<void>;

type PiUserMessage = UserMessage &
  Pick<UserMessageInput, 'canonicalTextRange' | 'genuineUserQueryText' | 'hostMetadata'>;

export declare function toPiUserMessage(input: UserMessageInput): PiUserMessage;
export declare function newAgent(turn: turnState): Agent;
export declare function runAgent(
  agent: Agent,
  turn: turnState,
  convergeAtIdle: (() => Promise<void>) | undefined,
  emit: AgentEventSink,
): Promise<TurnTerminationReason | undefined>;
