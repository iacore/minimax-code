import { describe, expect, it, vi } from 'vitest';

import { stripAnsi } from '../../../../src/tui/rendering/text.js';
import { TuiTaskManagerPanel } from '../../../../src/tui/tasks/panel.js';
import { createInMemoryTuiTaskLog, TuiTaskStore } from '../../../../src/tui/tasks/store.js';

function harness() {
  const store = new TuiTaskStore({ io: createInMemoryTuiTaskLog() });
  const onAction = vi.fn();
  const onCancel = vi.fn();
  const requestRender = vi.fn();
  const panel = new TuiTaskManagerPanel({
    tasks: () => store.list(),
    onAction,
    requestRender,
    onCancel,
  });
  return { store, panel, onAction, onCancel, requestRender };
}

describe('TuiTaskManagerPanel', () => {
  it('lists numbered tasks with their status and management hints', () => {
    const { store, panel } = harness();
    store.add('first task');
    store.add('second task');
    const rendered = stripAnsi(panel.render(80).join('\n'));
    expect(rendered).toContain('1) first task');
    expect(rendered).toContain('2) second task');
    expect(rendered).toContain('p pause/resume');
    expect(rendered).toContain('e edit');
  });

  it('pauses, resumes, runs, completes, removes, and edits through keys', () => {
    const { store, panel, onAction, onCancel } = harness();
    const first = store.add('first')!;
    store.add('second');

    panel.handleInput('p');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'pause', id: first.id });
    store.pause(first.id);
    panel.handleInput('p');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'resume', id: first.id });
    panel.handleInput('r');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'run', id: first.id });
    panel.handleInput('c');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'complete', id: first.id });
    panel.handleInput('x');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'remove', id: first.id });
    panel.handleInput('e');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'edit', id: first.id });
    expect(onCancel).not.toHaveBeenCalled();
    panel.handleInput('\x1b');
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('moves the selection with arrows and keeps it in range after removal', () => {
    const { store, panel, onAction } = harness();
    const first = store.add('first')!;
    store.add('second');
    store.add('third');

    panel.handleInput('\x1b[B');
    panel.handleInput('\x1b[B');
    panel.handleInput('x');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'remove', id: 3 });
    store.remove(3);
    panel.handleInput('x');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'remove', id: 2 });
    store.remove(2);
    panel.handleInput('x');
    expect(onAction).toHaveBeenLastCalledWith({ kind: 'remove', id: first.id });
  });
});
