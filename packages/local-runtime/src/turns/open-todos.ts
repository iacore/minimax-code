/**
 * The latest TodoWrite state per Session, recorded in-process when the
 * TodoWrite tool runs. Backs persistence-by-default: a Session whose todo
 * list still has open work continues after its Turn settles, without a /goal.
 * In-process only: a restart forgets it until the model next writes todos.
 */

interface TodoSnapshot {
  readonly signature: string;
  readonly openCount: number;
}

const snapshots = new Map<string, TodoSnapshot>();

function snapshotOf(todos: readonly { readonly status?: string; readonly content?: string }[]): TodoSnapshot {
  const openCount = todos.filter((todo) => todo.status === 'pending' || todo.status === 'in_progress').length;
  const signature = JSON.stringify(todos.map((todo) => `${todo.status ?? ''}:${todo.content ?? ''}`));
  return { signature, openCount };
}

export function recordSessionTodoState(
  sessionId: string | undefined,
  todos: readonly { readonly status?: string; readonly content?: string }[] | undefined,
): void {
  if (!sessionId || todos === undefined) return;
  const snapshot = snapshotOf(todos);
  if (snapshot.openCount === 0) {
    // Everything done (or the list cleared): forget the breaker counters.
    snapshots.delete(sessionId);
    return;
  }
  snapshots.set(sessionId, snapshot);
}

export function sessionHasOpenTodos(sessionId: string): boolean {
  return (snapshots.get(sessionId)?.openCount ?? 0) > 0;
}

export function sessionTodoSignature(sessionId: string): string | undefined {
  return snapshots.get(sessionId)?.signature;
}

export function todoSnapshotExists(sessionId: string): boolean {
  return snapshots.has(sessionId);
}