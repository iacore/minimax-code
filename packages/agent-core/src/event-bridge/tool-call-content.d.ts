export interface ToolCallModelOutput {
  readonly text?: string;
  readonly result?: readonly unknown[];
}

export interface ToolCallContentAccessor {
  input(): unknown;
  output(): ToolCallModelOutput | undefined;
}

export declare class TurnToolCallContent {
  recordStart(toolCallId: string, args: unknown): void;
  recordEnd(toolCallId: string, result: unknown): void;
  get(toolCallId: string): ToolCallContentAccessor | undefined;
  release(toolCallId: string): void;
  close(): void;
}
