import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { extractMcodeToolsArtifact, MCODE_TOOLS_ARTIFACT } from '../scripts/lib/mcode-tools-artifact.mjs';
import { cliBuildVersion } from '../scripts/lib/cli-release.mjs';

test('public archive yields the exact embedded production tool artifact', async () => {
  const archive = readFileSync(new URL('../.cache/artifacts/code-0.3.11.tgz', import.meta.url));
  const extracted = await extractMcodeToolsArtifact(archive);
  const built = readFileSync(new URL('../dist/embedded/mcode-tools/cli.mjs', import.meta.url));
  assert.deepEqual(extracted.cli, built);
  assert.equal(createHash('sha256').update(built).digest('hex'), MCODE_TOOLS_ARTIFACT.sha256);
  assert.equal(JSON.parse(extracted.manifest).auth.mode, 'shared-broker');
});

test('modified public archives fail before any artifact is accepted', async () => {
  const archive = readFileSync(new URL('../.cache/artifacts/code-0.3.11.tgz', import.meta.url));
  archive[archive.length - 1] ^= 1;
  await assert.rejects(extractMcodeToolsArtifact(archive), /integrity mismatch/);
});

test('the built mcode-tools CLI starts independently and exposes its commands', () => {
  const cli = fileURLToPath(new URL('../dist/mcode-tools.js', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mcode-tools/);
});

test('the built image preview worker processes a synthetic PNG and exits cleanly', { timeout: 15000 }, async (t) => {
  const { Worker } = await import('node:worker_threads');
  const worker = new Worker(new URL('../dist/image-preview-worker.js', import.meta.url), {
    workerData: {
      bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGP4n8LwnxLMMGrAqAGjBgwXAwCOqWIfmQV0zAAAAABJRU5ErkJggg==', 'base64'),
      mimeType: 'image/png',
      maxWidth: 960,
    },
  });
  // Allow normal Worker/WASM teardown after the reply. A message alone does
  // not prove a clean exit; force termination is only timeout/failure cleanup.
  t.after(() => worker.terminate());
  const preview = await new Promise((resolve, reject) => {
    let response;
    worker.once('message', (value) => { response = value; });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`Preview worker exited with code ${code}`));
      else resolve(response);
    });
  });
  assert.equal(typeof preview, 'string');
  assert.deepEqual([...Buffer.from(preview, 'base64').subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('the built PTC bun guest runs a program with a tool call', { timeout: 15000 }, async (t) => {
  const child = spawn(
    process.env.BUN_BIN ?? 'bun',
    [fileURLToPath(new URL('../dist/bun-worker.js', import.meta.url))],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  t.after(() => child.kill());
  const result = await new Promise((resolve, reject) => {
    child.once('error', reject);
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line);
      if (message.type === 'ready') {
        child.stdin.write(
          JSON.stringify({
            type: 'start',
            code: 'const r = await tools.echo({ n: 41 }); return r.n + 1;',
            toolNames: ['echo'],
            limits: {
              maxConsoleBytes: 1024,
              maxHeapBytes: 32 * 1024 * 1024,
              maxComputeMs: 5000,
              maxToolCalls: 4,
              maxBridgeMessageBytes: 1024 * 1024,
            },
          }) + '\n',
        );
      } else if (message.type === 'tool_call') {
        child.stdin.write(
          JSON.stringify({ type: 'tool_result', requestId: message.requestId, resultJson: message.argsJson }) + '\n',
        );
      } else if (message.type === 'completed' || message.type === 'failed') {
        resolve(message);
      }
    });
  });
  assert.equal(result.type, 'completed', JSON.stringify(result.error));
  assert.equal(result.valueJson, '42');
});

test('the built Browser program bun guest runs a program and exits cleanly', { timeout: 15000 }, async (t) => {
  const child = spawn(
    process.env.BUN_BIN ?? 'bun',
    [fileURLToPath(new URL('../dist/browser-program-worker.js', import.meta.url))],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  t.after(() => child.kill());
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      const message = JSON.parse(line);
      if (message.type === 'done') resolve(message);
    });
  });
  child.stdin.write(
    JSON.stringify({
      type: 'start',
      code: 'return 6 * 7;',
      maxHeapBytes: 32 * 1024 * 1024,
      deadlineAt: Date.now() + 5000,
    }) + '\n',
  );
  const result = await done;
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.valueJson, '42');
  // SIGTERM ends the one-program guest cleanly.
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  child.kill('SIGTERM');
  assert.equal(await exited, 0);
});

test('the AOT cairn executable runs the CLI directly', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const binary = fileURLToPath(
    new URL(process.platform === 'win32' ? '../bin/cairn.exe' : '../bin/cairn', import.meta.url),
  );
  assert.equal(statSync(binary).isFile(), true);
  const header = Buffer.alloc(4);
  const fd = openSync(binary, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.notEqual(header.subarray(0, 2).toString('utf8'), '#!', 'cairn must be a compiled executable, not a script');
  const result = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), cliBuildVersion(root));
});
