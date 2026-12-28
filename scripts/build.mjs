import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { copyLocalRuntimeAssets } from "./lib/local-runtime-assets.mjs";
import { shouldCopyTuiRuntimeResource } from "./lib/tui-package-privacy.mjs";
import { TUI_DISABLED_BUILTIN_SKILL_NAMES } from "./lib/builtin-skills.mjs";
import { copyMcodeToolsArtifact } from "./lib/mcode-tools-artifact.mjs";
import { readExtraction } from "./lib/release-metadata.mjs";
import { cliBuildVersion, cliExternalModules } from "./lib/cli-release.mjs";
import { compileLeanFile, loadLean4civet, lean4civetCli } from "./lib/lean4civet.mjs";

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
// Builds into staging directories and swaps them at the very end, so a build
// that dies halfway (killed, interrupted) never corrupts the live dist/ or
// bin/cairn — dist/ is load-bearing: the sandboxed PTC guest spawns from
// dist/bun-worker.js.
const outdir = path.join(root, ".dist-staging");
const binStaging = path.join(root, ".bin-staging");
const binaryName = process.platform === "win32" ? "cairn.exe" : "cairn";
rmSync(outdir, { recursive: true, force: true });
rmSync(binStaging, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
mkdirSync(binStaging, { recursive: true });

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
    const mod = await loadLean4civet();
    if (typeof mod.compile === "function" && (await works(mod.compile))) return mod.compile;
  } catch {}
  // Last resort: the compiled Lean CLI (spawned per file; works without FFI).
  const cli = lean4civetCli;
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
// One compiled copy per Civet source shared by every bundle in this process.
const civetLoadCache = new Map();

// Bundle checked-in workspace sources and resolve npm dependencies from each importer.
// Native and optional platform integrations keep their installed module locations.
const sourcePlugin = {
  name: "standalone-workspace-sources",
  setup(build) {
    build.onResolve({ filter: /.*/ }, async (args) => {
      const source = args.path;
      const importer = args.importer;
      // Civet sources compile through the linked lean4civet compiler; a module
      // rewritten to .civet keeps its .js import specifier (types come from a
      // sibling .d.ts for tsc).
      if (civetCompile && importer && source.startsWith(".") && source.endsWith(".js")) {
        const civet = path.resolve(path.dirname(importer), source.replace(/\.js$/, ".civet"));
        if (await Bun.file(civet).exists()) return { path: civet };
      }
      if (
        source.startsWith(".") ||
        source.startsWith("/") ||
        source.startsWith("\0") ||
        source.startsWith("node:") ||
        source.startsWith("bun:") ||
        source.startsWith("data:")
      ) {
        return undefined;
      }
      const parts = source.split("/");
      const name = source.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
      const pkg = packages.get(name);
      if (!pkg) return undefined;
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
      return { path: resolved };
    });
    build.onLoad({ filter: /\.civet$/ }, async (args) => {
      if (!civetCompile) return undefined;
      const stat = statSync(args.path);
      const key = `${args.path}:${stat.mtimeMs}:${stat.size}`;
      let pending = civetLoadCache.get(key);
      if (!pending) {
        pending = (async () => {
          const source = await Bun.file(args.path).text();
          const ts = String(await civetCompile(source, args.path));
          if (!ts.trim()) throw new Error(`Civet compiled ${args.path} to nothing; the compiler is unusable`);
          return ts;
        })();
        civetLoadCache.set(key, pending);
      }
      return { contents: await pending, loader: "ts" };
    });
    build.onLoad({ filter: /\.lean$/ }, async (args) => ({
      contents: compileLeanFile(args.path),
      loader: "ts",
    }));
  },
};

const version = cliBuildVersion(root);
const commonDefine = {
  __CLI_VERSION__: JSON.stringify(version),
  __CLI_CHANNEL__: '"source"',
  __IS_NPM_BUILD__: "true",
  __BUILD_PROFILE__: '"tui"',
  __TUI_BUILD_ENV__: '"prod"',
  __TUI_BUILD_VARIANT__: '"standard"',
  __TUI_NPM_DIST_TAG__: '"latest"',
};
const external = [...cliExternalModules, "bun:sqlite"];

function reportLogs(result, label) {
  for (const log of result.logs ?? []) {
    if (log.level === "error" || !result.success) console.error(String(log));
  }
  if (!result.success) throw new Error(`${label} build failed`);
}

const piRequire = createRequire(
  path.join(root, "third_party/pi-mono/packages/coding-agent/package.json"),
);

