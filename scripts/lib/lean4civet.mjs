// Load the lean4civet compiler package installed from the Tangled release
// tarball (see package.json devDependencies). The package's own CLI is the
// fallback when the module cannot compile.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const manifestPath = require.resolve("lean4civet/package.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
export const lean4civetRoot = path.dirname(manifestPath);
export const lean4civetMain = path.join(
  lean4civetRoot,
  typeof manifest.main === "string" ? manifest.main : "main.mjs",
);
export const lean4civetDist = lean4civetRoot;
export const lean4civetCli = path.join(lean4civetRoot, "bin", "civet.mjs");

export async function loadLean4civet() {
  return import(pathToFileURL(lean4civetMain).href);
}
