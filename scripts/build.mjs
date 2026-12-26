import { build } from "esbuild";
import { createRequire as civetCreateRequire } from "node:module";
// Resolved lazily (the imports above are not initialized yet at module load):
// the linked lean4civet when present, else the local checkout — whose dist is
// bun-first (main.mjs, `bun:` imports), so builds that need the fallback run
// under bun.
const resolveCivetCompile = async () => {
  const works = async (compile) => {
    try {
      const out = await compile('export const probe = 1\n', { filename: 'probe.civet' });
      return typeof out === 'string' && out.includes('probe');
    } catch {
      return false;
    }
  };
  try {
    const mod = civetCreateRequire(import.meta.url)("lean4civet");
    if (await works(mod.compile)) return mod.compile;
  } catch {}
  const home = process.env.HOME ?? '';
  for (const file of ['dist/main.mjs', 'dist/main.js']) {
    const checkout = `${home}/computing/compiler/lean4civet/${file}`;
    try {
      const mod = await import(checkout);
      if (typeof mod.compile === 'function' && (await works(mod.compile))) return mod.compile;
    } catch {}
  }
  // Last resort: the compiled Lean CLI (spawned per file; works without FFI).
  const cli = `${home}/computing/compiler/lean4civet/.lake/build/bin/civet`;
  if (existsSync(cli)) {
    return async (source) => execFileSync(cli, ['--stdin'], { input: String(source), encoding: 'utf8' });
  }
  return undefined;
};
import {
  readFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  cpSync,
  chmodSync,
  writeFileSync,
} from "node:fs";
import { renameSync } from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from "node:url";
import path from "node:path";
import { copyLocalRuntimeAssets } from "./lib/local-runtime-assets.mjs";
import { createTuiBundleModuleLocationConfig } from "./lib/tui-npm-bundle-profile.mjs";
import { shouldCopyTuiRuntimeResource } from "./lib/tui-package-privacy.mjs";
import { TUI_DISABLED_BUILTIN_SKILL_NAMES } from "./lib/builtin-skills.mjs";
import { copyMcodeToolsArtifact } from './lib/mcode-tools-artifact.mjs';
import { readExtraction } from "./lib/release-metadata.mjs";
import { cliBuildVersion, cliExternalModules } from './lib/cli-release.mjs';

const root = fileURLToPath(new URL("../", import.meta.url));
const metadata = readExtraction(root);
const packages = new Map(
  metadata.packageRoots.map((directory) => {
    const manifest = JSON.parse(
      readFileSync(path.join(root, directory, "package.json"), "utf8"),
    );
    return [manifest.name, { directory, manifest }];
  }),
);
const location = createTuiBundleModuleLocationConfig();
// Builds into a staging directory and swaps it into dist/ at the very end, so
// a build that dies halfway (killed, interrupted) never corrupts the live dist/
// — which is load-bearing: the sandboxed PTC guest spawns from dist/bun-worker.js.
const outdir = path.join(root, ".dist-staging");
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

