/**
 * `check:lean` as a Bun test: every `*.lean` file under packages/ is one test
 * unit, and elaboration of all files starts at once (the Lean compiler runs
 * one process per file, concurrently). A test file, not Civet, because bun
 * test discovers only .test.ts/.test.js names — the preload-compiled .civet
 * loader registers no tests under `bun test` (verified 2026-12-28).
 */
import { describe, test } from 'bun:test';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '..');
const leanBin = process.env.MCODE_LEAN_BIN ?? 'lean';

/** Runtime-read inputs: scripts/run-bun-tests.civet adds these to the test's dependency set. */
export const testDeps = ['packages/**/*.lean'];

function collectLeanFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectLeanFiles(full));
    } else if (entry.endsWith('.lean')) {
      out.push(full);
    }
  }
  return out;
}

const files = collectLeanFiles(path.join(root, 'packages')).sort();

interface Elaborated {
  readonly file: string;
  readonly exitCode: number | null;
  readonly output: string;
}

// Elaboration is the slow part, so every file's process starts here, at
// module load, before any test awaits; each test only awaits its own result.
const results = new Map<string, Promise<Elaborated>>();
for (const file of files) {
  const proc = Bun.spawn([leanBin, file], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  results.set(
    file,
    Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]).then(([stdout, stderr, exitCode]) => ({
      file,
      exitCode,
      output: stdout + stderr,
    })),
  );
}

describe('lean check', () => {
  if (files.length === 0) {
    test('no .lean files found under packages/', () => {
      throw new Error('check:lean found no .lean files; the check is vacuous');
    });
  }
  const hasLean = Bun.spawnSync([leanBin, '--version'], { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
  for (const file of files) {
    const rel = path.relative(root, file);
    test(
      rel,
      { skip: hasLean ? false : 'the lean binary is not installed' },
      async () => {
        const result = await results.get(file)!;
        if (result.exitCode !== 0) {
          throw new Error('lean elaboration failed:\n' + result.output);
        }
      },
    );
  }
});
