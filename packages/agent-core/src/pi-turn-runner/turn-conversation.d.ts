import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { TurnConversationLabel } from '@mavis/shared/local-runtime-logging/metric-registry';

export declare function turnConversation(
  history: readonly AgentMessage[] | undefined,
): TurnConversationLabel;
