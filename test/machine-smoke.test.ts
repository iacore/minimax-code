/**
 * `bun run smoke`: quick sanity checks of this OS and machine, run by
 * `bun test`. They answer one question — can this machine run mcode at all —
 * so they stay fast, touch only the machine (not the repository's sources),
 * and skip (never fail) a tool that is simply not installed.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';

const toolAvailable = (command: string, args: readonly string[] = ['--version']): boolean => {
  const result = Bun.spawnSync([command, ...args], { stdout: 'ignore', stderr: 'ignore' });
  return result.exitCode === 0;
};

describe('machine smoke', () => {
  test('runs on a supported platform and architecture', () => {
    expect(['linux', 'darwin', 'win32']).toContain(process.platform);
    expect(['x64', 'arm64']).toContain(process.arch);
    expect(Bun.version.length).toBeGreaterThan(0);
  });

  test('the bun executable matches the running runtime', () => {
    const result = Bun.spawnSync(['bun', '--version'], { stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).toBe(0);
    expect(new TextDecoder().decode(result.stdout).trim()).toBe(Bun.version);
  });

  test('bun:sqlite opens an in-memory database', () => {
    const db = new Database(':memory:');
    try {
      db.run('CREATE TABLE t (x INTEGER)');
      db.run('INSERT INTO t VALUES (42)');
      const row = db.query('SELECT x FROM t').get() as { x: number } | null;
      expect(row?.x).toBe(42);
    } finally {
      db.close();
    }
  });

  test('child processes spawn and report output', () => {
    const shell = process.platform === 'win32' ? 'cmd' : 'sh';
    const args = process.platform === 'win32' ? ['/c', 'echo ok'] : ['-c', 'echo ok'];
    const result = Bun.spawnSync([shell, ...args], { stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).toBe(0);
    expect(new TextDecoder().decode(result.stdout).trim()).toBe('ok');
  });

  test('the temp directory and home directory are usable', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mcode-smoke-'));
    try {
      const file = path.join(dir, 'probe.txt');
      writeFileSync(file, 'ok');
      expect(statSync(file).size).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(statSync(homedir()).isDirectory()).toBe(true);
  });

  test('the working directory is the repository checkout', () => {
    expect(statSync(process.cwd()).isDirectory()).toBe(true);
    expect(statSync(path.join(process.cwd(), 'package.json')).isFile()).toBe(true);
  });

  test.skipIf(!toolAvailable('git'))('git is available', () => {
    expect(toolAvailable('git')).toBe(true);
  });

  test.skipIf(!toolAvailable('lean'))('lean elaborates a trivial file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mcode-lean-smoke-'));
    try {
      const file = path.join(dir, 'Smoke.lean');
      writeFileSync(file, 'theorem smoke : 1 + 1 = 2 := by decide\n');
      const result = Bun.spawnSync(['lean', file], { stdout: 'pipe', stderr: 'pipe' });
      expect(result.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
