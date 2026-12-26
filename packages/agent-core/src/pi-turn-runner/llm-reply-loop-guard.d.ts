export declare const LOOP_WINDOW: 256;
export declare const LOOP_DISTINCT: 16;

export interface LLMReplyLoopTrip {
  readonly reasoning: boolean;
  readonly units: readonly string[];
  readonly window: number;
  readonly runOn: boolean;
}

export declare function llmReplyLoopMessage(trip: LLMReplyLoopTrip): string;

export declare class LLMReplyLoopGuard {
  spoke: boolean;
  feed(event: import('@earendil-works/pi-ai').AssistantMessageEvent): LLMReplyLoopTrip | undefined;
}

export declare function runOnWords(s: string): string[] | undefined;
