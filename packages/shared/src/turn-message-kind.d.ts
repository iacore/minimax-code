export declare const TURN_LIFECYCLE_MESSAGE_KINDS: readonly [
  'compaction_start',
  'compaction',
  'compaction_failed',
  'review_start',
  'review_failed',
  'review_aborted',
  'review_interrupted',
  'advisor_review',
];
export type TurnLifecycleMessageKind = (typeof TURN_LIFECYCLE_MESSAGE_KINDS)[number];
export declare function isTurnLifecycleMessageKind(kind: string | undefined): kind is TurnLifecycleMessageKind;
