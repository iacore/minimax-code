import { mkdirSync, realpathSync, rmdirSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import {
  isMockEnvironmentActive,
  mirroredRealRoots,
  realFileSystem,
  syncTempMirrorToVirtual,
} from './effect-environment.js';

export interface RetryOptions {
  readonly retries?: number;
  readonly factor?: number;
  readonly minTimeout?: number;
  readonly maxTimeout?: number;
  readonly randomize?: boolean;
}

export interface LockOptions {
  readonly stale?: number;
  readonly update?: number;
  readonly realpath?: boolean;
  readonly retries?: number | RetryOptions;
  readonly lockfilePath?: string;
  readonly onCompromised?: (error: Error) => void;
}

interface NormalizedOptions {
  readonly stale: number;
  readonly update: number;
  readonly realpath: boolean;
  readonly retries: Required<RetryOptions>;
  readonly lockfilePath?: string;
  readonly onCompromised?: (error: Error) => void;
}

type Release = (() => void) & (() => Promise<void>);

const DEFAULT_STALE_MS = 10_000;
const MIN_STALE_MS = 2_000;
const MIN_UPDATE_MS = 1_000;

function normalize(options: LockOptions = {}): NormalizedOptions {
  const stale = Math.max(options.stale || 0, MIN_STALE_MS);
  const update = Math.max(Math.min(options.update == null ? stale / 2 : options.update || 0, stale / 2), MIN_UPDATE_MS);
  const retriesInput = options.retries ?? 0;
  const retries =
    typeof retriesInput === 'number'
      ? { retries: retriesInput, factor: 2, minTimeout: 1_000, maxTimeout: Infinity, randomize: false }
      : {
          retries: retriesInput.retries ?? 0,
          factor: retriesInput.factor ?? 2,
          minTimeout: retriesInput.minTimeout ?? 1_000,
          maxTimeout: retriesInput.maxTimeout ?? Infinity,
          randomize: retriesInput.randomize ?? false,
        };
  return {
    stale,
    update,
    realpath: options.realpath !== false,
    retries,
    lockfilePath: options.lockfilePath,
    onCompromised: options.onCompromised,
  };
}

function canonicalPath(file: string, options: NormalizedOptions): string {
  return options.realpath ? realpathSync(file) : path.resolve(file);
}

function lockPathFor(file: string, options: NormalizedOptions): string {
  return options.lockfilePath ?? `${file}.lock`;
}

function lockedError(file: string): Error & { code: string; file: string } {
  return Object.assign(new Error('Lock file is already being held'), { code: 'ELOCKED', file });
}

function compromisedError(message: string, cause?: unknown): Error & { code: string } {
  const error = new Error(message) as Error & { code: string; cause?: unknown };
  error.code = 'ECOMPROMISED';
  if (cause !== undefined) error.cause = cause;
  return error;
}

function isStale(stat: { mtimeMs: number }, options: NormalizedOptions): boolean {
  return stat.mtimeMs < Date.now() - options.stale;
}

function removeLockDirectory(lockPath: string): void {
  try {
    rmdirSync(lockPath);
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') throw error;
  }
}

function mirroredLockHeld(lockPath: string, options: NormalizedOptions): boolean {
  if (!isMockEnvironmentActive()) return false;
  const roots = mirroredRealRoots();
  if (roots.size === 0) return false;
  let mirrored = false;
  for (const root of roots) {
    if (lockPath === root || lockPath.startsWith(root + path.sep)) {
      mirrored = true;
      break;
    }
  }
  if (!mirrored) return false;
  try {
    const stat = realFileSystem().statSync(lockPath);
    return !isStale(stat, options);
  } catch {
    return false;
  }
}

function acquireLock(file: string, options: NormalizedOptions): { lockPath: string; mtimeMs: number } {
  const lockPath = lockPathFor(file, options);
  if (mirroredLockHeld(lockPath, options)) throw lockedError(file);
  try {
    mkdirSync(lockPath);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== 'EEXIST') throw error;
    if (options.stale <= 0) throw lockedError(file);
    let stat: { mtimeMs: number };
    try {
      stat = statSync(lockPath);
    } catch (statError) {
      if ((statError as { code?: string }).code === 'ENOENT') {
        return acquireLock(file, { ...options, stale: 0 });
      }
      throw statError;
    }
    if (!isStale(stat, options)) throw lockedError(file);
    removeLockDirectory(lockPath);
    return acquireLock(file, { ...options, stale: 0 });
  }
  const now = new Date();
  utimesSync(lockPath, now, now);
  return { lockPath, mtimeMs: statSync(lockPath).mtimeMs };
}

