import type {
  Agent,
  AgentTool,
  AgentToolResult,
  AfterToolCallContext,
  AfterToolCallResult,
  BeforeToolCallContext,
} from '@earendil-works/pi-agent-core';
import type { TSchema } from '@sinclair/typebox';
import type { ToolRejectionReason } from '../tools/result-error.js';
import type { RuntimeTool, ToolExecutionContext, ToolResult } from '../tools/index.js';
import type { RuntimeToolSource } from '../tools/types.js';
import type { turnState } from './turn.js';

export declare function newTools<TCtx extends ToolExecutionContext>(
  cwd: string,
  bound: readonly RuntimeTool<TSchema, TCtx>[],
  ctx: TCtx,
  options?: {
    disableBuiltinFallback?: boolean;
    readAssistantMessageId?: () => string | undefined;
    onToolRejected?: (toolCallId: string, reason: ToolRejectionReason) => void;
  },
): AgentTool[];

export declare function setToolHooks(agent: Agent, turn: turnState): void;

export interface RuntimeToolResultObserver {
  onResult(result: ToolResult): void;
  onError(error: unknown): void;
}

export declare function newRuntimeTool<TCtx extends ToolExecutionContext>(
  b: RuntimeTool<TSchema, TCtx>,
  ctx: TCtx,
  readAssistantMessageId?: () => string | undefined,
  observer?: RuntimeToolResultObserver,
  onToolRejected?: (toolCallId: string, reason: ToolRejectionReason) => void,
): AgentTool;

export declare function runtimeToolResultIsError(result: ToolResult): boolean;
