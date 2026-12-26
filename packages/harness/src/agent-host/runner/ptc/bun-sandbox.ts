import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

/**
 * The sandboxed PTC / Browser-program guest: one `bun` process wrapped in
 * bwrap (bubblewrap). Every namespace is unshared — no network, no host PIDs,
 * no IPC — and the guest sees only /usr, the runtime libraries, its own tmpfs
 * /tmp and, read-only, the directories the caller binds (the run_code script
 * roots). The program runs as native Bun JavaScript; isolation is the OS
 * sandbox, not an interpreter. The protocol with the host is one JSON message
 * per stdio line, shaped exactly like the former worker_threads messages.
 */

/** Minimal shape both executors already consume (worker_threads Worker). */
export interface BunSandboxWorkerPort<Inbound, Outbound> {
  postMessage(message: Inbound): void;
  terminate(): Promise<number>;
  on(event: 'message', listener: (message: Outbound) => void): BunSandboxWorkerPort<Inbound, Outbound>;
  on(event: 'error', listener: (error: Error) => void): BunSandboxWorkerPort<Inbound, Outbound>;
  on(event: 'exit', listener: (code: number) => void): BunSandboxWorkerPort<Inbound, Outbound>;
}

export interface BunSandboxSpawnOptions<Inbound, Outbound> {
  /** Built guest entry beside the caller (dist/bun-worker.js and friends). */
  readonly entryUrl: URL;
  /** Directories bound read-only into the sandbox (run_code script roots). */
  readonly bindDirectories?: readonly string[];
  /** Diagnostic label for spawn failures. */
  readonly label: string;
}

const BWRAP = 'bwrap';

function resolveBunPath(): string {
  const fromEnv = process.env.PTC_BUN_BIN;
  if (fromEnv) return fromEnv;
  const home = process.env.HOME ?? '';
  if (home) return `${home}/.bun/bin/bun`;
  return 'bun';
}

export class BunSandboxSpawnError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'BunSandboxSpawnError';
  }
}

export function createBwrapBunWorkerPort<Inbound, Outbound>(
  options: BunSandboxSpawnOptions<Inbound, Outbound>,
): BunSandboxWorkerPort<Inbound, Outbound> & { readonly pid: number } {
  const bunPath = resolveBunPath();
  const entryPath = options.entryUrl.pathname;
  const binds = [...(options.bindDirectories ?? [])];
  // A .ts entry runs from the source tree: its imports resolve through the
  // repo, so the repo root is mounted read-only. A built (bundled) entry needs
  // no mount at all.
  if (entryPath.endsWith('.ts')) {
    let directory = dirname(entryPath);
    while (dirname(directory) !== directory) {
      if (existsSync(join(directory, 'package.json')) && existsSync(join(directory, 'tsconfig.json'))) {
        binds.push(directory);
        break;
      }
      directory = dirname(directory);
    }
  }
  const bindArguments = binds.flatMap((directory) => [
    '--ro-bind-try',
    directory,
    directory,
  ]);
  const argv = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--ro-bind',
    '/usr',
    '/usr',
    '--ro-bind-try',
    '/lib',
    '/lib',
    '--ro-bind-try',
    '/lib64',
    '/lib64',
    ...bindArguments,
    '--clearenv',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--setenv',
    'HOME',
    '/tmp',
    '--',
    bunPath,
    options.entryUrl.pathname,
  ];

  let child: ChildProcess;
  try {
    child = spawn(BWRAP, argv, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new BunSandboxSpawnError(
      `Failed to spawn the ${options.label} sandbox (bwrap + bun).`,
      error instanceof Error ? error.message : String(error),
    );
  }
  child.on('error', (error) => {
    port.emitError(
      new BunSandboxSpawnError(
        `The ${options.label} sandbox could not start: is bwrap installed and is PTC_BUN_BIN set to a working bun?`,
        error.message,
      ),
    );
  });

  const listeners = {
    message: new Set<(message: Outbound) => void>(),
    error: new Set<(error: Error) => void>(),
    exit: new Set<(code: number) => void>(),
  };

  const port = {
    pid: child.pid ?? -1,
    postMessage(message: Inbound): void {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    },
    async terminate(): Promise<number> {
      if (child.exitCode !== null || child.signalCode !== null) {
        return child.exitCode ?? -1;
      }
      child.kill('SIGKILL');
      const [code] = (await once(child, 'exit')) as [number | null, string | null];
      return code ?? -1;
    },
    on(
      event: 'message' | 'error' | 'exit',
      listener: (argument: never) => void,
    ): BunSandboxWorkerPort<Inbound, Outbound> {
      listeners[event].add(listener as never);
      return port;
    },
    emitError(error: Error): void {
      for (const listener of listeners.error) listener(error);
    },
  };

  const stdout = child.stdout;
  if (stdout) {
    const lines = createInterface({ input: stdout });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      let parsed: Outbound;
      try {
        parsed = JSON.parse(line) as Outbound;
      } catch {
        return; // A torn line is dropped; the guest protocol resends nothing.
      }
      for (const listener of listeners.message) listener(parsed);
    });
  }
  const stderr = child.stderr;
  if (stderr) {
    let buffered = '';
    stderr.setEncoding('utf8');
    stderr.on('data', (chunk: string) => {
      buffered = `${buffered}${chunk}`.slice(-4000);
    });
    // surfaced through emitError when the process dies
    (port as { stderrTail?: () => string }).stderrTail = () => buffered;
  }
  child.on('exit', (code) => {
    for (const listener of listeners.exit) listener(code ?? -1);
  });
  return port as BunSandboxWorkerPort<Inbound, Outbound> & { readonly pid: number };
}