// The standalone payload: the dist tree a lone AOT executable materializes
// into its cache directory. The AOT build embeds every file below into its
// bunfs through generated asset imports.
const payloadStaging = path.join(root, ".standalone-staging");
const payloadDist = path.join(payloadStaging, "dist");
rmSync(payloadStaging, { recursive: true, force: true });
mkdirSync(payloadDist, { recursive: true });
// Two builds at a time: enough to overlap compilation without starving the
// other verification gates that run beside build in `bun run verify`.
const BUILD_CONCURRENCY = 2;
async function mapLimited(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}
await mapLimited(
  [
    path.join(root, "packages/harness/src/agent-host/runner/ptc/bun-worker.ts"),
    path.join(root, "packages/local-runtime-v2/src/service/browser-use/program/browser-program-worker.ts"),
    path.join(root, "packages/tui/src/host/image-preview-worker.ts"),
    path.join(root, "packages/tui/src/cli/mcode-tools-entry.ts"),
    path.join(root, "packages/agent-tools/src/desktop/matrix-mcp-stdio.ts"),
  ],
  BUILD_CONCURRENCY,
  async (entrypoint) => {
    const payloadResult = await Bun.build({
      entrypoints: [entrypoint],
      outdir: payloadDist,
      target: "bun",
      format: "esm",
      splitting: false,
      minify: true,
      define: commonDefine,
      plugins: [sourcePlugin],
      external,
    });
    reportLogs(payloadResult, "Standalone payload bundle");
  },
);
renameSync(path.join(payloadDist, "mcode-tools-entry.js"), path.join(payloadDist, "mcode-tools.js"));
copyLocalRuntimeAssets({
  repositoryRoot: root,
  outputDir: payloadDist,
  filter: shouldCopyTuiRuntimeResource,
  excludedBuiltinSkillNames: TUI_DISABLED_BUILTIN_SKILL_NAMES,
});
cpSync(path.join(root, "packages/tui/configs"), path.join(payloadDist, "configs"), { recursive: true });
if (process.platform === "darwin" || process.platform === "win32") {
  cpSync(
    path.join(root, "packages/tui/native", process.platform),
    path.join(payloadDist, "native", process.platform),
    { recursive: true },
  );
}
const vendorSource = path.join(root, "third_party/sandbox-runtime/vendor");
cpSync(
  path.join(vendorSource, "java-proxy-agent"),
  path.join(payloadDist, "vendor/java-proxy-agent"),
  { recursive: true },
);
if (process.platform === "linux") {
  cpSync(
    path.join(vendorSource, "seccomp", process.arch),
    path.join(payloadDist, "vendor/seccomp", process.arch),
    { recursive: true },
  );
} else if (process.platform === "win32") {
  cpSync(
    path.join(vendorSource, "srt-win", process.arch),
    path.join(payloadDist, "vendor/srt-win", process.arch),
    { recursive: true },
  );
}
cpSync(
  piRequire.resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm"),
  path.join(payloadDist, "photon_rs_bg.wasm"),
);
await copyMcodeToolsArtifact(root, payloadDist);
cpSync(
  path.join(root, "packages/tui/src/cli/mcode-tools-launchers"),
  path.join(payloadDist, "internal-bin"),
  { recursive: true },
);
chmodSync(path.join(payloadDist, "internal-bin/mcode-tools"), 0o755);
const rgBinary = Bun.which("rg");
if (rgBinary) {
  mkdirSync(path.join(payloadDist, "bin"), { recursive: true });
  cpSync(rgBinary, path.join(payloadDist, "bin/rg"));
  chmodSync(path.join(payloadDist, "bin/rg"), 0o755);
}
const payloadFiles = [];
const collectPayload = (directory, relative) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryRelative = relative === "" ? entry.name : `${relative}/${entry.name}`;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) collectPayload(absolute, entryRelative);
    else if (entry.isFile())
      payloadFiles.push({
        path: entryRelative,
        sha256: createHash("sha256").update(readFileSync(absolute)).digest("hex"),
        mode: statSync(absolute).mode & 0o777,
      });
  }
};
collectPayload(payloadDist, "");
payloadFiles.sort((a, b) => a.path.localeCompare(b.path));
const payloadModule = [
  ...payloadFiles.map(
    (entry, index) =>
      `import f${index} from ${JSON.stringify(path.join(payloadDist, entry.path))} with { type: "file" };`,
  ),
  `export const standaloneFiles = [`,
  ...payloadFiles.map(
    (entry, index) =>
      `  { path: ${JSON.stringify(entry.path)}, sha256: ${JSON.stringify(entry.sha256)}, mode: ${entry.mode}, file: f${index} },`,
  ),
  `];`,
].join("\n");

