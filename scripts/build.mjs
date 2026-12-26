import { build, transformWithOxc } from "vite";
import { createRequire } from "node:module";
import { chmodSync, cpSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { copyLocalRuntimeAssets } from "./lib/local-runtime-assets.mjs";
import { createTuiBundleModuleLocationConfig } from "./lib/tui-npm-bundle-profile.mjs";
import { shouldCopyTuiRuntimeResource } from "./lib/tui-package-privacy.mjs";
import { TUI_DISABLED_BUILTIN_SKILL_NAMES } from "./lib/builtin-skills.mjs";
import { copyMcodeToolsArtifact } from "./lib/mcode-tools-artifact.mjs";
import { readExtraction } from "./lib/release-metadata.mjs";
import { cliBuildVersion, cliExternalModules } from "./lib/cli-release.mjs";

const root = path.resolve(import.meta.dir, "..");
const metadata = readExtraction(root);
const packages = new Map(
  await Promise.all(
    metadata.packageRoots.map(async (directory) => {
      const manifest = JSON.parse(
        await Bun.file(path.join(root, directory, "package.json")).text(),
      );
      return [manifest.name, { directory, manifest }];
    }),
  ),
);
const location = createTuiBundleModuleLocationConfig();
// Builds into a staging directory and swaps it into dist/ at the very end, so
// a build that dies halfway (killed, interrupted) never corrupts the live dist/
// — which is load-bearing: the sandboxed PTC guest spawns from dist/bun-worker.js.
const outdir = path.join(root, ".dist-staging");
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });

