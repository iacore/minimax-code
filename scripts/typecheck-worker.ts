/**
 * Bun worker entry for the project type check. @tsrs/wasm runs the checker
 * synchronously on the calling thread, so the worker owns the block and the
 * main thread's event loop stays free. One start, one result message.
 */
import { parentPort } from 'node:worker_threads';
import { tsc } from '@tsrs/wasm';

const args = [
  '-p', 'tsconfig.standalone.json',
  '--noEmit',
  '--pretty', 'false',
  '--incremental',
  '--tsBuildInfoFile', '.cache/verify/tsconfig.tsbuildinfo',
];

async function run(): Promise<void> {
  const result = await tsc(args, { cwd: process.cwd(), diagnostics: 'json' });
  parentPort?.postMessage(result);
}

void run();
