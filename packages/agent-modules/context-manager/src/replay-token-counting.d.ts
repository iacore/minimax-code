import type { AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';

/**
 * Estimate replay text after the caller's model projection, never generation usage.
 * This is a local estimate, not exact provider billing: opaque reasoning occupancy
 * cannot be inferred from ciphertext length.
 */
export declare function countProjectedReplayMessages(
  messages: readonly AgentMessage[],
  model: Model<Api>,
): number;
