// The sandboxed PTC guest: a plain `bun` process under bwrap (bun-sandbox.ts).
// It speaks the same message protocol the worker_threads guest spoke, one JSON
// message per stdio line. The program runs as native Bun JavaScript — the OS
// sandbox (no network, no host PIDs, read-only binds) is the isolation.
import { createInterface } from 'node:readline';

import {
  validatePtcStoreWrite,
  PtcSerializationError,
  type PtcFailure,
  type PtcGuestInboundMessage,
  type PtcGuestOutboundMessage,
  type PtcGuestToolResultMessage,
  type PtcGuestStoreValueMessage,
} from '../../execution/ptc/contracts.js';

let controller: AbortController | undefined;
let activeProgram: Promise<void> | undefined;
const replies = new Map<string, { resolve(value: string): void; reject(reason: unknown): void }>();
const loadWaiters = new Map<string, { resolve(valueJson: string | undefined): void }>();

function post(message: PtcGuestOutboundMessage): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function onLine(line: string): void {
  if (!line.trim()) return;
  let message: PtcGuestInboundMessage;
  try {
    message = JSON.parse(line) as PtcGuestInboundMessage;
  } catch {
    return;
  }
  if (message.type === 'start') {
    if (controller || activeProgram) return;
    controller = new AbortController();
    activeProgram = run(message, controller);
    return;
  }
  if (message.type === 'tool_result') {
    settleReply(message);
    return;
  }
  if (message.type === 'store_value') {
    settleLoad(message);
    return;
  }
  controller?.abort(message.reason);
  rejectReplies(new Error(`PTC stopped: ${message.reason}`));
  rejectLoads();
}

createInterface({ input: process.stdin }).on('line', onLine);
process.stdout.write(`${JSON.stringify({ type: 'ready' } satisfies PtcGuestOutboundMessage)}\n`);

async function run(
  message: Extract<PtcGuestInboundMessage, { readonly type: 'start' }>,
  signalOwner: AbortController,
): Promise<void> {
  try {
    await runProgram(message, signalOwner);
  } catch (error) {
    post({
      type: 'failed',
      error: {
        code: 'worker_error',
        message: error instanceof Error ? error.message : String(error),
      },
      pendingRequestIds: [...replies.keys()],
    });
  } finally {
    activeProgram = undefined;
  }
}

interface RunLimits {
  readonly maxConsoleBytes: number;
  readonly maxBridgeMessageBytes: number;
}

