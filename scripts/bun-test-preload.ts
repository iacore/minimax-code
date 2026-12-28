import path from "node:path";

const root = path.resolve(import.meta.dir, "..");

// Only the suite runner sets this; repository tooling tests run on the real
// filesystem and the real child-process modules.
if (process.env.MCODE_TEST_VIRTUALIZE === "1") {
  const { mock } = await import("bun:test");
  const { vi } = await import("bun:test/vitest");
  const { loadLean4civet } = await import("./lib/lean4civet.mjs");
  const { packageExportEntries } = await import("./lib/package-exports.mjs");
  const { readExtraction } = await import("./lib/release-metadata.mjs");

  const { packageRoots } = readExtraction(root);
  const exportFiles = new Map(
    packageExportEntries(root, packageRoots).map(({ specifier, file }) => [
      specifier,
      path.join(root, file),
    ]),
  );
  Bun.plugin({
    name: "workspace-exports",
    setup(build) {
      build.onResolve({ filter: /^@(?:mavis|minimax|earendil-works)\// }, (args) => {
        const direct = exportFiles.get(args.path);
        if (direct) return { path: direct };
        return undefined;
      });
    },
  });

  // The Civet compiler imports node:child_process; load it before the virtual
  // child_process module replaces that builtin for test modules.
  await loadLean4civet();

  const virtualModules = new Map<string, Record<string, unknown>>();
  async function alias(specifier: string, relative: string): Promise<void> {
    const module = (await import(new URL(relative, import.meta.url).href)) as Record<string, unknown>;
    // Bun's mock.module defines properties on the returned object; a module
    // namespace is non-extensible, which breaks CJS consumers such as graceful-fs.
    const plain = { ...module };
    virtualModules.set(specifier, plain);
    mock.module(specifier, () => ({ ...plain }));
  }

  await alias("node:fs", "../packages/shared/src/effect-fs-node.ts");
  await alias("fs", "../packages/shared/src/effect-fs-node.ts");
  await alias("node:fs/promises", "../packages/shared/src/effect-fs-promises.ts");
  await alias("fs/promises", "../packages/shared/src/effect-fs-promises.ts");
  await alias("bun:sqlite", "../packages/shared/src/effect-sqlite.ts");
  await alias("node:net", "../packages/shared/src/effect-net.ts");
  await alias("net", "../packages/shared/src/effect-net.ts");
  await alias("node:child_process", "../packages/shared/src/effect-child-process.ts");
  await alias("child_process", "../packages/shared/src/effect-child-process.ts");
  await alias("cross-spawn", "../packages/shared/src/effect-cross-spawn.ts");

  // Vitest resolves aliases before vi.mock, so importOriginal() inside a
  // partial module mock returns the virtualized shim; Bun would return the
  // real builtin.
  const originalMock = vi.mock;
  vi.mock = ((specifier: string, factory?: (...args: unknown[]) => unknown) => {
    const virtual = virtualModules.get(specifier);
    if (!factory || !virtual) return originalMock(specifier, factory);
    return originalMock(specifier, () => factory(async () => ({ ...virtual })));
  }) as typeof vi.mock;

  // Vitest sets process.argv[1] to its CLI; Bun test points it at the test
  // file, which lets install-source discover a workspace package.json instead
  // of the embedded product identity. Keep the entry path neutral.
  process.argv[1] = path.join(root, "node_modules", "vitest", "vitest.mjs");

  await import("../test/setup/effect-environment.ts");
}