function retryDelay(retries: Required<RetryOptions>, attempt: number): number {
  const raw = Math.min(retries.maxTimeout, retries.minTimeout * retries.factor ** attempt);
  if (!retries.randomize) return raw;
  return Math.round(Math.random() * raw);
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function startHeartbeat(
  lockPath: string,
  options: NormalizedOptions,
  initialMtimeMs: number,
  onCompromise: () => void,
): { stop: () => void; getMtime: () => number } {
  let mtimeMs = initialMtimeMs;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    try {
      const stat = statSync(lockPath);
      if (stat.mtimeMs !== mtimeMs) {
        throw compromisedError('Unable to update lock within the stale threshold');
      }
      const now = new Date();
      utimesSync(lockPath, now, now);
      mtimeMs = statSync(lockPath).mtimeMs;
    } catch (error) {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      const failure =
        (error as { code?: string }).code === 'ECOMPROMISED'
          ? (error as Error)
          : compromisedError('Lock file was removed while held', error);
      options.onCompromised?.(failure);
      onCompromise();
    }
  }, options.update);
  timer.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
    getMtime: () => mtimeMs,
  };
}

function makeRelease(
  file: string,
  lockPath: string,
  heartbeat: { stop: () => void; getMtime: () => number },
): Release {
  let released = false;
  const release = (() => {
    if (released) return;
    released = true;
    heartbeat.stop();
    try {
      const stat = statSync(lockPath);
      if (stat.mtimeMs !== heartbeat.getMtime()) return;
    } catch {
      return;
    }
    removeLockDirectory(lockPath);
  }) as Release;
  return release;
}

export async function lock(file: string, optionsInput: LockOptions = {}): Promise<Release> {
  const options = normalize(optionsInput);
  const target = canonicalPath(file, options);
  const lockPath = lockPathFor(target, options);
  let attempt = 0;
  for (;;) {
    try {
      const acquired = acquireLock(target, options);
      if (isMockEnvironmentActive()) syncTempMirrorToVirtual();
      const heartbeat = startHeartbeat(acquired.lockPath, options, acquired.mtimeMs, () => undefined);
      return makeRelease(target, acquired.lockPath, heartbeat);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ELOCKED' || attempt >= options.retries.retries) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelay(options.retries, attempt)));
      attempt += 1;
    }
  }
}

export function lockSync(file: string, optionsInput: LockOptions = {}): Release {
  const options = normalize(optionsInput);
  const target = canonicalPath(file, options);
  let attempt = 0;
  for (;;) {
    try {
      const acquired = acquireLock(target, options);
      if (isMockEnvironmentActive()) syncTempMirrorToVirtual();
      const heartbeat = startHeartbeat(acquired.lockPath, options, acquired.mtimeMs, () => undefined);
      return makeRelease(target, acquired.lockPath, heartbeat);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ELOCKED' || attempt >= options.retries.retries) throw error;
      sleepSync(retryDelay(options.retries, attempt));
      attempt += 1;
    }
  }
}

export function unlock(file: string, optionsInput: LockOptions = {}): void {
  const options = normalize(optionsInput);
  const target = canonicalPath(file, options);
  removeLockDirectory(lockPathFor(target, options));
}

export function unlockSync(file: string, optionsInput: LockOptions = {}): void {
  unlock(file, optionsInput);
}

export async function check(file: string, optionsInput: LockOptions = {}): Promise<boolean> {
  const options = normalize(optionsInput);
  const target = canonicalPath(file, options);
  try {
    const stat = statSync(lockPathFor(target, options));
    return !isStale(stat, options);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return false;
    throw error;
  }
}

export function checkSync(file: string, optionsInput: LockOptions = {}): boolean {
  const options = normalize(optionsInput);
  const target = canonicalPath(file, options);
  try {
    const stat = statSync(lockPathFor(target, options));
    return !isStale(stat, options);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return false;
    throw error;
  }
}

const lockfile = { lock, lockSync, unlock, unlockSync, check, checkSync };
export default lockfile;
