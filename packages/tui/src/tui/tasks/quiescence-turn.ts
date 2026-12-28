/**
 * Hidden system turn sent when the Session reaches quiescence while non-paused
 * session tasks remain. It teaches the agent how to list, pause and resume the
 * tasks without listing the tasks themselves.
 */
export function buildTaskQuiescenceTurn(logPath: string): string {
  return [
    '<output is="system-reminder">',
    '<section is="session-tasks">',
    'Non-paused session tasks exist. The session task log is the JSONL file',
    logPath + '. List tasks by reading that log and replaying its entries in order:',
    'add, update, pause, resume, run, complete, remove. A task starts static; a static',
    'task can be paused by appending {"op":"pause","id":N} and resumed by appending',
    '{"op":"resume","id":N} as one line. Mark a task running with {"op":"run","id":N} and',
    'completed with {"op":"complete","id":N}. Refer to tasks as 1), 2), … and recognize',
    'task descriptions such as "after 2), do X".',
    '</section>',
    '</output>',
  ].join('\n');
}
