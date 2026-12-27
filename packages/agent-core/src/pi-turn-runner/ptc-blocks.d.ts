import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { AgentToolCall } from '@earendil-works/pi-agent-core';

export declare function thinkPtcToolCalls(message: AssistantMessage): AgentToolCall[];
