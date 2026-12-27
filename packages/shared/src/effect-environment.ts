import { createRequire } from "node:module";
import path from "node:path";
import { Volume, createFsFromVolume } from "memfs";
import { Effect, FileSystem } from "effect";
import { HttpClient } from "effect/http";

const require = createRequire(import.meta.url);
const realFs = require("node:fs") as typeof import("node:fs");

/** A virtual filesystem map provided through Effect's FileSystem Context. */
export type MockEnvironmentFiles = Iterable<readonly [string, string]>;

let activeVolume: Volume | undefined;
let activeFs: typeof import("node:fs") | undefined;

/** The filesystem backing the node:fs shims (real by default, virtual in tests). */
export function currentFileSystem(): typeof import("node:fs") {
  return activeFs ?? realFs;
}

export function isMockEnvironmentActive(): boolean {
  return activeFs !== undefined;
}

export function realFileSystem(): typeof import("node:fs") {
  return realFs;
}

/** Install a fresh in-memory filesystem for the current test file. */
export function installMockEnvironment(
  options: { files?: MockEnvironmentFiles; cwd?: string } = {},
) {
  const volume = new Volume();
  const fs = createFsFromVolume(volume) as unknown as typeof import("node:fs");
  const cwd = options.cwd ?? process.cwd();
  fs.mkdirSync("/tmp", { recursive: true });
  if (cwd.startsWith("/")) fs.mkdirSync(cwd, { recursive: true });
  for (const [file, contents] of options.files ?? []) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  activeVolume = volume;
  activeFs = fs;
  return { fs, volume };
}

/** Restore the real filesystem backend. */
export function resetMockEnvironment(): void {
  activeVolume = undefined;
  activeFs = undefined;
}

export function mockFileSystem(files: MockEnvironmentFiles = []) {
  const entries = new Map(files);
  return FileSystem.makeNoop({
    exists: (target) => Effect.succeed(entries.has(String(target))),
    readFileString: (target) => {
      const value = entries.get(String(target));
      return value === undefined
        ? Effect.fail(new Error(`ENOENT: ${String(target)}`))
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
