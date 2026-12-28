import type { PiBeforeLlmCallAppendMessage } from '@mavis/agent-core/pi-turn-runner';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

const MAX_READ_BYTES = 64 * 1024;

export const STEER_FILE_READ_CALL_TYPE = 'steer_file_read_call';
export const STEER_FILE_READ_RESULT_TYPE = 'steer_file_read_result';

/**
 * `@<path>` mentions in a steer: a quoted or bare token after `@` that carries a
 * path separator, a tilde or an extension. A bare `@plugin` mention is not a path.
 */
export function extractAtPathMentions(text: string): readonly string[] {
  const mentions: string[] = [];
  const seen = new Set<string>();
  const pattern = /(?:^|\s)@(?:"([^"\n]+)"|([^\s"']+))/gu;
  for (const match of text.matchAll(pattern)) {
    const raw = (match[1] ?? match[2] ?? '').trim();
    if (!raw) continue;
    const path = raw.replace(/[),.;:!?]+$/u, '');
    // A path mention has a file extension or an explicit path prefix; a scoped
    // package name like `@mavis/shared` is not a file path.
    if (!(/\.[A-Za-z0-9]+$/u.test(path) || /^(?:~|\.{1,2}\/|\/)/u.test(path))) continue;
    if (!path || seen.has(path)) continue;
    seen.add(path);
    mentions.push(path);
  }
  return mentions;
}

function resolveMention(path: string, workspaceDir: string, homeDir: string): string {
  if (path === '~') return homeDir;
  if (path.startsWith('~/')) return resolve(homeDir, path.slice(2));
  return isAbsolute(path) ? resolve(path) : resolve(workspaceDir, path);
}

function ptcReadResult(filePath: string, mention: string): string {
  try {
    const info = statSync(filePath);
    if (!info.isFile()) {
      return JSON.stringify({
        status: 'failed',
        isError: true,
        output: `${mention}: not a file`,
        data: { status: 'failed', exitCode: 1 },
        truncation: { truncated: false },
      });
    }
    const bytes = readFileSync(filePath);
    const truncated = bytes.byteLength > MAX_READ_BYTES;
    const output = bytes.subarray(0, MAX_READ_BYTES).toString('utf8');
    return JSON.stringify({
      status: 'complete',
      isError: false,
      output,
      data: { status: 'complete', exitCode: 0 },
      truncation: { truncated },
    });
  } catch (error) {
    return JSON.stringify({
      status: 'failed',
      isError: true,
      output: `${mention}: ${error instanceof Error ? error.message : String(error)}`,
      data: { status: 'failed', exitCode: 1 },
      truncation: { truncated: false },
    });
  }
}

/**
 * The hidden PTC read turns a steer carrying `@<path>` inserts before its user
 * turn, as a transaction: a PTC call turn and its system result turn per file.
 * They are inserted even though the assistant never initiated the PTC.
 */
export function steerFileReadTurns(input: {
  readonly text: string;
  readonly workspaceDir: string;
  readonly homeDir?: string;
  readonly timestamp: number;
}): readonly PiBeforeLlmCallAppendMessage[] {
  const mentions = extractAtPathMentions(input.text);
  if (mentions.length === 0) return [];
  const homeDir = input.homeDir ?? homedir();
  const turns: PiBeforeLlmCallAppendMessage[] = [];
  for (const mention of mentions) {
    const filePath = resolveMention(mention, input.workspaceDir, homeDir);
    const program = `return await tools.read({ path: ${JSON.stringify(mention)} })`;
    turns.push({
      role: 'custom',
      customType: STEER_FILE_READ_CALL_TYPE,
      content: `<section is="ptc">\n${program}\n</section>`,
      display: false,
      timestamp: input.timestamp,
    });
    turns.push({
      role: 'custom',
      customType: STEER_FILE_READ_RESULT_TYPE,
      content: ptcReadResult(filePath, mention),
      display: false,
      timestamp: input.timestamp,
    });
  }
  return turns;
}
