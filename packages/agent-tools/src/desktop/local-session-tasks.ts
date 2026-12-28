import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { bindTool, type ToolImpl, type ToolResult } from '@mavis/agent-core/tools';

import { LocalSessionTasksToolDef, type LocalSessionTasksToolInput } from './builtin-defs.js';
import { desktopToolFailure, desktopToolOk } from './desktop-tool-result.js';
import type { LocalRuntimeToolContext } from './types.js';

export type LocalSessionTaskStatus = 'static' | 'running' | 'paused' | 'completed';

export interface LocalSessionTask {
  readonly id: number;
  readonly content: string;
  readonly status: LocalSessionTaskStatus;
}

export type LocalSessionTaskEntry =
  | { readonly op: 'add'; readonly id: number; readonly content: string }
  | { readonly op: 'update'; readonly id: number; readonly content: string }
  | { readonly op: 'pause'; readonly id: number }
  | { readonly op: 'resume'; readonly id: number }
  | { readonly op: 'run'; readonly id: number }
  | { readonly op: 'complete'; readonly id: number }
  | { readonly op: 'reopen'; readonly id: number }
  | { readonly op: 'remove'; readonly id: number };

const TASK_LOG_NAME = 'tasks.jsonl';

@bindTool(LocalSessionTasksToolDef)
export class LocalSessionTasksTool implements ToolImpl<
  typeof LocalSessionTasksToolDef.schema,
  LocalRuntimeToolContext
> {
  async execute(
    ctx: LocalRuntimeToolContext,
    input: LocalSessionTasksToolInput,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    if (signal?.aborted) throw new Error('Operation aborted');
    const path = sessionTaskLogPath(ctx);
    if (!path) {
      return desktopToolFailure(
        LocalSessionTasksToolDef.name,
        'INTERNAL',
        'The session task log is unavailable in this host.',
      );
    }

    const read = readTaskLog(path);
    const tasks = [...read.tasks.values()].sort((left, right) => left.id - right.id);
    if (input.action === 'list') {
      return taskResult('list', tasks);
    }

    const content = input.content?.trim();
    if (input.action === 'add') {
      if (!content) {
        return desktopToolFailure(LocalSessionTasksToolDef.name, 'INVALID_ARGUMENT', 'content is required for add.');
      }
      const task: LocalSessionTask = { id: read.nextId, content, status: 'static' };
      appendTaskEntry(path, { op: 'add', id: task.id, content: task.content });
      const next = [...tasks, task];
      return taskResult('add', next, task);
    }

    const id = input.id;
    if (id === undefined) {
      return desktopToolFailure(
        LocalSessionTasksToolDef.name,
        'INVALID_ARGUMENT',
        `id is required for ${input.action}.`,
      );
    }
    const current = read.tasks.get(id);
    if (!current) {
      return desktopToolFailure(LocalSessionTasksToolDef.name, 'NOT_FOUND', `Task ${id} does not exist.`);
    }

    let entry: LocalSessionTaskEntry;
    if (input.action === 'update') {
      if (!content) {
        return desktopToolFailure(
          LocalSessionTasksToolDef.name,
          'INVALID_ARGUMENT',
          'content is required for update.',
        );
      }
      entry = { op: 'update', id, content };
    } else {
      const invalid = invalidTransition(current, input.action);
      if (invalid) {
        return desktopToolFailure(LocalSessionTasksToolDef.name, 'CONFLICT', invalid);
      }
      entry = { op: input.action, id };
    }
    if (entry.op === 'remove') {
      appendTaskEntry(path, entry);
      return taskResult('remove', tasks.filter((task) => task.id !== id), current);
    }
    const nextTask = applyTaskEntry(current, entry);
    appendTaskEntry(path, entry);
    return taskResult(
      input.action,
      tasks.map((task) => (task.id === id ? nextTask! : task)),
      nextTask,
    );
  }
}

function taskResult(
  action: LocalSessionTasksToolInput['action'],
  tasks: readonly LocalSessionTask[],
  task?: LocalSessionTask,
): ToolResult {
  return desktopToolOk(LocalSessionTasksToolDef.name, {
    action,
    tasks: tasks.map((item) => ({ id: item.id, content: item.content, status: item.status })),
    ...(task ? { task: { id: task.id, content: task.content, status: task.status } } : {}),
    total: tasks.length,
  });
}

function invalidTransition(
  task: LocalSessionTask,
  action: Exclude<LocalSessionTasksToolInput['action'], 'list' | 'add' | 'update'>,
): string | undefined {
  switch (action) {
    case 'pause':
      return task.status === 'static' ? undefined : `Task ${task.id} is ${task.status}, not ready.`;
    case 'resume':
      return task.status === 'paused' ? undefined : `Task ${task.id} is not paused.`;
    case 'run':
      return task.status === 'static' || task.status === 'paused'
        ? undefined
        : `Task ${task.id} is ${task.status} and cannot run.`;
    case 'complete':
      return undefined;
    case 'reopen':
      return task.status === 'completed' ? undefined : `Task ${task.id} is not completed.`;
    case 'remove':
      return undefined;
  }
}

function sessionTaskLogPath(ctx: LocalRuntimeToolContext): string | undefined {
  if (!ctx.dataDir || !ctx.sessionId) return undefined;
  return join(ctx.dataDir, ctx.sessionId, TASK_LOG_NAME);
}

function readTaskLog(path: string): {
  readonly tasks: Map<number, LocalSessionTask>;
  readonly nextId: number;
} {
  const tasks = new Map<number, LocalSessionTask>();
  let nextId = 1;
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
  for (const line of lines) {
    const entry = parseTaskEntry(line);
    if (!entry) continue;
    if (entry.op === 'add') {
      if (entry.id >= nextId) nextId = entry.id + 1;
      if (entry.id > 0 && entry.content) {
        tasks.set(entry.id, { id: entry.id, content: entry.content, status: 'static' });
      }
      continue;
    }
    const current = tasks.get(entry.id);
    if (!current) continue;
    if (entry.op === 'remove') {
      tasks.delete(entry.id);
      continue;
    }
    const next = applyTaskEntry(current, entry);
    if (next) tasks.set(next.id, next);
  }
  return { tasks, nextId };
}

function applyTaskEntry(
  task: LocalSessionTask,
  entry: LocalSessionTaskEntry,
): LocalSessionTask | undefined {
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

function parseTaskEntry(line: string): LocalSessionTaskEntry | undefined {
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

function appendTaskEntry(path: string, entry: LocalSessionTaskEntry): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(entry) + '\n', 'utf8');
}
