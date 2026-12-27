import { createRequire } from "node:module";
import path from "node:path";
import { Volume, createFsFromVolume } from "memfs";
import { Effect, FileSystem, PlatformError } from "effect";
import { HttpClient } from "effect/http";

const require = createRequire(import.meta.url);
const realFs = require("node:fs") as typeof import("node:fs");

/** A virtual filesystem map provided through Effect's FileSystem Context. */
export type MockEnvironmentFiles = Iterable<readonly [string, string]>;

const ENVIRONMENT_STATE_KEY = Symbol.for("mavis.effect-environment");
interface EnvironmentState {
  volume?: Volume;
  fs?: typeof import("node:fs");
  mirroredRoots?: Set<string>;
  mirroredPaths?: Set<string>;
  deletedPaths?: Set<string>;
  tempMirrorSync?: () => void;
  tempMirrorEnsure?: (pruneReal: boolean) => void;
}
function environmentState(): EnvironmentState {
  const globalState = globalThis as Record<symbol, EnvironmentState | undefined>;
  let state = globalState[ENVIRONMENT_STATE_KEY];
  if (!state) {
    state = {};
    globalState[ENVIRONMENT_STATE_KEY] = state;
  }
  return state;
}

/** The filesystem backing the node:fs shims (real by default, virtual in tests). */
export function currentFileSystem(): typeof import("node:fs") {
  return environmentState().fs ?? realFs;
}

export function isMockEnvironmentActive(): boolean {
  return environmentState().fs !== undefined;
}

export function realFileSystem(): typeof import("node:fs") {
  return realFs;
}

/** Virtual paths the host deleted; real mirror copies of them are stale. */
function deletedPathSet(): Set<string> {
  const state = environmentState();
  state.deletedPaths = state.deletedPaths ?? new Set<string>();
  return state.deletedPaths;
}
export function markVirtualDeleted(target: string): void {
  deletedPathSet().add(target);
}
export function markVirtualWritten(target: string): void {
  deletedPathSet().delete(target);
}
export function isVirtualDeleted(target: string): boolean {
  for (const deleted of deletedPathSet()) {
    if (target === deleted || target.startsWith(deleted.endsWith("/") ? deleted : deleted + "/")) {
      return true;
    }
  }
  return false;
}

/** Install a fresh in-memory filesystem for the current test file. */
export function installMockEnvironment(
  options: { files?: MockEnvironmentFiles; cwd?: string } = {},
) {
  deletedPathSet().clear();
  const volume = new Volume();
  const fs = createFsFromVolume(volume) as unknown as typeof import("node:fs");
  const cwd = options.cwd ?? process.cwd();
  fs.mkdirSync("/tmp", { recursive: true });
  if (cwd.startsWith("/")) fs.mkdirSync(cwd, { recursive: true });
  for (const [file, contents] of options.files ?? []) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  const state = environmentState();
  state.volume = volume;
  state.fs = fs;
  return { fs, volume };
}

/**
 * Follow symlinks across the virtual and real filesystems and return the resolved
 * absolute path. Virtual entries win; a component missing from the virtual
 * filesystem resolves through the real filesystem when it exists there.
 */
export function resolveVirtualRealpath(target: string): string {
  if (!isMockEnvironmentActive()) return realFs.realpathSync(target);
  const fs = currentFileSystem();
  const real = realFileSystem();
  let current = path.resolve(target);
  for (let depth = 0; depth < 40; depth += 1) {
    const segments = current.split(path.sep).filter(Boolean);
    let prefix = path.parse(current).root || path.sep;
    let followed = false;
    for (let index = 0; index < segments.length; index += 1) {
      const next = path.join(prefix, segments[index] ?? "");
      let stat;
      try {
        stat = fs.lstatSync(next);
      } catch {
        stat = undefined;
      }
      if (stat) {
        if (stat.isSymbolicLink()) {
          const link = fs.readlinkSync(next);
          const base = path.isAbsolute(link) ? link : path.resolve(prefix, link);
          const rest = segments.slice(index + 1);
          current = rest.length > 0 ? path.join(base, ...rest) : base;
          followed = true;
          break;
        }
        prefix = next;
        continue;
      }
      try {
        if (real.existsSync(next)) return real.realpathSync(current);
      } catch {
        /* fall through to ENOENT */
      }
      const error = new Error(
        `ENOENT: no such file or directory, realpath '${current}'`,
      ) as NodeJS.ErrnoException;
      error.code = "ENOENT";
      error.path = current;
      throw error;
    }
    if (!followed) return current;
  }
  const error = new Error(
    `ELOOP: too many symbolic links encountered, realpath '${target}'`,
  ) as NodeJS.ErrnoException;
  error.code = "ELOOP";
  error.path = target;
  throw error;
}

/** Real paths under temp roots mirrored for spawned child processes. */
export function mirroredRealRoots(): Set<string> {
  const state = environmentState();
  if (!state.mirroredRoots) state.mirroredRoots = new Set();
  return state.mirroredRoots;
}

/** Virtual paths copied to the real temp mirror at spawn time. */
export function mirroredVirtualPaths(): Set<string> {
  const state = environmentState();
  if (!state.mirroredPaths) state.mirroredPaths = new Set();
  return state.mirroredPaths;
}

/** Register the child-process mirror's real-to-virtual sync for lock coordination. */
export function setTempMirrorSync(sync: () => void): void {
  environmentState().tempMirrorSync = sync;
}

/** Register the child-process mirror's virtual-to-real copy for lock coordination. */
export function setTempMirrorEnsure(ensure: (pruneReal: boolean) => void): void {
  environmentState().tempMirrorEnsure = ensure;
}

/** Copy virtual temp files into the real mirror before a shared lock operation. */
export function ensureTempMirror(pruneReal = true): void {
  environmentState().tempMirrorEnsure?.(pruneReal);
}

/** Pull files a spawned child wrote in the real mirror back into the virtual fs. */
export function syncTempMirrorToVirtual(): void {
  environmentState().tempMirrorSync?.();
}

/** Restore the real filesystem backend. */
export function resetMockEnvironment(): void {
  const state = environmentState();
  if (state.mirroredRoots) {
    for (const root of state.mirroredRoots) {
      try {
        realFs.rmSync(root, { recursive: true, force: true });
      } catch {
        /* the mirror may already be gone */
      }
    }
    state.mirroredRoots.clear();
  }
  state.mirroredPaths?.clear();
  state.deletedPaths?.clear();
  state.volume = undefined;
  state.fs = undefined;
}

export function mockFileSystem(files: MockEnvironmentFiles = []) {
  const entries = new Map(files);
  return FileSystem.makeNoop({
    exists: (target) => Effect.succeed(entries.has(String(target))),
    readFileString: (target) => {
      const value = entries.get(String(target));
      return value === undefined
        ? Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: String(target),
              cause: new Error(`ENOENT: ${String(target)}`),
            }),
          )
        : Effect.succeed(value);
    },
    writeFileString: (target, data) => {
      entries.set(String(target), data);
      return Effect.succeed(undefined);
    },
  });
}

/** An HttpClient Context that rejects every request without opening a socket. */
export function mockHttpClient() {
  return HttpClient.make(() => Effect.die("virtual network denied"));
}

/** Provide mock FileSystem and HttpClient services to an Effect program. */
export function provideMockEnvironment<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: { files?: MockEnvironmentFiles } = {},
) {
  return effect.pipe(
    Effect.provideService(FileSystem.FileSystem, mockFileSystem(options.files)),
    Effect.provideService(HttpClient.HttpClient, mockHttpClient()),
  );
}
