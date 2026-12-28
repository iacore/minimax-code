import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type TuiTaskStatus = 'static' | 'running' | 'paused' | 'completed';

export interface TuiTask {
  readonly id: number;
  readonly content: string;
  readonly status: TuiTaskStatus;
}

/**
 * One JSONL log line. The log is the durable task state: ids are allocated in
 * \`add\` entries and never reused, even after \`remove\`.
 */
export type TuiTaskLogEntry =
  | { readonly op: 'add'; readonly id: number; readonly content: string }
  | { readonly op: 'update'; readonly id: number; readonly content: string }
  | { readonly op: 'pause'; readonly id: number }
  | { readonly op: 'resume'; readonly id: number }
  | { readonly op: 'run'; readonly id: number }
  | { readonly op: 'complete'; readonly id: number }
  | { readonly op: 'reopen'; readonly id: number }
  | { readonly op: 'remove'; readonly id: number };

/** Recorded seam for the JSONL log; real runs use the data-dir file. */
export interface TuiTaskLogIo {
  readLog(): readonly string[];
  appendLog(line: string): void;
}

export interface TuiTaskStoreOptions {
  readonly io: TuiTaskLogIo;
}

const TASK_LOG_NAME = 'tasks.jsonl';

/**
 * Session-scoped task list. Numeric ids start at 1 and are never reused: the
 * highest id ever logged stays consumed. Operations append to the log first,
 * then update memory, so a crash between the two replays as the completed op.
 */
export class TuiTaskStore {
  private readonly tasks = new Map<number, TuiTask>();
  private nextId = 1;

  constructor(private readonly options: TuiTaskStoreOptions) {
    this.sync();
  }

  list(): readonly TuiTask[] {
    this.sync();
    return [...this.tasks.values()].sort((left, right) => left.id - right.id);
  }

  get(id: number): TuiTask | undefined {
    this.sync();
    return this.tasks.get(id);
  }

  add(content: string): TuiTask | undefined {
    this.sync();
    const text = content.trim();
    if (!text) return undefined;
    const task: TuiTask = { id: this.nextId, content: text, status: 'static' };
    this.log({ op: 'add', id: task.id, content: task.content });
    this.nextId += 1;
    this.tasks.set(task.id, task);
    return task;
  }

  update(id: number, content: string): TuiTask | undefined {
    this.sync();
    const text = content.trim();
    const task = this.tasks.get(id);
    if (!task || !text) return undefined;
    return this.apply({ op: 'update', id, content: text });
  }

  pause(id: number): TuiTask | undefined {
    this.sync();
    const task = this.tasks.get(id);
    if (!task || task.status !== 'static') return undefined;
    return this.apply({ op: 'pause', id });
  }

  resume(id: number): TuiTask | undefined {
    this.sync();
    const task = this.tasks.get(id);
    if (!task || task.status !== 'paused') return undefined;
    return this.apply({ op: 'resume', id });
  }

  run(id: number): TuiTask | undefined {
    this.sync();
    const task = this.tasks.get(id);
    if (!task || (task.status !== 'static' && task.status !== 'paused')) return undefined;
    return this.apply({ op: 'run', id });
  }

  complete(id: number): TuiTask | undefined {
    this.sync();
    const task = this.tasks.get(id);
    if (!task) return undefined;
    return this.apply({ op: 'complete', id });
  }

  /** Reopens a completed task back to ready (static). */
  reopen(id: number): TuiTask | undefined {
    this.sync();
    const task = this.tasks.get(id);
    if (!task || task.status !== 'completed') return undefined;
    return this.apply({ op: 'reopen', id });
  }

  /** The first ready task: static (ready) or running. The loop works these in order. */
  readyTasks(): readonly TuiTask[] {
    return this.list().filter((task) => task.status === 'static' || task.status === 'running');
  }

  remove(id: number): TuiTask | undefined {
    this.sync();
    const task = this.tasks.get(id);
    if (!task) return undefined;
    this.log({ op: 'remove', id });
    this.tasks.delete(id);
    return task;
  }

