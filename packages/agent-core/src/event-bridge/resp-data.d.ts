import type { RespData } from '../protocol/agent-message.js';
import type { PiTurnRunnerLogger } from '../pi-turn-runner/types.js';

export type RespDataTransform = (
  respData: RespData,
  ctx: RespDataTransformContext,
) => Promise<RespData> | RespData;

export interface RespDataTransformContext {
  sessionId: string;
  turnId: string;
}

export declare function applyRespDataTransform(
  transform: RespDataTransform | undefined,
  respData: RespData,
  ctx: RespDataTransformContext,
  logger?: PiTurnRunnerLogger,
): Promise<RespData>;
