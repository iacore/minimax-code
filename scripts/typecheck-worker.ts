/**
 * Bun worker entry for the project type check. @tsrs/wasm runs the checker
 * synchronously on the calling thread, so the worker owns the block and the
 * main thread's event loop stays free. One start, one result message.
 */
import { parentPort } from 'node:worker_threads';
import { tsc } from '@tsrs/wasm';

// No --incremental: @tsrs/wasm 7.1.0 incremental state reports bogus errors in
// untouched files after any source change (verified 2026-12-28: a comment edit
// in bash-tool.ts flagged model-resolver-byok.ts). A full check is ~8s.
const args = ['-p', 'tsconfig.standalone.json', '--noEmit', '--pretty', 'false'];

async function run(): Promise<void> {
  const result = await tsc(args, { cwd: process.cwd(), diagnostics: 'json' });
  parentPort?.postMessage(result);
}

void run();
