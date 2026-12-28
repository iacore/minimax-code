import { describe, expect, it } from 'vitest';

import { buildTaskQuiescenceTurn } from '../../../../src/tui/tasks/quiescence-turn.js';

describe('buildTaskQuiescenceTurn', () => {
  it('teaches the task log operations without listing any task', () => {
    const turn = buildTaskQuiescenceTurn('/data/session-1/tasks.jsonl');
    expect(turn).toContain('<output is="system-reminder">');
    expect(turn).toContain('<section is="session-tasks">');
    expect(turn).toContain('/data/session-1/tasks.jsonl');
    expect(turn).toContain('tools.session_tasks');
    expect(turn).toContain('{"op":"pause","id":N}');
    expect(turn).toContain('{"op":"resume","id":N}');
    expect(turn).toContain('1), 2)');
    expect(turn).toContain('after 2), do X');
  });
});