  /** True when some task is neither paused nor completed. */
  hasNonPaused(): boolean {
    return this.readyTasks().length > 0;
  }

  /** Newest task; Alt+Up pops it back into the Composer when no steer is waiting. */
  popLatest(): TuiTask | undefined {
    const latest = this.list().at(-1);
    return latest ? this.remove(latest.id) : undefined;
  }

  private apply(entry: TuiTaskLogEntry): TuiTask | undefined {
    const current = this.tasks.get(entry.id);
    if (!current) return undefined;
    const next = applyEntry(current, entry);
    if (!next) return undefined;
    this.log(entry);
    this.tasks.set(next.id, next);
    return next;
  }

  private log(entry: TuiTaskLogEntry): void {
    this.options.io.appendLog(JSON.stringify(entry));
  }

  /** Rebuild from the append-only log so an agent edit is observed immediately. */
  private sync(): void {
    this.tasks.clear();
    this.nextId = 1;
    for (const line of this.options.io.readLog()) {
      const entry = parseEntry(line);
      if (!entry) continue;
      this.replayEntry(entry);
    }
  }

  private replayEntry(entry: TuiTaskLogEntry): void {
    if (entry.op === 'add') {
      if (entry.id >= this.nextId) this.nextId = entry.id + 1;
      if (entry.id > 0 && entry.content) {
        this.tasks.set(entry.id, { id: entry.id, content: entry.content, status: 'static' });
      }
      return;
    }
    const current = this.tasks.get(entry.id);
    if (!current) return;
    if (entry.op === 'remove') {
      this.tasks.delete(entry.id);
      return;
    }
    const next = applyEntry(current, entry);
    if (next) this.tasks.set(next.id, next);
  }
}

function applyEntry(task: TuiTask, entry: TuiTaskLogEntry): TuiTask | undefined {
  switch (entry.op) {
    case 'update':
      return entry.content ? { ...task, content: entry.content } : undefined;
    case 'pause':
      return task.status === 'static' ? { ...task, status: 'paused' } : undefined;
    case 'resume':
      return task.status === 'paused' ? { ...task, status: 'static' } : undefined;
    case 'run':
      return task.status === 'static' || task.status === 'paused'
        ? { ...task, status: 'running' }
        : undefined;
    case 'complete':
      return { ...task, status: 'completed' };
    case 'reopen':
      return task.status === 'completed' ? { ...task, status: 'static' } : undefined;
    default:
      return undefined;
  }
}

function parseEntry(line: string): TuiTaskLogEntry | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    if (!value || typeof value !== 'object') return undefined;
    const entry = value as Record<string, unknown>;
    const id = entry['id'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return undefined;
    switch (entry['op']) {
      case 'add':
      case 'update':
        return typeof entry['content'] === 'string' && entry['content']
          ? { op: entry['op'], id, content: entry['content'] }
          : undefined;
      case 'pause':
      case 'resume':
      case 'run':
      case 'complete':
      case 'reopen':
      case 'remove':
        return { op: entry['op'], id };
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

/** In-memory log for tests and for sessions without a data dir. */
export function createInMemoryTuiTaskLog(): TuiTaskLogIo & { readonly lines: readonly string[] } {
  const lines: string[] = [];
  return {
    lines,
    readLog: () => [...lines],
    appendLog: (line) => {
      lines.push(line);
    },
  };
}

/** Absolute path of a Session's JSONL task log (also taught to the agent). */
export function tuiTaskLogPath(directory: string, sessionId: string): string {
  return join(directory, sessionId, TASK_LOG_NAME);
}

/** File-backed JSONL log beside the session's other TUI state. */
export function createFileTuiTaskLog(directory: string, sessionId: string): TuiTaskLogIo {
  const path = tuiTaskLogPath(directory, sessionId);
  return {
    readLog: () => {
      try {
        return existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
      } catch {
        return [];
      }
    },
    appendLog: (line) => {
      mkdirSync(join(directory, sessionId), { recursive: true });
      appendFileSync(path, line.endsWith('\n') ? line : line + '\n', 'utf8');
    },
  };
}

