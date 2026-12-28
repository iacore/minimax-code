import { matchesKey } from '../engine/public.js';
import type { Component, Focusable } from '../rendering/component.js';
import { truncateToWidth } from '../rendering/text.js';
import { sanitizeTerminalText } from '../rendering/terminal-text.js';
import { renderTuiActionHint, tuiChalk as chalk, tuiColors as colors } from '../theme/runtime.js';
import type { TuiTask } from './store.js';

export type TuiTaskManagerAction =
  | { readonly kind: 'pause'; readonly id: number }
  | { readonly kind: 'resume'; readonly id: number }
  | { readonly kind: 'run'; readonly id: number }
  | { readonly kind: 'complete'; readonly id: number }
  | { readonly kind: 'reopen'; readonly id: number }
  | { readonly kind: 'remove'; readonly id: number }
  | { readonly kind: 'edit'; readonly id: number };

export interface TuiTaskManagerPanelOptions {
  /** Current session tasks, newest last; re-read on every render. */
  readonly tasks: () => readonly TuiTask[];
  readonly onAction: (action: TuiTaskManagerAction) => void;
  readonly requestRender: () => void;
  readonly onCancel: () => void;
}

const STATUS_LABEL: Record<TuiTask['status'], string> = {
  static: 'ready',
  running: 'running',
  paused: 'paused',
  completed: 'done',
};

/**
 * Full-management screen for the session's numbered tasks: list, pause/resume,
 * run, complete, remove, and edit (edit moves the content back to the Composer).
 */
export class TuiTaskManagerPanel implements Component, Focusable {
  readonly id = 'session-tasks';
  focused = false;
  private selectedIndex = 0;

  get layoutRoot(): Component {
    return this;
  }

  constructor(private readonly options: TuiTaskManagerPanelOptions) {}

  handleInput(data: string): void {
    const tasks = this.options.tasks();
    if (tasks.length === 0) this.selectedIndex = 0;
    else this.selectedIndex = Math.min(this.selectedIndex, tasks.length - 1);
    const selected = tasks[this.selectedIndex];

    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) {
      this.options.onCancel();
    } else if (matchesKey(data, 'up')) {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
    } else if (matchesKey(data, 'down') && selected) {
      this.selectedIndex = Math.min(tasks.length - 1, this.selectedIndex + 1);
    } else if (selected) {
      if (matchesKey(data, 'p')) {
        this.options.onAction({
          kind: selected.status === 'paused' ? 'resume' : 'pause',
          id: selected.id,
        });
      } else if (matchesKey(data, 'r')) {
        this.options.onAction({ kind: 'run', id: selected.id });
      } else if (matchesKey(data, 'c')) {
        // c toggles: a done task goes back to ready, any other task is marked done.
        this.options.onAction({
          kind: selected.status === 'completed' ? 'reopen' : 'complete',
          id: selected.id,
        });
      } else if (matchesKey(data, 'x') || matchesKey(data, 'd')) {
        this.options.onAction({ kind: 'remove', id: selected.id });
      } else if (matchesKey(data, 'e')) {
        this.options.onAction({ kind: 'edit', id: selected.id });
      }
    }
    this.options.requestRender();
  }

  render(width: number): string[] {
    const tasks = this.options.tasks();
    const safeWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
    if (safeWidth < 4) return [];
    const header =
      tasks.length === 0
        ? chalk.bold.hex(colors.text)('Tasks · none')
        : chalk.bold.hex(colors.text)(
            `Tasks · ${tasks.length} · reference them as 1) 2) …`,
          );
    const rows = tasks.map((task, index) => {
      const marker = index === this.selectedIndex ? chalk.hex(colors.accent)('›') : ' ';
      const status =
        task.status === 'running'
          ? chalk.hex(colors.accent)(STATUS_LABEL[task.status])
          : task.status === 'paused'
            ? chalk.hex(colors.warning)(STATUS_LABEL[task.status])
            : task.status === 'completed'
              ? chalk.hex(colors.success)(STATUS_LABEL[task.status])
              : chalk.hex(colors.muted)(STATUS_LABEL[task.status]);
      return truncateToWidth(
        `${marker} ${task.id}) ${sanitizeTerminalText(task.content)} · ${status}`,
        safeWidth,
        chalk.hex(colors.muted)('…'),
      );
    });
    return [
      header,
      ...(rows.length > 0 ? rows : [chalk.hex(colors.muted)('  Alt+Enter adds a task')]),
      '',
      renderTuiActionHint(
        '↑↓ select · p pause/resume · r run · c complete/ready · x remove · e edit · Esc close',
      ),
    ];
  }

  invalidate(): void {}
}
