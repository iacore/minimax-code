import type { LLMMetricErrorKind, NormalizedLLMError } from '@mavis/shared/llm-error-classifier';
import type { TurnTerminationReason } from '../event-bridge/types.js';

export declare const NON_PLATFORM_TURN_FAILURE_KINDS: readonly [
  'reply_loop',
  'content_filter',
  'content_review',
  'empty_response',
  'length',
];

export type NonPlatformTurnFailureKind = (typeof NON_PLATFORM_TURN_FAILURE_KINDS)[number];

export declare function toNonPlatformTurnFailureKind(
  metricKind: LLMMetricErrorKind | undefined,
): NonPlatformTurnFailureKind | undefined;

export declare function contentReviewFailureReason(message: string): TurnTerminationReason;

export declare function _computeFailureTerminationReasonForTest(
  runError: string | undefined,
): TurnTerminationReason;

export declare function failureReason(
  runError: string | undefined,
  normalized?: NormalizedLLMError,
  failureKind?: NonPlatformTurnFailureKind,
): TurnTerminationReason;
