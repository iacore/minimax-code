import type { AgentMessage as PiAgentMessage } from '@earendil-works/pi-agent-core';

export declare const INTERNAL_CONTEXT_OPEN_PREFIX: '<archon_internal_context source="';
export declare const INTERNAL_CONTEXT_CLOSE_TAG: '</archon_internal_context>';
export declare function wrapInternalContext(source: string, body: string): string;
export declare function isInternalContextMessage(message: PiAgentMessage): boolean;
