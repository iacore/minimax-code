export type TodoStatus = string;

export interface TodoStateSummary {
  total: number;
  active: number;
  completed: number;
  cancelled: number;
  lastUpdatedTurn?: number | undefined;
}

export declare function summarizeTodoStatuses(todos: Array<{ status: TodoStatus }>): TodoStateSummary;
export declare function updateTodoState(
  sessionId: string,
  todos: Array<{ status: TodoStatus }>,
  turnCount?: number,
): TodoStateSummary;
export declare function touchTodoStateTurn(sessionId: string, turnCount: number): void;
export declare function getTodoState(sessionId: string): TodoStateSummary | undefined;
export declare function shouldInjectTodoCompletionReminder(
  sessionId: string,
  turnCount: number,
  interval?: number,
): TodoStateSummary | undefined;
export declare function clearTodoState(sessionId: string): void;
export declare function _resetTodoStateForTests(): void;
export declare function isTodoTerminal(status: string): boolean;
