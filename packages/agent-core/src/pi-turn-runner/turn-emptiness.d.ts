export declare function isEmptyTurnMessage(message: {
  readonly content: ReadonlyArray<{
    readonly type: string;
    readonly text?: string;
    readonly thinking?: string;
  }>;
}): boolean;
