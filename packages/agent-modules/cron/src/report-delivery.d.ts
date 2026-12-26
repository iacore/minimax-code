import type { CronHostUtils } from './host-utils.js';
import type { AgentMessage, CronSessionBridgePort } from './host-ports.js';
import type { CronTaskState, DeliveryConfig } from './types.js';

export declare const IM_AUTO_DELIVERY_PROMPT_NOTE: string;

export declare function supportsImAutoDelivery(cronHost?: CronHostUtils): boolean;

export declare function collectCronTurnText(
  sessionBridge: CronSessionBridgePort,
  input: { agentName: string; cronName: string; sessionId: string; listenerLabel: string },
  onComplete: (text: string) => void,
): void;

export declare function deliverToChannel(
  state: CronTaskState,
  delivery: NonNullable<DeliveryConfig>,
  text: string,
  sessionId: string,
  cronHost?: CronHostUtils,
): Promise<void>;

export declare function deliverToAllBoundChannels(
  agentName: string,
  text: string,
  cronSessionId: string,
  cronHost?: CronHostUtils,
): Promise<void>;
