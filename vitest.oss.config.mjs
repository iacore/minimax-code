import { defineConfig } from "vitest/config";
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
async function civetVite() {
  const { compile } = await import("lean4civet");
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

export default defineConfig({
  plugins: [civetVite()],
  resolve: { alias },
  test: {
    environment: "node",
    include: allSuiteFiles(root),
  },
});
