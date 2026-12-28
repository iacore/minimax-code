import { defineConfig } from "vitest/config";
import { transformWithOxc } from "vite";
import path from "node:path";
import { readExtraction } from "./scripts/lib/release-metadata.mjs";
import { packageExportEntries } from "./scripts/lib/package-exports.mjs";
import { allSuiteFiles } from "./scripts/lib/vitest-suites.mjs";
import { compileLeanFile, loadLean4civet, lean4civetCli } from "./scripts/lib/lean4civet.mjs";

const root = path.resolve(process.cwd());
const { packageRoots } = readExtraction(root);
const exportFiles = new Map(
  packageExportEntries(root, packageRoots).map(({ specifier, file }) => [
    specifier,
    path.join(root, file),
  ]),
);
const workspaceExports = {
  name: "workspace-exports",
  enforce: "pre",
  resolveId(id) {
    const direct = exportFiles.get(id);
    if (direct) return direct;
    // Vite may hand a root-relative URL path (/packages/...) instead of an
    // absolute path; resolve it back to the file on disk.
    if (id.startsWith("/") && !id.startsWith(root)) {
      const candidate = path.join(root, id.slice(1));
      if (exportFiles.has(candidate)) return candidate;
      return candidate;
    }
    return null;
  },
};
// .civet sources compile to TypeScript through the lean4civet package installed
// from its Tangled release tarball; no checked-in build output. The virtual
// .civet.ts id lets vite's oxc transform handle the TS natively.
async function loadCivetCompiler() {
  const works = async (compile) => {
    try {
      const out = await compile("export const probe = 1\n", { filename: "probe.civet" });
      return typeof out === "string" && out.includes("probe");
    } catch {
      return false;
    }
  };
  try {
    const mod = await loadLean4civet();
    if (typeof mod.compile === "function" && (await works(mod.compile))) return mod.compile;
  } catch {}
  const cli = lean4civetCli;
  if (await Bun.file(cli).exists()) {
    return (source) => {
      const result = Bun.spawnSync([cli, "--stdin"], {
        stdin: new TextEncoder().encode(String(source)),
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
      return new TextDecoder().decode(result.stdout);
    };
  }
  throw new Error("No working Civet compiler: lean4civet package and CLI binary are both unavailable");
}

function normalizeCivetPath(id, importer) {
  if (id.startsWith(".")) return path.resolve(path.dirname(importer ?? "."), id);
  if (id.startsWith("/") && !id.startsWith(root)) return path.join(root, id.slice(1));
  return id;
}

async function civetVite() {
  const compile = await loadCivetCompiler();
  return {
    name: "lean4civet",
    enforce: "pre",
    resolveId(id, importer) {
      if (!id.endsWith(".civet")) return null;
      return normalizeCivetPath(id, importer);
    },
    async load(id) {
      if (!id.endsWith(".civet")) return null;
      const file = id.startsWith("/") && !id.startsWith(root) ? path.join(root, id.slice(1)) : id;
      const source = await Bun.file(file).text();
      const ts = String(await compile(source, file));
      const transformed = await transformWithOxc(ts, file + ".ts");
      return { code: transformed.code, map: transformed.map };
    },
  };
}

const virtualFsAliases = [
  { find: /^node:fs$/, replacement: path.join(root, "packages/shared/src/effect-fs-node.ts") },
  { find: /^fs$/, replacement: path.join(root, "packages/shared/src/effect-fs-node.ts") },
  { find: /^node:fs\/promises$/, replacement: path.join(root, "packages/shared/src/effect-fs-promises.ts") },
  { find: /^fs\/promises$/, replacement: path.join(root, "packages/shared/src/effect-fs-promises.ts") },
  { find: /^bun:sqlite$/, replacement: path.join(root, "packages/shared/src/effect-sqlite.ts") },
  { find: /^node:net$/, replacement: path.join(root, "packages/shared/src/effect-net.ts") },
  { find: /^net$/, replacement: path.join(root, "packages/shared/src/effect-net.ts") },
  { find: /^node:child_process$/, replacement: path.join(root, "packages/shared/src/effect-child-process.ts") },
  { find: /^child_process$/, replacement: path.join(root, "packages/shared/src/effect-child-process.ts") },
  { find: /^cross-spawn$/, replacement: path.join(root, "packages/shared/src/effect-cross-spawn.ts") },
];

// .lean sources go through lean4civet's Lean->TS emit (the same loader as the
// esbuild build and the bun preload); the emitted TS runs through oxc like the
// Civet path.
function leanVite() {
  return {
    name: "lean4civet-lean",
    enforce: "pre",
    resolveId(id, importer) {
      if (!id.endsWith(".lean")) return null;
      return normalizeCivetPath(id, importer);
    },
    async load(id) {
      if (!id.endsWith(".lean")) return null;
      const file = id.startsWith("/") && !id.startsWith(root) ? path.join(root, id.slice(1)) : id;
      const ts = compileLeanFile(file);
      const transformed = await transformWithOxc(ts, file + ".ts");
      return { code: transformed.code, map: transformed.map };
    },
  };
}

export default defineConfig(async () => ({
  plugins: [workspaceExports, await civetVite(), leanVite()],
  resolve: { alias: virtualFsAliases },
  // Keep the MCP SDK inside the transform pipeline: its CJS require of
  // `cross-spawn` must resolve through the virtualized spawn shim, otherwise
  // spawned stdio servers see the real filesystem instead of the test volume.
  ssr: { noExternal: ["@modelcontextprotocol/sdk"] },
  test: {
    environment: "node",
    setupFiles: [path.join(root, "test/setup/effect-environment.ts")],
    include: allSuiteFiles(root),
  },
}));
