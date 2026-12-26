export interface TranscriptWindowResult<M> {
  readonly messages: readonly M[];
  readonly truncated: boolean;
}

export declare function boundVerificationTranscript<M>(
  messages: readonly M[],
  limits: { readonly maxMessages: number; readonly maxChars: number },
  sizeOf: (message: M) => number,
): TranscriptWindowResult<M>;