async function runProgram(
  message: Extract<PtcGuestInboundMessage, { readonly type: 'start' }>,
  signalOwner: AbortController,
): Promise<void> {
  const limits: RunLimits = {
    maxConsoleBytes: message.limits.maxConsoleBytes,
    maxBridgeMessageBytes: message.limits.maxBridgeMessageBytes,
  };
  post({ type: 'activity', active: true });
  // Values this program stored: `load` reads them back without asking the host,
  // and they are sent on as they happen so the host can stage them.
  const staged = new Map<string, string>();
  const storeIndex = new Map((message.storeIndex ?? []).map((entry) => [entry.key, entry.bytes]));
  let loadSeq = 0;
  const storeCounts = { loads: 0, rejected: 0 };
  const reportStoreCounts = () => post({ type: 'store_count', ...storeCounts });

  // Console: byte-budgeted lines to the host.
  const encoder = new TextEncoder();
  let consoleUsed = 0;
  let consoleExhausted = false;
  const emitConsole = (line: string): void => {
    if (consoleExhausted) return;
    const encoded = encoder.encode(`${line}\n`);
    if (consoleUsed + encoded.byteLength <= limits.maxConsoleBytes) {
      consoleUsed += encoded.byteLength;
      post({ type: 'console', text: `${line}\n` });
      return;
    }
    consoleExhausted = true;
    const fitted = encoded.slice(0, Math.max(0, limits.maxConsoleBytes - consoleUsed));
    consoleUsed = limits.maxConsoleBytes;
    post({ type: 'console', text: new TextDecoder().decode(fitted), truncated: true });
  };
  const format = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    try {
      const json = JSON.stringify(value);
      if (json !== undefined) return json;
    } catch {}
    try {
      return String(value);
    } catch {
      return '[unprintable]';
    }
  };
  const log = (...args: unknown[]): void => emitConsole(args.map(format).join(' '));
  const consoleObject = Object.freeze({ log, info: log, warn: log, error: log, debug: log });

  const callTool = (name: string, args: unknown): Promise<string> =>
    new Promise<string>((resolve, reject) => {
      const requestId = `tool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      replies.set(requestId, { resolve, reject });
      post({ type: 'activity', active: false });
      post({ type: 'tool_call', requestId, name, argsJson: JSON.stringify(args ?? {}) });
      post({ type: 'activity', active: true });
    });

  // One async function per tool name; a direct-only tool throws on property
  // access, naming that reason instead of failing with `undefined is not a`.
  // `function`.
  const directOnly = new Set(message.directOnlyToolNames ?? []);
  const hidden = new Set(message.hiddenToolNames ?? []);
  const toolsObject: Record<string, unknown> = {};
  for (const name of message.toolNames) {
    if (directOnly.has(name)) {
      Object.defineProperty(toolsObject, name, {
        enumerable: !hidden.has(name),
        get() {
          throw new Error(
            `Tool '${name}' runs only as a direct top-level call on this Turn, not as tools.${name}.`,
          );
        },
      });
      continue;
    }
    toolsObject[name] = async (args: unknown) => {
      const resultJson = await callTool(name, args);
      return JSON.parse(resultJson) as unknown;
    };
  }
  const tools = Object.freeze(toolsObject);

  const hasStore = message.storeIndex !== undefined;
  const store = hasStore
    ? Object.freeze({
        set: (key: string, value: unknown, desc?: string): void => {
          const valueJson = JSON.stringify(value);
          const write = { key, valueJson, ...(desc === undefined ? {} : { desc }) };
          try {
            validatePtcStoreWrite(write, limits.maxBridgeMessageBytes);
          } catch (error) {
            storeCounts.rejected += 1;
            reportStoreCounts();
            throw error;
          }
          staged.set(key, valueJson);
          storeIndex.set(key, encoder.encode(valueJson).byteLength);
          post({ type: 'store_write', ...write });
        },
        keys: (): string[] => [...storeIndex.keys()],
      })
    : undefined;
  const load = hasStore
    ? (key: string): unknown => {
        storeCounts.loads += 1;
        reportStoreCounts();
        const stagedJson = staged.get(key);
        if (stagedJson !== undefined) return JSON.parse(stagedJson) as unknown;
        if (!storeIndex.has(key)) return undefined;
        // Cross-process round trip: the value comes back as `store_value`.
        const requestId = `store-${++loadSeq}`;
        return new Promise<unknown>((resolve, reject) => {
          loadWaiters.set(requestId, { resolve });
          post({ type: 'activity', active: false });
          post({ type: 'store_load', requestId, key });
          post({ type: 'activity', active: true });
          void reject;
        });
      }
    : undefined;

  // Both scoped (the usual path) and global (so an imported script sees them).
  const AsyncFunction = Object.getPrototypeOf(async function noop() {}).constructor as
    new (...args: string[]) => (
      ...args: unknown[]
    ) => Promise<unknown>;
  // Named JSON values from the call, exposed as a frozen read-only global.
  const inputs = Object.freeze(
    (message.inputsJson ? JSON.parse(message.inputsJson) : {}) as Record<string, unknown>,
  );
  const program = new AsyncFunction('tools', 'store', 'load', 'console', 'inputs', message.code);
  let value: unknown;
  try {
    value = await program(tools, store, load, consoleObject, inputs);
  } finally {
    globalThis.inputs = inputs;
    if (hasStore) {
      globalThis.tools = tools;
      globalThis.store = store;
      globalThis.load = load;
      globalThis.console = consoleObject;
    }
  }
  const { json: valueJson, dropped } = serializeReturnValue(value);
  if (message.storeIndex !== undefined) {
    // Staged writes already went out as store_write; nothing further to commit
    // guest-side — the host persists what it staged when the result lands.
  }
  post({ type: 'activity', active: false });
  post({
    type: 'completed',
    ...(valueJson === undefined ? {} : { valueJson }),
    pendingRequestIds: [...replies.keys()],
    droppedUndefinedPaths: dropped.paths,
    droppedUndefinedCount: dropped.count,
  });
}

/**
 * The bridge's JSON rules, enforced while serializing the program's return:
 * cycles, BigInt and Map/Set/class instances are errors naming the field path;
 * undefined and function fields are dropped (first paths reported); NaN and
 * Infinity become null, as JSON.stringify does.
 */
function serializeReturnValue(value: unknown): {
  json: string | undefined;
  dropped: { paths: readonly string[]; count: number };
} {
  const droppedPaths: string[] = [];
  let droppedCount = 0;
  const MAX_DROPPED_PATHS = 20;
  const seen = new Set<object>();
  const walk = (node: unknown, path: string): void => {
    if (node === undefined || typeof node === 'function') {
      droppedCount += 1;
      if (droppedPaths.length < MAX_DROPPED_PATHS) droppedPaths.push(path || '(root)');
      return;
    }
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'bigint') {
        throw new PtcSerializationError('invalid_tool_result', `BigInt at ${path || '(root)'} is not JSON-serializable.`);
      }
      return;
    }
    if (seen.has(node)) {
      throw new PtcSerializationError('invalid_tool_result', `Cycle at ${path || '(root)'} is not JSON-serializable.`);
    }
    if (Array.isArray(node)) {
      seen.add(node);
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      seen.delete(node);
      return;
    }
    const prototype = Object.getPrototypeOf(node);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new PtcSerializationError(
        'invalid_tool_result',
        `Value at ${path || '(root)'} is a ${node.constructor?.name ?? 'class instance'}, not a plain object — not JSON-serializable.`,
      );
    }
    seen.add(node);
    for (const key of Object.keys(node)) {
      walk((node as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
    }
    seen.delete(node);
  };
  walk(value, '');
  const json = value === undefined ? undefined : JSON.stringify(value);
  return { json, dropped: { paths: droppedPaths, count: droppedCount } };
}

function settleReply(message: PtcGuestToolResultMessage): void {
  const reply = replies.get(message.requestId);
  if (!reply) return;
  replies.delete(message.requestId);
  if (message.resultJson !== undefined) {
    reply.resolve(message.resultJson);
    post({ type: 'tool_consumed', requestId: message.requestId });
  } else {
    reply.reject(
      new PtcWorkerToolError(
        message.error ?? { code: 'guest_error', message: 'PTC tool call failed.' },
      ),
    );
  }
}

function settleLoad(message: PtcGuestStoreValueMessage): void {
  const waiter = loadWaiters.get(message.requestId);
  if (!waiter) return;
  loadWaiters.delete(message.requestId);
  if (message.valueJson === undefined) {
    waiter.resolve(undefined);
    return;
  }
  try {
    waiter.resolve(JSON.parse(message.valueJson) as unknown);
  } catch (error) {
    waiter.resolve(undefined);
    void error;
  }
}

function rejectReplies(reason: unknown): void {
  for (const reply of replies.values()) reply.reject(reason);
  replies.clear();
}

function rejectLoads(): void {
  for (const waiter of loadWaiters.values()) waiter.resolve(undefined);
  loadWaiters.clear();
}

class PtcWorkerToolError extends Error {
  constructor(readonly failure: NonNullable<PtcGuestToolResultMessage['error']>) {
    super(failure.message);
    this.name = 'PtcWorkerToolError';
  }
}

// A stop the host delivered while no message was being processed lands as an
// abort on the controller; the guest exits so the host's terminate is a formality.
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));