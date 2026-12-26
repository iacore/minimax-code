export declare function fingerprintThreadGoalReply(text: string | undefined): string | undefined;
export declare function compareThreadGoalReplyFingerprints(
  previous: string | null,
  next: string,
): 'exact' | 'numbers_only' | 'different';
export declare function fingerprintThreadGoalToolCall(call: {
  readonly name: string;
  readonly arguments: unknown;
  readonly result: string;
}): string;
