// The sandboxed Browser-program guest: a plain `bun` process under bwrap
// (the shared harness spawn), one program per process, speaking the
// worker-protocol messages over stdio as one JSON message per line.
import { createInterface } from 'node:readline';

import { Effect } from 'effect';

import {
  BROWSER_PROGRAM_GUEST_SETUP,
} from './guest-library.js';
import type {
  BrowserProgramFailure,
  BrowserProgramInboundMessage,
  BrowserProgramOutboundMessage,
  BrowserProgramStartMessage,
  BrowserProgramStateCapture,
} from './worker-protocol.js';

const replies = new Map<number, (resultJson: string) => void>();
let started = false;
let opRoundTripMs = 0;

// The guest setup deletes globalThis.process to harden the program scope, so the
// worker keeps its own stdout writer from before that setup runs.
const writeStdout = process.stdout.write.bind(process.stdout);

function post(message: BrowserProgramOutboundMessage): void {
  writeStdout(`${JSON.stringify(message)}\n`);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message: BrowserProgramInboundMessage;
  try {
    message = JSON.parse(line) as BrowserProgramInboundMessage;
  } catch {
    return;
  }
  if (message.type === 'start') {
    if (started) return;
    started = true;
    void startOrReport(message);
    return;
  }
  const resolve = replies.get(message.id);
  if (!resolve) return;
  replies.delete(message.id);
  resolve(message.resultJson);
});

// Captured before the guest setup replaces the `process` global.
const shutdownExit = process.exit.bind(process);
process.on('SIGTERM', () => shutdownExit(0));
process.on('SIGINT', () => shutdownExit(0));

let nextOpId = 0;

function callOp(opJson: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const sentAt = performance.now();
    const opId = nextOpId++;
    replies.set(opId, (resultJson) => {
      opRoundTripMs += performance.now() - sentAt;
      resolve(resultJson);
    });
    post({ type: 'op', id: opId, opJson });
  });
}

/** JSON-safe encode with the guest's own wording for every refusal. */
function programEncode(value: unknown, label: string): unknown {
  if (value === undefined) return undefined;
  const seen = new Set<object>();
  const visit = (input: unknown, path: string): unknown => {
    let item: unknown = input;
    if (item !== null && typeof item === 'object' && typeof (item as { toJSON?: unknown }).toJSON === 'function') {
      item = (item as { toJSON(key?: string): unknown })(path);
    }
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number') return Number.isFinite(item) ? item : null;
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol') return undefined;
    if (typeof item === 'bigint')
      throw new TypeError(`${label} is not JSON at ${path}: BigInt; convert it with String() or Number().`);
    if (item instanceof Map)
      throw new TypeError(`${label} is not JSON at ${path}: a Map; convert it with Object.fromEntries(map).`);
    if (item instanceof Set)
      throw new TypeError(`${label} is not JSON at ${path}: a Set; convert it with Array.from(set).`);
    if (item instanceof Promise)
      throw new TypeError(`${label} is not JSON at ${path}: a Promise; await it first.`);
    if (seen.has(item as object))
      throw new TypeError(`${label} is not JSON at ${path}: a circular reference.`);
    seen.add(item as object);
    let out: unknown;
    if (Array.isArray(item)) {
      out = item.map((entry, index) => {
        const next = visit(entry, `${path}[${index}]`);
        return next === undefined ? null : next;
      });
    } else {
      const plain: Record<string, unknown> = {};
      for (const name of Object.keys(item as Record<string, unknown>)) {
        const next = visit(
          (item as Record<string, unknown>)[name],
          path === '$' ? `$.${name}` : `${path}.${name}`,
        );
        if (next !== undefined) plain[name] = next;
      }
      out = plain;
    }
    seen.delete(item as object);
    return out;
  };
  const plain = visit(value, '$');
  return plain === undefined ? undefined : plain;
}

function encodeState(): BrowserProgramStateCapture {
  try {
    const encoded = programEncode(
      (globalThis as { state?: unknown }).state === undefined ? {} : (globalThis as { state: unknown }).state,
      'state',
    );
    return { json: JSON.stringify(encoded ?? {}) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function describeFailure(raw: unknown): BrowserProgramFailure {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const read = (key: string): string | undefined => {
    const value = record[key];
    return typeof value === 'string' && value ? value : undefined;
  };
  const name = read('name') ?? 'Error';
  const message = read('message') ?? String(raw);
  const code = read('code');
  return {
    kind: code ? 'browser' : 'guest',
    name,
    message,
    ...(code ? { code } : {}),
    ...(read('recovery') ? { recovery: read('recovery') } : {}),
  };
}

async function startOrReport(message: BrowserProgramStartMessage): Promise<void> {
  try {
    const result = await runProgram(message);
    post(
      result.ok
        ? {
            type: 'done',
            ok: true,
            ...(result.valueJson === undefined ? {} : { valueJson: result.valueJson }),
            state: result.state,
            opRoundTripMs,
          }
        : {
            type: 'done',
            ok: false,
            error: result.error,
            ...(result.state ? { state: result.state } : {}),
            opRoundTripMs,
          },
    );
  } catch (error) {
    post({
      type: 'done',
      ok: false,
      error: describeFailure(error),
      opRoundTripMs,
    });
  }
}

async function runProgram(
  message: BrowserProgramStartMessage,
): Promise<{ ok: true; valueJson?: string; state: BrowserProgramStateCapture } | { ok: false; error: BrowserProgramFailure; state?: BrowserProgramStateCapture }> {
  const logHost = (line: string): void => post({ type: 'console', line });
  // The guest library speaks to these two globals, then deletes them.
  (globalThis as Record<string, unknown>).__programOp = callOp;
  (globalThis as Record<string, unknown>).__programConsole = logHost;
  // The former timer setup's `sleep`, native now: the library reads it off
  // globalThis and programs `await sleep(ms)`. Bun's own setTimeout stays;
  // the deadline is enforced by the host ending the sandbox.
  // Effect-backed sleep (no raw setTimeout): the runtime's scheduler owns the timer.
  (globalThis as Record<string, unknown>).sleep = (ms: number): Promise<void> =>
    Effect.runPromise(Effect.sleep(ms));
  // Plain-JS setup strings from the host bundle: the whole
  // browser/Page/Locator API plus the error classes. They run natively here.
  new Function(BROWSER_PROGRAM_GUEST_SETUP)();
  if (message.initialStateJson !== undefined) {
    try {
      (globalThis as Record<string, unknown>).state = JSON.parse(message.initialStateJson);
    } catch {
      (globalThis as Record<string, unknown>).state = {};
    }
  }

  let value: unknown;
  try {
    const AsyncFunction = Object.getPrototypeOf(async function noop() {}).constructor as
      new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
    const program = new AsyncFunction('console', message.code);
    value = await program(console);
  } catch (raw) {
    const failure = describeFailure(raw);
    const state = encodeState();
    return { ok: false, error: failure, ...(state.json !== undefined ? { state } : {}) };
  }
  const state = encodeState();
  try {
    const encoded = value === undefined ? undefined : programEncode(value, 'return value');
    return {
      ok: true,
      ...(encoded === undefined ? {} : { valueJson: JSON.stringify(encoded) }),
      state,
    };
  } catch (error) {
    return { ok: false, error: describeFailure(error), state };
  }
}