// Bundle checked-in workspace sources and resolve npm dependencies from each importer.
// Native and optional platform integrations keep their installed module locations.
const sourcePlugin = {
  name: "standalone-workspace-sources",
  async setup(bundler) {
    // Civet sources compile through the linked lean4civet compiler; a module
    // rewritten to .civet keeps its .js import specifier (types come from a
    // sibling .d.ts for tsc).
    const civetCompile = await resolveCivetCompile();
    if (civetCompile) {
      bundler.onResolve({ filter: /\.js$/ }, (args) => {
        if (!args.path.startsWith(".")) return undefined;
        const civet = path.resolve(path.dirname(args.importer), args.path.replace(/\.js$/, ".civet"));
        if (existsSync(civet)) return { path: civet };
        return undefined;
      });
      bundler.onLoad({ filter: /\.civet$/ }, async (args) => {
        const source = readFileSync(args.path, "utf8");
        const ts = String(await civetCompile(source, args.path));
        if (!ts.trim()) throw new Error(`Civet compiled ${args.path} to nothing; the compiler is unusable`);
        return { contents: ts, loader: "ts" };
      });
    }
    bundler.onResolve({ filter: /^[^./]/ }, ({ path: specifier }) => {
      const parts = specifier.split("/");
      const name = specifier.startsWith("@")
        ? parts.slice(0, 2).join("/")
        : parts[0];
      const pkg = packages.get(name);
      if (!pkg) return undefined;
      const subpath =
        specifier === name ? "." : `.${specifier.slice(name.length)}`;
      const exports = pkg.manifest.exports;
      const exported =
        exports?.[subpath] ?? (subpath === "." ? exports : undefined);
      const target =
        (typeof exported === "string"
          ? exported
          : (exported?.types ?? exported?.import ?? exported?.default)) ??
        (subpath === "." ? pkg.manifest.types : undefined);
      if (typeof target !== "string" || !target.startsWith("./"))
        throw new Error(`Unmapped workspace export: ${specifier}`);
      const source = target
        .replace(/^\.\/dist\//, "./src/")
        .replace(/\.d\.ts$/, ".ts")
        .replace(/\.js$/, ".ts");
      const directory = path.join(root, pkg.directory);
      let resolved = path.resolve(directory, source);
      // A module rewritten to .civet keeps its .js/.d.ts export target.
      if (!existsSync(resolved)) {
        const civet = resolved.replace(/\.ts$/, ".civet");
        if (existsSync(civet)) resolved = civet;
      }
      if (
        path.relative(directory, resolved).startsWith("..") ||
        !existsSync(resolved)
      )
        throw new Error(`Missing workspace source: ${specifier}`);
      return { path: resolved };
    });
    // The CLI runs under Bun only: drizzle's bun-sqlite driver binds the runtime's
    // own SQLite, while the better-sqlite3 driver would eagerly import the native
    // module the bundle deliberately leaves external.
    bundler.onResolve({ filter: /^drizzle-orm\/better-sqlite3$/ }, () => ({
      path: path.join(root, "node_modules/drizzle-orm/bun-sqlite/index.js"),
    }));
  },
};
const version = cliBuildVersion(root);
const result = await build({
  absWorkingDir: root,
  entryPoints: {
    cli: "packages/tui/src/index.ts",
    "image-preview-worker": "packages/tui/src/host/image-preview-worker.ts",
    // run_code resolves its sandbox guest beside the bundled caller (ptcWorkerUrl).
    "bun-worker":
      "packages/harness/src/agent-host/runner/ptc/bun-worker.ts",
    "browser-program-worker":
      "packages/local-runtime-v2/src/service/browser-use/program/browser-program-worker.ts",
    'mcode-tools': 'packages/tui/src/cli/mcode-tools-entry.ts',
    'matrix-mcp-stdio': 'packages/agent-tools/src/desktop/matrix-mcp-stdio.ts',
  },
  // bun:sqlite is a Bun builtin: the node dist bundle leaves it external, and
  // only the Bun runtime (bun start, the AOT binary) ever reaches the require.
  external: [...cliExternalModules, 'bun:sqlite'],
  outdir,
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  minifyIdentifiers: true,
  minifyWhitespace: true,
  target: "node22",
  chunkNames: "chunks/[name]-[hash]",
  banner: { js: location.banner },
  plugins: [sourcePlugin],
  metafile: true,
  define: {
    ...location.define,
    __CLI_VERSION__: JSON.stringify(version),
    __CLI_CHANNEL__: '"source"',
    __IS_NPM_BUILD__: "true",
    __BUILD_PROFILE__: '"tui"',
    __TUI_BUILD_ENV__: '"prod"',
    __TUI_BUILD_VARIANT__: '"standard"',
    __TUI_NPM_DIST_TAG__: '"latest"',
  },
  logLevel: "info",
});
copyLocalRuntimeAssets({
  repositoryRoot: root,
  outputDir: outdir,
  filter: shouldCopyTuiRuntimeResource,
  excludedBuiltinSkillNames: TUI_DISABLED_BUILTIN_SKILL_NAMES,
});
for (const name of ["configs", "native"])
  cpSync(path.join(root, "packages/tui", name), path.join(outdir, name), {
    recursive: true,
  });
for (const name of ["seccomp", "srt-win", "java-proxy-agent"]) {
  cpSync(
    path.join(root, "third_party/sandbox-runtime/vendor", name),
    path.join(outdir, "vendor", name),
    { recursive: true },
  );
}
chmodSync(path.join(outdir, "cli.js"), 0o755);
await copyMcodeToolsArtifact(root, outdir);
cpSync(path.join(root, 'packages/tui/src/cli/mcode-tools-launchers'), path.join(outdir, 'internal-bin'), { recursive: true });
for (const name of ['internal-bin/mcode-tools', 'mcode-tools.js', 'matrix-mcp-stdio.js'])
  chmodSync(path.join(outdir, name), 0o755);
writeFileSync(
  path.join(outdir, "metafile.json"),
  JSON.stringify(result.metafile, null, 2) + "\n",
);
console.log(
  `Built MiniMax Code ${version} from ${Object.keys(result.metafile.inputs).length} source files.`,
);

writeFileSync(
  path.join(outdir, "package.json"),
  JSON.stringify(
    {
      name: "@minimax-ai/code", version, type: "module", private: true,
      bin: { mcode: "cli.js", "mcode-tools": "mcode-tools.js" },
      ...(process.env.MCODE_RELEASE_TAG ? {
        gitHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      } : {}),
    },
    null,
    2,
  ) + "\n",
);

const piRequire = createRequire(
  path.join(root, "third_party/pi-mono/packages/coding-agent/package.json"),
);
cpSync(
  piRequire.resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm"),
  path.join(outdir, "photon_rs_bg.wasm"),
);

// The atomic swap, last: everything above wrote into .dist-staging.
const live = path.join(root, "dist");
const attic = path.join(root, ".dist-attic");
rmSync(attic, { recursive: true, force: true });
let replaced = false;
try {
  renameSync(live, attic);
  replaced = true;
} catch {}
try {
  renameSync(outdir, live);
} catch (error) {
  if (replaced) renameSync(attic, live);
  throw error;
}
rmSync(attic, { recursive: true, force: true });
