/** Persisted in wrap_up ToolResult.details; no additional transport is required. */
export declare const NEXT_STEP_APP_ACTIONS: readonly ['commit', 'review_changes', 'new_session', 'archive_session'];
export type NextStepAppAction = (typeof NEXT_STEP_APP_ACTIONS)[number];
/** Card limits, counted in code points. Producers, readers and stored answers share them. */
/** The question length the model is asked to keep to. */
export declare const NEXT_STEP_ASK_TARGET: 50;
/** The longest question a card shows. */
export declare const NEXT_STEP_ASK_MAX: 200;
/** A longer recap is dropped, not retried; older history may hold up to 150. */
export declare const NEXT_STEP_RECAP_MAX: 96;
export declare const NEXT_STEP_MAX_ACTIONS: 4;
export declare const NEXT_STEP_LABEL_MIN: 2;
export declare const NEXT_STEP_LABEL_MAX: 40;
/** A reply label is sent verbatim as the user's message. */
export type NextStepAction =
  | { kind: 'reply'; label: string; recommended?: boolean }
  | { kind: 'app_action'; action: NextStepAppAction; payload?: string; recommended?: boolean };
export interface NextStepCardData {
  kind: 'wrap_up';
  schema_version: 1;
  /** Absent when the model's recap was too long to show; the card then has a question. */
  recap?: string;
  ask?: string;
  actions?: NextStepAction[];
  selectionMode?: 'single' | 'multiple';
  allowOther?: boolean;
  blocked: boolean;
  waiting_for_user: boolean;
  turn_id: string;
}
/**
 * Shared validation for live events and recovered history. Returns a
 * normalized card: retired fields of older history are read without error and
 * left out of the result.
 */
export declare function readNextStepCard(rawResult: unknown): NextStepCardData | undefined;
/**
 * A card with an App action stays a single choice of at most two buttons with no free answer.
 * Shared by the producer (a correction for the model) and the reader (an invalid card).
 */
export declare function breaksAppActionLimits(card: {
  readonly actions?: unknown;
  readonly selectionMode?: unknown;
  readonly allowOther?: unknown;
}): boolean;
export declare function isNextStepAction(value: unknown): value is NextStepAction;
export declare function trimNextStepActions<T extends { actions?: NextStepAction[] }>(
  card: T,
  available: readonly NextStepAppAction[],
): T;
