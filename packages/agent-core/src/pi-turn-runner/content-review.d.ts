import type { StreamFn } from '@earendil-works/pi-agent-core';

export declare const DEFAULT_CONTENT_REVIEW_MAX_REGENERATIONS: 3;
export declare const CONTENT_REVIEW_REGENERATE_OF_HEADER: 'X-Mavis-Regenerate-Of';
export declare const CONTENT_REVIEW_REGENERATE_ATTEMPT_HEADER: 'X-Mavis-Regenerate-Attempt';

export interface ContentReviewError {
  readonly message?: string;
  readonly code?: number;
  readonly action?: number;
  readonly guidePrompt?: string;
  readonly suggestion?: string;
  readonly requestId?: string;
}

export type ContentReviewKind = 'regenerate' | 'recall' | 'replace' | 'exhausted';

export interface ContentReviewRejection {
  readonly kind: ContentReviewKind;
  readonly assistantMessageId?: string;
  readonly requestId?: string;
  readonly code?: number;
  readonly action?: number;
  readonly suggestion?: string;
  readonly regenerations: number;
}

export type ContentReviewOutcome = ContentReviewRejection & {
  readonly kind: Exclude<ContentReviewKind, 'regenerate'>;
};

export interface ContentReviewTurnOptions {
  readonly maxRegenerations?: number;
  readonly defaultGuidePrompt: string;
  readonly onRejected?: (rejection: ContentReviewRejection) => void | Promise<void>;
  readonly reviewResponse?: (input: {
    readonly stage: 'thinking' | 'output';
    readonly content: string;
  }) => Promise<ContentReviewError | undefined>;
}

export interface ContentReviewRegeneration {
  readonly attempt: number;
  readonly requestId?: string;
  readonly guidePrompt: string;
}

export interface ContentReviewTurnState {
  readonly options?: ContentReviewTurnOptions & { readonly maxRegenerations: number };
  regenerations: number;
  pending?: ContentReviewRegeneration;
  active?: ContentReviewRegeneration;
  inFlight?: (regeneration: ContentReviewRegeneration) => void;
  outcome?: ContentReviewOutcome;
  message?: string;
}

export declare function parseContentReviewError(source: unknown): ContentReviewError | undefined;
export declare function withContentReviewErrorShield(inner: StreamFn | undefined): StreamFn;
export declare function decideContentReview(
  error: ContentReviewError,
  input: {
    readonly regenerations: number;
    readonly maxRegenerations: number;
    readonly aborted: boolean;
  },
): ContentReviewKind;
export declare function newContentReviewTurnState(
  options: ContentReviewTurnOptions | undefined,
): ContentReviewTurnState;
export declare function withContentReviewRequests(
  inner: StreamFn,
  state: ContentReviewTurnState,
): StreamFn;
