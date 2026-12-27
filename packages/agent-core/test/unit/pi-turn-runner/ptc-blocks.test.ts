import { describe, expect, it } from 'vitest';

import { thinkPtcToolCalls } from '../../../src/pi-turn-runner/ptc-blocks.js';

function message(blocks: Array<Record<string, unknown>>) {
  return { content: blocks } as never;
}

describe('thinkPtcToolCalls', () => {
  it('parses a title on the fence line into the run_code description', () => {
    const calls = thinkPtcToolCalls(
      message([
        {
          type: 'thinking',
          thinking:
            'plan\n```ptc title="Query host name & current user"\nreturn await tools.bash({ command: "hostname; id" })\n```',
        },
      ]),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.name).toBe('run_code');
    expect(calls[0]!.arguments).toMatchObject({
      code: 'return await tools.bash({ command: "hostname; id" })\n',
      description: 'Query host name & current user',
    });
  });

  it('leaves the description empty when a PTC block has no title', () => {
    const calls = thinkPtcToolCalls(message([{ type: 'text', text: '```ptc\nreturn 1\n```' }]));
    expect(calls[0]!.arguments).toEqual({ code: 'return 1\n' });
  });

  it('reads timeout_ms before the fence and single-quoted titles', () => {
    const calls = thinkPtcToolCalls(
      message([{ type: 'text', text: "timeout_ms=600000\n```ptc title='Long job'\nreturn 2\n```" }]),
    );
    expect(calls[0]!.arguments).toEqual({
      code: 'return 2\n',
      description: 'Long job',
      timeout_ms: 600000,
    });
  });
});
