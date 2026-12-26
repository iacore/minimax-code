export declare const TURN_TERMINATING_TOOL_RESULT_DETAIL: 'terminates_turn';
export declare const TURN_STOPPING_TOOL_RESULT_DETAIL: 'stops_turn';
export declare function isTurnStoppingToolResultDetails(details: unknown): boolean;
export declare function isTurnTerminatingToolResultDetails(details: unknown): boolean;
export declare function isTurnClosedByTerminatingTools(
  assistant: unknown,
  toolResults: readonly unknown[],
): boolean;
export declare function isTurnClosedByTerminatingToolsAt(
  messages: readonly unknown[],
  index: number,
): boolean;
