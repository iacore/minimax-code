/**
 * A helper verifier launched from the coordinator's main conversation always
 * runs in the background, even when the call asks for the foreground.
 */

import { describe, expect, it } from 'vitest';

import { LocalTaskTool } from '../../src/desktop/local-task.js';
import type {
  LocalRuntimeToolContext,
  LocalTaskAdapter,
  LocalTaskRunResult,
} from '../../src/desktop/types.js';

const BASE_CTX: LocalRuntimeToolContext = {
  sessionId: 'sess-1',
  turnId: 'turn-1',
  toolCallId: 'call-1',
  agentName: 'bunny',
  canConsumeBackgroundTaskOutput: true,
};

function adapterThatRecords(calls: string[]): LocalTaskAdapter {
  return {
    async startBackground() {
      calls.push('background');
      return { status: 'started', taskId: 'task-1' };
    },
    async runForeground(): Promise<LocalTaskRunResult> {
      calls.push('foreground');
      return { status: 'succeeded', text: 'done', details: {} } as LocalTaskRunResult;
    },
  };
}

function run(ctx: LocalRuntimeToolContext, agentName: string, runInBackground: boolean) {
  const calls: string[] = [];
  const tool = new LocalTaskTool(adapterThatRecords(calls));
  return tool
    .execute(ctx, { agent_name: agentName, description: 'verify', prompt: 'check', run_in_background: runInBackground })
    .then(() => calls);
}

describe('verifier subagent background launch', () => {
  it('forces background for a coordinator-launched verifier even with run_in_background=false', async () => {
    const ctx: LocalRuntimeToolContext = { ...BASE_CTX, coordination: { role: 'coordinator' } };
    expect(await run(ctx, 'verifier', false)).toEqual(['background']);
  });

  it('keeps the foreground for a non-coordinator caller', async () => {
    expect(await run(BASE_CTX, 'verifier', false)).toEqual(['foreground']);
  });

  it('falls back to the foreground when background output is unavailable', async () => {
    const ctx: LocalRuntimeToolContext = {
      ...BASE_CTX,
      coordination: { role: 'coordinator' },
      canConsumeBackgroundTaskOutput: false,
    };
    expect(await run(ctx, 'verifier', false)).toEqual(['foreground']);
  });

  it('does not force background for other agents', async () => {
    const ctx: LocalRuntimeToolContext = { ...BASE_CTX, coordination: { role: 'coordinator' } };
    expect(await run(ctx, 'worker', false)).toEqual(['foreground']);
  });
});