const resolveCivetCompile = async () => {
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
  const home = process.env.HOME ?? "";
  for (const file of ["dist/main.mjs", "dist/main.js"]) {
    const checkout = `${home}/computing/compiler/lean4civet/${file}`;
    try {
      const mod = await import(checkout);
      if (typeof mod.compile === "function" && (await works(mod.compile))) return mod.compile;
    } catch {}
  }
  // Last resort: the compiled Lean CLI (spawned per file; works without FFI).
  const cli = `${home}/computing/compiler/lean4civet/.lake/build/bin/civet`;
  if (await Bun.file(cli).exists()) {
    return async (source) => {
      const result = Bun.spawnSync([cli, "--stdin"], {
        stdin: new TextEncoder().encode(String(source)),
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) {
        throw new Error(new TextDecoder().decode(result.stderr));
      }
      return new TextDecoder().decode(result.stdout);
    };
  }
  return undefined;
};

const civetCompile = await resolveCivetCompile();

// Bundle checked-in workspace sources and resolve npm dependencies from each importer.
// Native and optional platform integrations keep their installed module locations.
const sourcePlugin = {
  name: "standalone-workspace-sources",
  enforce: "pre",
  async resolveId(source, importer) {
    // The CLI runs under Bun only: drizzle's bun-sqlite driver binds the runtime's
    // own SQLite, while the better-sqlite3 driver would eagerly import the native
    // module the bundle deliberately leaves external.
    if (source === "drizzle-orm/better-sqlite3") {
      return path.join(root, "node_modules/drizzle-orm/bun-sqlite/index.js");
    }
    // Civet sources compile through the linked lean4civet compiler; a module
    // rewritten to .civet keeps its .js import specifier (types come from a
    // sibling .d.ts for tsc).
    if (civetCompile && importer && source.startsWith(".") && source.endsWith(".js")) {
      const civet = path.resolve(path.dirname(importer), source.replace(/\.js$/, ".civet"));
      if (await Bun.file(civet).exists()) return civet;
    }
    if (
      source.startsWith(".") ||
      source.startsWith("/") ||
      source.startsWith("\0") ||
      source.startsWith("node:") ||
      source.startsWith("bun:") ||
      source.startsWith("data:")
    ) {
      return null;
    }
    const parts = source.split("/");
    const name = source.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    const pkg = packages.get(name);
    if (!pkg) return null;
    const subpath = source === name ? "." : `.${source.slice(name.length)}`;
    const exports = pkg.manifest.exports;
    const exported = exports?.[subpath] ?? (subpath === "." ? exports : undefined);
    const target =
      (typeof exported === "string"
        ? exported
        : (exported?.types ?? exported?.import ?? exported?.default)) ??
      (subpath === "." ? pkg.manifest.types : undefined);
    if (typeof target !== "string" || !target.startsWith("./"))
      throw new Error(`Unmapped workspace export: ${source}`);
    const sourcePath = target
      .replace(/^\.\/dist\//, "./src/")
      .replace(/\.d\.ts$/, ".ts")
      .replace(/\.js$/, ".ts");
    const directory = path.join(root, pkg.directory);
    let resolved = path.resolve(directory, sourcePath);
    // A module rewritten to .civet keeps its .js/.d.ts export target.
    if (!(await Bun.file(resolved).exists())) {
      const civet = resolved.replace(/\.ts$/, ".civet");
      if (await Bun.file(civet).exists()) resolved = civet;
    }
    if (
      path.relative(directory, resolved).startsWith("..") ||
      !(await Bun.file(resolved).exists())
    )
      throw new Error(`Missing workspace source: ${source}`);
    return resolved;
  },
  async load(id) {
    if (!civetCompile || !id.endsWith(".civet")) return null;
    const source = await Bun.file(id).text();
    const ts = String(await civetCompile(source, id));
    if (!ts.trim()) throw new Error(`Civet compiled ${id} to nothing; the compiler is unusable`);
    const transformed = await transformWithOxc(ts, id.replace(/\.civet$/, ".ts"));
    return { code: transformed.code, map: transformed.map };
  },
};

const version = cliBuildVersion(root);
const raw = await build({
  configFile: false,
  root,
  logLevel: "info",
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
  plugins: [sourcePlugin],
  ssr: { noExternal: true },
  build: {
    outDir: outdir,
    emptyOutDir: false,
    target: "node22",
    minify: "oxc",
    ssr: true,
    // bun:sqlite is a Bun builtin: the node dist bundle leaves it external, and
    // only the Bun runtime (bun start, the AOT binary) ever reaches the require.
    rolldownOptions: {
      input: {
        cli: "packages/tui/src/index.ts",
        "image-preview-worker": "packages/tui/src/host/image-preview-worker.ts",
        // run_code resolves its sandbox guest beside the bundled caller (ptcWorkerUrl).
        "bun-worker": "packages/harness/src/agent-host/runner/ptc/bun-worker.ts",
        "browser-program-worker":
          "packages/local-runtime-v2/src/service/browser-use/program/browser-program-worker.ts",
        "mcode-tools": "packages/tui/src/cli/mcode-tools-entry.ts",
        "matrix-mcp-stdio": "packages/agent-tools/src/desktop/matrix-mcp-stdio.ts",
      },
      external: [...cliExternalModules, "bun:sqlite"],
      output: {
        format: "esm",
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        banner: location.banner,
      },
    },
  },
});
const result = Array.isArray(raw) ? raw[0] : raw;
const output = result?.output ?? [];
const metafile = { inputs: {}, outputs: {} };
for (const item of output) {
  if (item.type !== "chunk") continue;
  const outputInputs = {};
  for (const [id, mod] of Object.entries(item.modules ?? {})) {
    const cleanId = id.startsWith("\0") ? id.slice(1) : id;
    const relative = cleanId.startsWith(root + path.sep)
      ? path.relative(root, cleanId)
      : cleanId;
    metafile.inputs[relative] ??= { bytes: mod.renderedLength ?? 0 };
    outputInputs[relative] = { bytesInOutput: mod.renderedLength ?? 0 };
  }
  metafile.outputs[item.fileName] = {
    bytes: item.code?.length ?? 0,
    inputs: outputInputs,
  };
}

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
cpSync(path.join(root, "packages/tui/src/cli/mcode-tools-launchers"), path.join(outdir, "internal-bin"), { recursive: true });
for (const name of ["internal-bin/mcode-tools", "mcode-tools.js", "matrix-mcp-stdio.js"])
  chmodSync(path.join(outdir, name), 0o755);
await Bun.write(path.join(outdir, "metafile.json"), JSON.stringify(metafile, null, 2) + "\n");
console.log(
  `Built MiniMax Code ${version} from ${Object.keys(metafile.inputs).length} source files.`,
);

const gitHead = process.env.MCODE_RELEASE_TAG
  ? new TextDecoder().decode(
      Bun.spawnSync(["git", ["rev-parse", "HEAD"]], { cwd: root, stdout: "pipe" }).stdout,
    ).trim()
  : undefined;
await Bun.write(
  path.join(outdir, "package.json"),
  JSON.stringify(
    {
      name: "@minimax-ai/code", version, type: "module", private: true,
      bin: { mcode: "cli.js", "mcode-tools": "mcode-tools.js" },
      ...(gitHead ? { gitHead } : {}),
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
