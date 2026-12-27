import { describe, expect, it } from "vitest";
import { Effect, Exit, FileSystem } from "effect";
import { HttpClient } from "effect/http";

import { mockFileSystem, provideMockEnvironment } from "@mavis/shared/effect-environment";

describe("Effect virtual environment", () => {
  it("serves files from the mock FileSystem Context", async () => {
    const result = await Effect.runPromise(
      provideMockEnvironment(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const text = yield* fs.readFileString("/verify/state.json");
          yield* fs.writeFileString("/verify/next.json", text);
          return { text, exists: yield* fs.exists("/verify/next.json") };
        }),
        { files: [["/verify/state.json", "PASS"]] },
      ),
    );
    expect(result).toEqual({ text: "PASS", exists: true });
  });

  it("denies network requests through the mock HttpClient Context", async () => {
    const result = await Effect.runPromise(
      provideMockEnvironment(
        Effect.gen(function* () {
          const http = yield* HttpClient.HttpClient;
          const response = yield* Effect.exit(http.get("https://example.invalid/"));
          return Exit.isFailure(response);
        }),
      ),
    );
    expect(result).toBe(true);
  });

  it("keeps separate virtual filesystems per provided Context", async () => {
    const read = (files: Array<readonly [string, string]>) =>
      Effect.runPromise(
        provideMockEnvironment(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            return yield* fs.readFileString("/a.txt");
          }),
          { files },
        ),
      );
    expect(await read([["/a.txt", "one"]])).toBe("one");
    await expect(read([])).rejects.toThrow();
    expect(mockFileSystem([["/b.txt", "two"]])).toBeDefined();
  });
});
