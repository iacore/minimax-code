import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  extractAtPathMentions,
  steerFileReadTurns,
  STEER_FILE_READ_CALL_TYPE,
  STEER_FILE_READ_RESULT_TYPE,
} from './steer-file-reads.js';

describe('steer @path PTC read turns', () => {
  it('extracts @path mentions but not bare @plugin mentions', () => {
    expect(extractAtPathMentions('look at @src/a.ts and @"docs/my file.md", please')).toEqual([
      'src/a.ts',
      'docs/my file.md',
    ]);
    expect(extractAtPathMentions('use @mavis/shared and @plugin')).toEqual([]);
  });

  it('inserts a PTC call turn and its system result turn before the user turn, as a transaction', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'steer-read-'));
    try {
      await writeFile(join(workspaceDir, 'note.txt'), 'hello from note');
      const turns = steerFileReadTurns({
        text: 'summarize @note.txt',
        workspaceDir,
        timestamp: 123,
      });
      expect(turns).toHaveLength(2);
      expect(turns[0]).toMatchObject({
        role: 'custom',
        customType: STEER_FILE_READ_CALL_TYPE,
        display: false,
        timestamp: 123,
      });
      expect(String(turns[0]?.content)).toContain('<section is="ptc">');
      expect(String(turns[0]?.content)).toContain('tools.read');
      expect(turns[1]).toMatchObject({
        role: 'custom',
        customType: STEER_FILE_READ_RESULT_TYPE,
        display: false,
        timestamp: 123,
      });
      const result = JSON.parse(String(turns[1]?.content));
      expect(result).toMatchObject({ status: 'complete', isError: false, output: 'hello from note' });
    } finally {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });

  it('reports a missing file as an error result and adds nothing without a mention', async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), 'steer-read-'));
    try {
      const missing = steerFileReadTurns({
        text: 'read @nope.txt',
        workspaceDir,
        timestamp: 1,
      });
      expect(missing).toHaveLength(2);
      expect(JSON.parse(String(missing[1]?.content))).toMatchObject({ status: 'failed', isError: true });
      expect(steerFileReadTurns({ text: 'plain steer', workspaceDir, timestamp: 1 })).toEqual([]);
    } finally {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });
});
