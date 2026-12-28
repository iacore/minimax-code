/**
 * Hidden system turn sent when the Session reaches quiescence while non-paused
 * session tasks remain. It teaches the agent how to list, pause and resume the
 * tasks without listing the tasks themselves.
 */
export function buildTaskQuiescenceTurn(logPath: string): string {
  return [
    '<output is="system-reminder">',
    '<section is="session-tasks">',
    'Non-paused session tasks exist. Prefer the tools.session_tasks tool',
    '(actions: list, add, update, pause, resume, run, complete, reopen, remove).',
    'The session task log is also the JSONL file',
    logPath + '. List tasks by reading that log and replaying its entries in order:',
    'add, update, pause, resume, run, complete, remove. A task starts static; a static',
    'task can be paused by appending {"op":"pause","id":N} and resumed by appending',
    '{"op":"resume","id":N} as one line. Mark a task running with {"op":"run","id":N} and',
    'completed with {"op":"complete","id":N}. Refer to tasks as 1), 2), … and recognize',
    'task descriptions such as "after 2), do X". Record follow-up work for a later',
    'chunk as a new task (append {"op":"add","id":N,"content":"..."}) instead of leaving it',
    'only in prose, and complete tasks as the work lands.',
    '</section>',
    '</output>',
  ].join('\n');
}