const standalonePayloadPlugin = (contents) => ({
  name: "standalone-payload",
  setup(build) {
    build.onResolve({ filter: /^standalone:payload$/ }, () => ({
      path: "standalone:payload",
      namespace: "standalone-payload",
    }));
    build.onLoad({ filter: /.*/, namespace: "standalone-payload" }, () => ({
      contents,
      loader: "ts",
    }));
  },
});

const metafile = { inputs: {}, outputs: {} };
function normalizeInput(input) {
  const clean = input.startsWith("\0") ? input.slice(1) : input;
  if (path.isAbsolute(clean)) return path.relative(root, clean);
  return clean.replace(/^\.\//, "");
}
function mergeMetafile(result, outputRenames = {}) {
  const meta = result.metafile;
  if (!meta) return;
  for (const [input, info] of Object.entries(meta.inputs)) {
    const relative = normalizeInput(input);
    metafile.inputs[relative] ??= { bytes: info.bytes };
  }
  for (const [output, info] of Object.entries(meta.outputs)) {
    const relative = output.replace(/^\.\//, "");
    const base = path.isAbsolute(relative) ? path.basename(relative) : path.basename(relative);
    const name = outputRenames[base] ?? base;
    const inputs = {};
    for (const [input, details] of Object.entries(info.inputs)) {
      inputs[normalizeInput(input)] = { bytesInOutput: details.bytesInOutput };
    }
    metafile.outputs[name] = { bytes: info.bytes, inputs };
  }
}

const buildAot = () => Bun.build({
  entrypoints: [path.join(root, "packages/tui/src/standalone-entry.ts")],
  tsconfig: path.join(root, "tsconfig.standalone.json"),
  target: "bun",
  format: "esm",
  minify: true,
  define: {
    ...commonDefine,
    "import.meta.url": "globalThis.__mavis_tuiPackageEntryUrl",
    __dirname: "globalThis.__mavis_tuiDirname",
  },
  plugins: [sourcePlugin, standalonePayloadPlugin(payloadModule)],
  // A lone executable embeds the npm modules an installation resolves from
  // node_modules; @vscode/ripgrep stays external because its JS bakes the
  // build machine's module path into rgPath (the embedded bin/rg wins).
  external: ["bun:sqlite", "@vscode/ripgrep"],
  metafile: true,
  compile: {
    aot: true,
    aotHarden: ["proof-checks"],
    aotAllowCodeFromDisk: true,
    outfile: path.join(binStaging, binaryName),
  },
});
const buildJobs = [
  {
    label: "AOT",
    run: buildAot,
  },
  ...[
    path.join(root, "packages/tui/src/index.ts"),
    path.join(root, "packages/tui/src/host/image-preview-worker.ts"),
    // run_code resolves its sandbox guest beside the bundled caller (ptcWorkerUrl).
    path.join(root, "packages/harness/src/agent-host/runner/ptc/bun-worker.ts"),
    path.join(
      root,
      "packages/local-runtime-v2/src/service/browser-use/program/browser-program-worker.ts",
    ),
    path.join(root, "packages/tui/src/cli/mcode-tools-entry.ts"),
    path.join(root, "packages/agent-tools/src/desktop/matrix-mcp-stdio.ts"),
  ].map((entrypoint) => ({
    label: "Bundle",
    run: () =>
      Bun.build({
        entrypoints: [entrypoint],
        outdir,
        target: "bun",
        format: "esm",
        splitting: false,
        minify: true,
        define: commonDefine,
        plugins: [sourcePlugin],
        external,
        metafile: true,
      }),
  })),
];
const buildResults = await mapLimited(buildJobs, BUILD_CONCURRENCY, async (job) => {
  const result = await job.run();
  reportLogs(result, job.label);
  return result;
});
for (const result of buildResults) mergeMetafile(result);
for (const [from, to] of [
  ["index.js", "cli.js"],
  ["mcode-tools-entry.js", "mcode-tools.js"],
]) {
  const source = path.join(outdir, from);
  if (!existsSync(source)) throw new Error(`Missing bundle output ${from}`);
  renameSync(source, path.join(outdir, to));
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

cpSync(
  piRequire.resolve("@silvia-odwyer/photon-node/photon_rs_bg.wasm"),
  path.join(outdir, "photon_rs_bg.wasm"),
);

// The atomic swap, last: everything above wrote into the staging directories.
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
const binDir = path.join(root, "bin");
mkdirSync(binDir, { recursive: true });
const stagedBinary = path.join(binStaging, binaryName);
const liveBinary = path.join(binDir, binaryName);
if (!existsSync(stagedBinary)) throw new Error(`AOT binary was not produced at ${stagedBinary}`);
renameSync(stagedBinary, liveBinary);
chmodSync(liveBinary, 0o755);
rmSync(binStaging, { recursive: true, force: true });
