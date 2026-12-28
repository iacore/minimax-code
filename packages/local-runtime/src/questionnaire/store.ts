import type {
  AskQuestionnaireReplyPayload,
  AskQuestionnaireRequest,
  AskQuestionnaireStatus,
} from '@mavis/shared/questionnaire';
import type { LocalMessageChannelContext } from '../messages/input.js';

export interface QuestionnaireRequestRecord {
  requestId: string;
  sessionId: string;
  agentName?: string;
  msgId?: string;
  originChannelContext?: LocalMessageChannelContext;
  request: AskQuestionnaireRequest;
  status: AskQuestionnaireStatus;
  createdAt: number;
  answeredAt?: number;
  replyPayload?: AskQuestionnaireReplyPayload;
  injectedAt?: number;
  dismissedAt?: number;
}

export type BeginPendingWithPolicyResult =
  | {
      readonly status: 'created';
      readonly supersededRequestIds: readonly string[];
    }
  | { readonly status: 'pending-conflict' };

export interface QuestionnaireRequestStore {
  beginPendingWithPolicy(input: {
    record: QuestionnaireRequestRecord;
    policy: 'replaceable' | 'exclusive' | 'concurrent';
    createdAtCutoff: number;
  }): Promise<BeginPendingWithPolicyResult>;
  upsert(record: QuestionnaireRequestRecord): Promise<void>;
  get(requestId: string): Promise<QuestionnaireRequestRecord | null>;
  delete(requestId: string): Promise<boolean>;
  getAll(): Promise<QuestionnaireRequestRecord[]>;
  deleteBySession(sessionId: string): Promise<number>;
  markAnswered(
    requestId: string,
    answeredAt: number,
    replyPayload?: AskQuestionnaireReplyPayload,
  ): Promise<boolean>;
  settleReply(
    requestId: string,
    answeredAt: number,
    replyPayload: AskQuestionnaireReplyPayload,
    options: { readonly requirePending: boolean },
  ): Promise<boolean>;
  markInjected(requestId: string, injectedAt: number): Promise<boolean>;
  markDismissed(requestId: string, dismissedAt: number): Promise<boolean>;
  expirePendingRequest(requestId: string, cutoff: number): Promise<boolean>;
  markSuperseded(requestId: string): Promise<boolean>;
  supersedePendingBySession(sessionId: string, keepRequestId: string): Promise<string[]>;
  expirePendingOlderThan(cutoff: number): Promise<number>;
  findAllPendingForRecovery(): Promise<QuestionnaireRequestRecord[]>;
  findAnsweredPendingInject(): Promise<QuestionnaireRequestRecord[]>;
  findOwnedActionsPendingCompletion(): Promise<QuestionnaireRequestRecord[]>;
  findLatestPendingBySession(
    sessionId: string,
    createdAtCutoff?: number,
  ): Promise<QuestionnaireRequestRecord | null>;
  findLatestPlanReviewBySession(
    sessionId: string,
    createdAtCutoff?: number,
  ): Promise<QuestionnaireRequestRecord | null>;
  findUnresolvedForRewind(sessionId: string): Promise<QuestionnaireRequestRecord[]>;
  deleteUnresolvedForRewind(input: {
    sessionId: string;
    requestIds: readonly string[];
  }): Promise<QuestionnaireRequestRecord[]>;
  /** Pending UI request or answered reply whose direct admission is not acknowledged yet. */
  hasUnresolvedBySession(sessionId: string): Promise<boolean>;
  /** Latest request regardless of terminal state; used by turn-admission identity guards. */
  findLatestBySession(sessionId: string): Promise<QuestionnaireRequestRecord | null>;
}
