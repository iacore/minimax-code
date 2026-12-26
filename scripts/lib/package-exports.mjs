import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// Single derivation of "package export specifier -> source file" for the workspace.
// The published packages point at built `dist` output, but every in-repository
// consumer (type checking, Vitest resolution) must resolve the TypeScript source
// instead. Keeping one implementation prevents the type-check path map and the test
// resolver from disagreeing about the same package.
function sourceOf(target) {
  if (target.endsWith(".civet")) return target;
  return target
    .replace(/^\.\/dist\//u, "./src/")
    .replace(/\.d\.ts$/u, ".ts")
    .replace(/\.js$/u, ".ts");
}

export function packageExportEntries(root, packageRoots) {
  const entries = [];
  for (const directory of packageRoots) {
    const manifest = JSON.parse(
      readFileSync(path.join(root, directory, "package.json"), "utf8"),
    );
    for (const [subpath, value] of Object.entries(
      manifest.exports ?? { ".": manifest.types },
    )) {
      const target =
        typeof value === "string"
          ? value
          : (value?.types ?? value?.import ?? value?.default);
      if (!target || !subpath.startsWith(".")) continue;
      const specifier = manifest.name + (subpath === "." ? "" : subpath.slice(1));
      let source = sourceOf(target);
      let file = `${directory}/${source.replace(/^\.\//u, "")}`;
      // A declaration target names the module a converted .civet implements.
      if (!existsSync(path.join(root, file)) && source.endsWith(".ts")) {
        const civet = source.replace(/\.ts$/u, ".civet");
        if (existsSync(path.join(root, directory, civet))) {
          source = civet;
          file = `${directory}/${civet.replace(/^\.\//u, "")}`;
        }
      }
      // A Civet entry has two consumers with different targets: tsc reads the
      // sibling .d.ts, while Bun/Vite run the one-line .js shim (which loads
      // the .civet).
      const shim = file.endsWith(".civet") ? file.replace(/\.civet$/u, ".js") : file;
      const declaration = file.endsWith(".civet") ? file.replace(/\.civet$/u, ".d.ts") : file;
      entries.push({
        specifier,
        directory,
        // Repository-relative POSIX path to the source entry point.
        file,
        types: existsSync(path.join(root, declaration)) ? declaration : file,
        runtime: existsSync(path.join(root, shim)) ? shim : file,
      });
    }
  }
  return entries;
}
