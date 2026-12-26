import type { MetricsClient } from '@mavis/shared/metrics-proxy';
import type { PtcToolExecutor, ToolExecutionContext } from '../tools/index.js';
import type { PiLLMRequestFailureHook, PiLLMRequestObserver, PiTurnMetrics } from './metrics.js';
import type { ToolContextSizeEstimator } from './tool-context-size.js';
import type { LlmCaptureRecorder, messageIDAllocator } from './turn.js';
import type {
  PiTurnRunnerLogger,
  RunTurnInput as PiRunTurnInput,
  RunTurnResult,
} from './types.js';

export { LLM_REQUEST_TIMEOUT_MS } from './defaults.js';
export { _computeFailureTerminationReasonForTest } from './terminal.js';
export { wrapStreamFnWithTimeout } from './llm.js';

export interface PiMessageIdAllocator extends messageIDAllocator {
  allocateAssistantMessageId(sessionId: string, turnId: string): Promise<string>;
}

export interface PiTurnRunnerOptions {
  messageIdAllocator?: PiMessageIdAllocator;
  nowMs?: () => number;
  metricsClient?: MetricsClient;
  logger?: PiTurnRunnerLogger;
  toolContextSizeEstimator?: ToolContextSizeEstimator;
  onLLMRequestFailure?: PiLLMRequestFailureHook;
  observeLLMRequest?: PiLLMRequestObserver;
  registryMetrics?: boolean;
  llmCaptureFactory?: (input: {
    readonly sessionId: string;
    readonly turnId: string;
  }) => LlmCaptureRecorder | undefined;
}

export declare class PiTurnRunner {
  readonly metricsClient?: MetricsClient;
  constructor(options?: PiTurnRunnerOptions);
  runTurn<TCtx extends ToolExecutionContext = ToolExecutionContext>(
    input: PiRunTurnInput<TCtx>,
  ): Promise<RunTurnResult>;
}
