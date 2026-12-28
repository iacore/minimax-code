// Programmatic dependency graph for test tasks: which repo files a test file
// depends on, derived from its import graph rather than a hand-written list.
// Specifiers resolve the way Bun resolves them: relative paths with the
// .js → .ts/.civet extension remap, and the root tsconfig.json `paths` map
// (which covers workspace package exports and third_party packages).
// node_modules and node: builtins are external and omitted.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const SKIPPED_DIRS = new Set([
  ".git", "node_modules", "dist", "bin", ".dist-staging", ".dist-attic", ".bin-staging",
  ".standalone-staging", ".cache", ".pnpm-store", ".turbo", ".venv", "__pycache__",
  ".pytest_cache", ".mypy_cache", ".ruff_cache",
]);
const IMPORT_BEARING = /\.(?:ts|tsx|mts|cts|civet|js|mjs|cjs)$/u;
const EXTENSION_CANDIDATES = [".ts", ".tsx", ".civet", ".js", ".mjs", ".json", ".d.ts"];
const INDEX_CANDIDATES = ["/index.ts", "/index.tsx", "/index.civet", "/index.js", "/index.mjs"];

/** Repo-relative files under `root`, skipping generated and vendored trees. */
export function collectRepoFiles(root) {
  const out = [];
  const walk = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      const relative = prefix ? prefix + "/" + entry.name : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full, relative);
      else if (entry.isFile()) out.push(relative);
    }
  };
  walk(root, "");
  return out.sort();
}

/** Specifier → repo-relative target, from the root tsconfig.json paths map. */
export function readPathMap(root) {
  const map = new Map();
  try {
    const tsconfig = JSON.parse(readFileSync(path.join(root, "tsconfig.json"), "utf8"));
    const paths = tsconfig.compilerOptions?.paths ?? {};
    for (const [specifier, targets] of Object.entries(paths)) {
      const target = Array.isArray(targets) ? targets[0] : undefined;
      if (typeof target === "string") map.set(specifier, target.replace(/^\.\//u, ""));
    }
  } catch {}
  return map;
}

/** Import specifiers in a source file (TS, Civet and JS share the syntax). */
export function importSpecifiers(text) {
  const specs = new Set();
  const pattern = /\b(?:from|import|require)\s*\(?\s*["']([^"'\n]+)["']/gu;
  for (const match of text.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier && !specifier.startsWith("node:")) specs.add(specifier);
  }
  return [...specs];
}

function candidatesFor(base) {
  const out = [base];
  const withoutJs = base.replace(/\.(?:mjs|cjs|js)$/u, "");
  if (withoutJs !== base) {
    for (const ext of [".ts", ".tsx", ".civet", ".d.ts"]) out.push(withoutJs + ext);
  }
  for (const ext of EXTENSION_CANDIDATES) out.push(base + ext);
  for (const suffix of INDEX_CANDIDATES) out.push(base + suffix);
  return out;
}

function firstExisting(root, candidates) {
  for (const candidate of candidates) {
    if (candidate.startsWith("..")) continue;
    if (existsSync(path.join(root, candidate))) return candidate;
  }
  return null;
}

/** The repo-relative file a specifier points at, or null when external. */
export function resolveSpecifier(root, importer, specifier, pathMap) {
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    const base = specifier.startsWith("/")
      ? path.posix.normalize(specifier.slice(1))
      : path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
    return firstExisting(root, candidatesFor(base));
  }
  const mapped = pathMap.get(specifier);
  if (mapped) return firstExisting(root, candidatesFor(mapped));
  return null;
}

/** file → Set of repo files it imports directly. */
export function buildImportGraph(root, files = collectRepoFiles(root)) {
  const pathMap = readPathMap(root);
  const graph = new Map();
  for (const file of files) {
    if (!IMPORT_BEARING.test(file)) continue;
    let text;
    try {
      text = readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    const deps = new Set();
    for (const specifier of importSpecifiers(text)) {
      const target = resolveSpecifier(root, file, specifier, pathMap);
      if (target) deps.add(target);
    }
    graph.set(file, deps);
  }
  return graph;
}

/** Every repo file `entry` depends on, transitively, including itself. */
export function dependencyClosure(graph, entry) {
  const seen = new Set();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const dep of graph.get(file) ?? []) stack.push(dep);
  }
  return seen;
}

/** Repo files matching a glob pattern (`**` crosses directories, `*` does not). */
export function expandGlob(pattern, files) {
  const regex = new RegExp(
    "^" +
      pattern
        .split("**")
        .map((part) =>
          part
            .replace(/[.+?^${}()|[\]\\]/gu, "\\$&")
            .replace(/\*/gu, "[^/]*"),
        )
        .join(".*") +
      "$",
    "u",
  );
  return files.filter((file) => regex.test(file));
}

/** Content digest of a dependency set: path + file bytes, sorted by path. */
export function dependencyDigest(root, files) {
  const hash = createHash("sha256");
  for (const file of [...files].sort()) {
    hash.update(file);
    hash.update("\0");
    try {
      hash.update(readFileSync(path.join(root, file)));
    } catch {
      hash.update("<missing>");
    }
    hash.update("\n");
  }
  return hash.digest("hex");
}
