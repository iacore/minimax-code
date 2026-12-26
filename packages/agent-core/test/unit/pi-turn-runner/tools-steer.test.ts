import { describe, expect, it, vi } from 'vitest';

import { newRuntimeTool } from '../../../src/pi-turn-runner/tools.js';

function boundTool(name: string, execute: (...args: any[]) => Promise<any>) {
  return {
    def: { name, label: name, description: 'test tool', schema: {}, interruptOnSteer: true },
    impl: { execute },
  } as any;
}

function steering(pending: () => boolean, wake: AbortController) {
  return { pending, changed: () => wake.signal };
}

function textOf(result: { content?: Array<{ type: string; text?: string }> }): string {
  return (result.content ?? [])
    .map((part) => (part.type === 'text' ? (part.text ?? '') : ''))
    .join('');
}

describe('interruptOnSteer tool wrapper', () => {
  it('does not launch the tool when user steering is already pending', async () => {
    const wake = new AbortController();
    const execute = vi.fn(async () => ({ tool_name: 'run_code', text: 'ran', content: [] }));
    const tool = newRuntimeTool(
      boundTool('run_code', execute),
      { sessionId: 's1', turnId: 't1', userSteering: steering(() => true, wake) },
    );
    const result = await tool.execute('tc1', {}, undefined);
    expect(execute).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('interrupted');
  });

  it('interrupts a running tool when steering arrives, even if the tool ignores abort', async () => {
    const wake = new AbortController();
    let pending = false;
    let finish!: (value: unknown) => void;
    const work = new Promise((resolve) => {
      finish = resolve;
    });
    const execute = vi.fn(() => work);
    const tool = newRuntimeTool(
      boundTool('run_code', execute),
      { sessionId: 's1', turnId: 't1', userSteering: steering(() => pending, wake) },
    );
    const running = tool.execute('tc1', {}, undefined);
    await Promise.resolve();
    expect(execute).toHaveBeenCalledTimes(1);
    pending = true;
    wake.abort();
    const result = await running;
    expect(textOf(result)).toContain('interrupted');
    finish({ tool_name: 'run_code', text: 'late', content: [] });
  });

  it('returns the tool result normally without steering', async () => {
    const wake = new AbortController();
    const execute = vi.fn(async () => ({
      tool_name: 'run_code',
      text: 'ok',
      content: [{ type: 'text', text: 'ok' }],
    }));
    const tool = newRuntimeTool(
      boundTool('run_code', execute),
      { sessionId: 's1', turnId: 't1', userSteering: steering(() => false, wake) },
    );
    const result = await tool.execute('tc1', {}, undefined);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(textOf(result)).toBe('ok');
  });
});
