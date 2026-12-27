import { describe, expect, it } from 'vitest';
import { Type } from '@sinclair/typebox';
import { defineRuntimeTool, type RuntimeTool } from '@mavis/agent-core/tools';

import { HARNESS_STATE_TOOL_NAMES } from '../../runner/policy/local-turn-tool-ptc-policy.js';
import { resolvedTurnCatalog } from './ptc-turn-catalog.js';

function tool(name: string): RuntimeTool {
  return defineRuntimeTool({
    name,
    description: name,
    schema: Type.Object({}),
    execute: async () => ({
      tool_name: name,
      text: name,
      content: [{ type: 'text' as const, text: name }],
    }),
  });
}

describe('resolvedTurnCatalog PTC tool split', () => {
  it('keeps harness state tools in the API tools JSON and out of the PTC child list', () => {
    const names = [
      'task',
      'task_append',
      'task_query',
      'task_output',
      'task_stop',
      'todowrite',
      'cd',
      'ask_user',
      'create_goal',
      'get_goal',
      'update_goal',
      'read',
      'bash',
      'website_deploy',
      'advisor',
      'skill',
      'code_review',
    ];
    const tools = names.map(tool);
    const catalog = resolvedTurnCatalog(tools, true, {
      trustedNativeTools: tools,
      input: { sessionId: 'session-1' },
      coordinator: false,
      rules: undefined,
      gates: { isSaveScriptAllowedByTurn: () => false },
    });
    const topLevel = catalog.tools.map((entry) => entry.def.name);
    const children = catalog.childTools.map((entry) => entry.def.name);

    expect(topLevel).toContain('run_code');
    for (const name of [
      'task',
      'task_append',
      'todowrite',
      'cd',
      'ask_user',
      'create_goal',
      'get_goal',
      'update_goal',
    ]) {
      expect(HARNESS_STATE_TOOL_NAMES.has(name)).toBe(true);
      expect(topLevel).toContain(name);
      expect(children).not.toContain(name);
    }
    for (const name of [
      'read',
      'bash',
      'website_deploy',
      'advisor',
      'skill',
      'code_review',
      'task_query',
      'task_output',
      'task_stop',
    ]) {
      expect(HARNESS_STATE_TOOL_NAMES.has(name)).toBe(false);
      expect(topLevel).not.toContain(name);
      expect(children).toContain(name);
    }
  });
});
