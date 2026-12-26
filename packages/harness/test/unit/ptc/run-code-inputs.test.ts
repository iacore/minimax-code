/**
 * run_code inputs: named JSON values from the call reach the guest as the
 * frozen read-only `inputs` global (default {}), so multi-line strings and
 * scripts need no escaping inside the program.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const WORKER = fileURLToPath(new URL('../../../src/agent-host/runner/ptc/bun-worker.ts', import.meta.url));

interface GuestMessage {
  type: string;
  valueJson?: string;
  error?: { code: string; message: string };
}

function runGuest(code: string, inputsJson?: string): Promise<GuestMessage[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.BUN_BIN ?? 'bun', [WORKER], { stdio: ['pipe', 'pipe', 'pipe'] });
    const messages: GuestMessage[] = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`guest did not finish: ${JSON.stringify(messages)}`));
    }, 20_000);
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line) as GuestMessage;
      messages.push(message);
      if (message.type === 'ready') {
        child.stdin!.write(
          JSON.stringify({
            type: 'start',
            code,
            ...(inputsJson ? { inputsJson } : {}),
            toolNames: [],
            limits: {
              maxHeapBytes: 64 * 1024 * 1024,
              maxComputeMs: 60_000,
              maxToolCalls: 100,
              maxConsoleBytes: 16 * 1024,
              maxBridgeMessageBytes: 1024 * 1024,
            },
          }) + '\n',
        );
      }
      if (message.type === 'completed' || message.type === 'failed') {
        clearTimeout(timer);
        child.kill();
        resolve(messages);
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

describe('run_code inputs global', () => {
  it('exposes named JSON values to the program', async () => {
    const messages = await runGuest('return inputs.doc', JSON.stringify({ doc: 'hello' }));
    const completed = messages.find((message) => message.type === 'completed');
    expect(completed?.valueJson).toBe('"hello"');
  });

  it('defaults to an empty frozen object', async () => {
    const messages = await runGuest('return [Object.keys(inputs).length, Object.isFrozen(inputs)]');
    const completed = messages.find((message) => message.type === 'completed');
    expect(completed?.valueJson).toBe('[0,true]');
  });

  it('keeps nested values readable without escaping', async () => {
    const messages = await runGuest(
      'return inputs.args.old_string',
      JSON.stringify({ args: { old_string: 'a\nb' } }),
    );
    const completed = messages.find((message) => message.type === 'completed');
    expect(completed?.valueJson).toBe('"a\\nb"');
  });
});
