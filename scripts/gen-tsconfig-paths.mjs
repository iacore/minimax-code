import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readExtraction, extractionPath } from "./lib/release-metadata.mjs";
import { packageExportEntries } from "./lib/package-exports.mjs";

// Path maps are derived from the package scope in `release/extraction.json` plus
// each package's own `exports`, so adding a package or an export subpath never
// requires hand-editing 100+ path entries. Two maps share one derivation:
// - tsconfig.standalone.json (tsc): a Civet export resolves to its .d.ts.
// - tsconfig.json (Bun, which reads the root config): a Civet export resolves to
//   its .js shim, which loads the .civet source.
// Run with `--write` after changing package scope or exports; the default check
// mode fails when either committed map has drifted.
const root = fileURLToPath(new URL("../", import.meta.url));
const configPath = "tsconfig.standalone.json";
const runtimeConfigPath = "tsconfig.json";
const { packageRoots } = readExtraction(root);

function buildPaths(field) {
  const paths = {};
  for (const entry of packageExportEntries(root, packageRoots)) {
    if (paths[entry.specifier])
      throw new Error(
        `Duplicate export specifier ${entry.specifier} in ${paths[entry.specifier][0]} and ./${entry.file}`,
      );
    paths[entry.specifier] = [`./${entry[field] ?? entry.file}`];
  }
  return Object.fromEntries(
    Object.keys(paths)
      .sort()
      .map((specifier) => [specifier, paths[specifier]]),
  );
}

const expected = buildPaths("types");
const expectedRuntime = buildPaths("runtime");
const serialize = (value) => JSON.stringify(value, null, 2) + "\n";

const config = JSON.parse(readFileSync(path.join(root, configPath), "utf8"));
const runtimeConfig = JSON.parse(readFileSync(path.join(root, runtimeConfigPath), "utf8"));

if (process.argv.includes("--write")) {
  config.compilerOptions.paths = expected;
  writeFileSync(path.join(root, configPath), serialize(config));
  runtimeConfig.compilerOptions = { ...(runtimeConfig.compilerOptions ?? {}), paths: expectedRuntime };
  writeFileSync(path.join(root, runtimeConfigPath), serialize(runtimeConfig));
  console.log(
    `Recorded ${Object.keys(expected).length} package paths in ${configPath} and ${runtimeConfigPath}.`,
  );
} else {
  for (const [file, actualMap, want] of [
    [configPath, config.compilerOptions.paths ?? {}, expected],
    [runtimeConfigPath, runtimeConfig.compilerOptions?.paths ?? {}, expectedRuntime],
  ]) {
    const drift = [
      ...Object.keys(want)
        .filter((key) => serialize(actualMap[key]) !== serialize(want[key]))
        .map((key) => `${key}: expected ${want[key][0]}, found ${actualMap[key]?.[0] ?? "nothing"}`),
      ...Object.keys(actualMap)
        .filter((key) => !(key in want))
        .map((key) => `${key}: not declared by any package in ${extractionPath}`),
    ];
    if (drift.length)
      throw new Error(
        `${file} paths are stale; run \`pnpm gen:tsconfig\`:\n${drift.join("\n")}`,
      );
  }
  console.log(
    `Package paths match ${Object.keys(expected).length} package exports in ${configPath} and ${runtimeConfigPath}.`,
  );
}
