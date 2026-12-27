// Load the lean4civet compiler package installed from the Tangled release
// tarball (see package.json devDependencies). The package's own CLI is the
// fallback when the module cannot compile.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dlopen } from "bun:ffi";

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

const LEAN_LIB = path.join(lean4civetRoot, "lib", "lean4civet.so");
const LEAN_RUNTIME = path.join(lean4civetRoot, "runtime", "src", "index.js");
const LEAN_RUNTIME_EXTERNS = path.join(lean4civetRoot, "runtime", "src", "externs", "index.js");
const RUNTIME_SPECIFIER = "@danielx/civet-runtime-placeholder";

export async function loadLean4civet() {
  return import(pathToFileURL(lean4civetMain).href);
}

let leanSymbols;
function loadLeanSymbols() {
  if (leanSymbols) return leanSymbols;
  leanSymbols = dlopen(LEAN_LIB, {
    leancivet_compile_with_map: {
      args: ["cstring", "cstring", "cstring", "cstring", "i32", "i32"],
      returns: "cstring",
    },
  }).symbols;
  return leanSymbols;
}

/** Compile one Lean source file through the lean4civet native library. */
export function compileLeanFile(filename) {
  const browser = process.env.LEAN_TARGET === "browser";
  const allowUnavailable = process.env.LEANCIVET_ALLOW_UNAVAILABLE === "1";
  let code = loadLeanSymbols().leancivet_compile_with_map(
    filename,
    "ts",
    RUNTIME_SPECIFIER,
    ".",
    allowUnavailable ? 1 : 0,
    browser ? 1 : 0,
  );
  if (code == null) throw new Error("leancivet compile failed");
  code = code
    .replaceAll(
      JSON.stringify(`${RUNTIME_SPECIFIER}/externs`),
      JSON.stringify(LEAN_RUNTIME_EXTERNS),
    )
    .replaceAll(JSON.stringify(RUNTIME_SPECIFIER), JSON.stringify(LEAN_RUNTIME));
  return absolutizeRelativeImports(code, path.dirname(filename));
}

function absolutizeRelativeImports(code, inputDir) {
  return code.replace(
    /(\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)("(?:[^"\\]|\\.)*")/g,
    (match, prefix, literal) => {
      const specifier = JSON.parse(literal);
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) return match;
      return `${prefix}${JSON.stringify(path.resolve(inputDir, specifier))}`;
    },
  );
}
