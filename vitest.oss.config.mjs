import { defineConfig } from "vitest/config";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readExtraction } from "./scripts/lib/release-metadata.mjs";
import { packageExportEntries } from "./scripts/lib/package-exports.mjs";
import { allSuiteFiles } from "./scripts/lib/vitest-suites.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const { packageRoots } = readExtraction(root);
const alias = packageExportEntries(root, packageRoots).map(
  ({ specifier, file }) => ({
    find: new RegExp(`^${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    replacement: path.join(root, file),
  }),
);
// .civet sources compile to TypeScript through the bun-linked lean4civet
// fork; no checked-in build output. The virtual `.civet.ts` id lets vite's
// esbuild handle the TS natively (the fork's `{ js: true }` output is not
// reliably type-stripped).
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
    const mod = await import("lean4civet");
    if (typeof mod.compile === "function" && (await works(mod.compile))) return mod.compile;
  } catch {}
  const cli = path.join(
    process.env.HOME ?? "",
    "computing/compiler/lean4civet/.lake/build/bin/civet",
  );
  if (existsSync(cli)) {
    return (source) => execFileSync(cli, ["--stdin"], { input: String(source), encoding: "utf8" });
  }
  throw new Error("No working Civet compiler: lean4civet package and CLI binary are both unavailable");
}

async function civetVite() {
  const compile = await loadCivetCompiler();
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  return {
    name: "lean4civet",
    enforce: "pre",
    resolveId(id, importer) {
      if (!id.endsWith(".civet")) return null;
      const abs = id.startsWith(".")
        ? path.resolve(path.dirname(importer ?? "."), id)
        : id;
      return abs + ".ts";
    },
    async load(id) {
      if (!id.endsWith(".civet.ts")) return null;
      const source = await fs.readFile(id.slice(0, -3), "utf8");
      return await compile(source, id.slice(0, -3));
    },
  };
}

export default defineConfig(async () => ({
  plugins: [await civetVite()],
  resolve: { alias },
  test: {
    environment: "node",
    include: allSuiteFiles(root),
  },
}));
