import { describe, expect, it, vi } from 'vitest';

import { buildLocalCdTool } from '../../src/desktop/local-cd-tool.js';

function ctx() {
  return { sessionId: 's1', turnId: 't1' } as never;
}

describe('local cd tool', () => {
  it('resolves a relative path against the current workspace root', async () => {
    const changeCwd = vi.fn(async (input: { cwd: string }) => ({ cwd: input.cwd }));
    const tool = buildLocalCdTool({
      sessionAdapter: { changeCwd } as never,
      workspaceRoot: '/workspace',
    });

    const result = await tool.impl.execute(ctx(), { path: 'packages' } as never);

    expect(result.isError).toBeFalsy();
    expect(changeCwd).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', cwd: '/workspace/packages' }),
      undefined,
    );
  });

  it('surfaces a host rejection as a tool error without throwing', async () => {
    const tool = buildLocalCdTool({
      sessionAdapter: {
        changeCwd: async () => {
          throw new Error('Not a directory: /nope');
        },
      } as never,
      workspaceRoot: '/workspace',
    });

    const result = await tool.impl.execute(ctx(), { path: '/nope' } as never);

    expect(result.isError).toBe(true);
  });

  it('fails cleanly when the host cannot change the cwd', async () => {
    const tool = buildLocalCdTool({
      sessionAdapter: {} as never,
      workspaceRoot: '/workspace',
    });

    const result = await tool.impl.execute(ctx(), { path: '/nope' } as never);

    expect(result.isError).toBe(true);
  });
});