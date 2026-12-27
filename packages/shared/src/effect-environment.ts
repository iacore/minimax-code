import { Effect, FileSystem } from "effect";
import { HttpClient } from "effect/http";

/** A virtual filesystem map provided through Effect's FileSystem Context. */
export type MockEnvironmentFiles = Iterable<readonly [string, string]>;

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
