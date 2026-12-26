import { isAbsolute, resolve } from 'node:path';

import { defineRuntimeTool, type ToolResult } from '@mavis/agent-core/tools';
import { Type } from '@sinclair/typebox';

import type {
  LocalMavisSessionAdapter,
  LocalRuntimeTool,
  LocalRuntimeToolContext,
} from './types.js';

export const CdToolDef = {
  name: 'cd',
  label: 'Change working directory',
  description:
    "Change this Session's working directory (cwd). Call it eagerly: the moment the user " +
    'points at another directory, or the work clearly lives outside the current cwd, move ' +
    'the Session there instead of carrying the task on absolute paths. ' +
    'The Session cwd changes immediately; the tools of the current Turn keep the cwd they ' +
    'started with, so keep absolute paths for the rest of this Turn and use plain relative ' +
    'paths from the next Turn on. The user can do the same with /cd.',
  schema: Type.Object({
    path: Type.String({
      description: 'Absolute path of an existing directory, or relative to the current cwd.',
    }),
  }),
} as const;

export function buildLocalCdTool(deps: {
  sessionAdapter: LocalMavisSessionAdapter;
  workspaceRoot: string;
}): LocalRuntimeTool {
  return defineRuntimeTool<typeof CdToolDef.schema, LocalRuntimeToolContext>({
    ...CdToolDef,
    execute: async (ctx, input, signal): Promise<ToolResult> => {
      if (!ctx.sessionId) {
        return failure('CD_NO_CALLER', 'cd moves a Session cwd; no caller Session is running.');
      }
      if (!deps.sessionAdapter.changeCwd) {
        return failure('CD_UNSUPPORTED_HOST', 'This host cannot change the Session cwd.');
      }
      const requested = input.path.trim();
      if (!requested) return failure('CD_EMPTY_PATH', 'Give the directory to move to.');
      const target = isAbsolute(requested)
        ? requested
        : resolve(deps.workspaceRoot, requested);
      try {
        const changed = await deps.sessionAdapter.changeCwd(
          { sessionId: ctx.sessionId, cwd: target },
          signal,
        );
        return ok(changed.cwd);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return failure('CD_REJECTED', message);
      }
    },
  });
}

function ok(cwd: string): ToolResult {
  const body = { ok: true, cwd };
  const text = JSON.stringify(body);
  return {
    tool_name: CdToolDef.name,
    text,
    content: [{ type: 'text', text }],
    details: body,
    // PTC keeps only the outcome; the cwd rides the text for the next turn.
    programmatic: { data: body },
  };
}

function failure(code: string, message: string): ToolResult {
  const text = JSON.stringify({ ok: false, command: 'cd', error: { code, message } });
  return {
    tool_name: CdToolDef.name,
    text,
    content: [{ type: 'text', text }],
    isError: true,
    details: { ok: false, errorCode: code },
    programmatic: { data: { ok: false } },
  };
}