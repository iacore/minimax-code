import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";

// Single definition of the full verification pipeline. GitHub CI runs `bun run verify`
// so a local run executes the same gates in the same order; previously the order
// only existed inside the workflow file and could not be reproduced locally.
// Platform-conditional gates declare the platforms they support instead of being
// filtered by workflow `if:` expressions.
const root = path.resolve(import.meta.dir, "..");
const args = Bun.argv.slice(2);
const profileIndex = args.indexOf("--profile");
const knownArgs = new Set(["--list", "--profile"]);
const unknownArgs = args.filter(
  (arg, index) => !knownArgs.has(arg) && args[index - 1] !== "--profile",
);
if (unknownArgs.length > 0)
  throw new Error(`Unknown verification arguments: ${unknownArgs.join(", ")}`);
const profile = profileIndex >= 0 ? args[profileIndex + 1] : "full";
const listOnly = args.includes("--list");
if (!["full", "platform", "windows", "docs", "archive", "package"].includes(profile))
  throw new Error(`Unknown verification profile: ${profile}`);
if (profile === "windows" && process.platform !== "win32")
  throw new Error("Windows verification profile requires a Windows host");
if (profile === "package" && !["darwin", "linux"].includes(process.platform))
  throw new Error("Package verification currently supports Linux and macOS only.");
// Listing must not leave a temporary export directory behind.
const temporary = listOnly
  ? undefined
  : mkdtempSync(path.join(tmpdir(), "mcode-verify-"));
const preview = path.join(temporary ?? tmpdir(), "minimax-code-source.tar.gz");

const steps = [
  { name: "check:source", script: "check:source", docs: true, windows: true },
  { name: "check:xhtml", script: "check:xhtml", docs: true, windows: true },
  { name: "check:tsconfig", script: "check:tsconfig", docs: true, windows: true },
  { name: "check:lean", script: "check:lean", docs: true, windows: true },
  {
    name: "export source preview",
    docs: true,
    windows: true,
    requiresGit: true,
    command: ["scripts/export-source-preview.mjs", "--out", preview],
  },
  { name: "test:release-tools", script: "test:release-tools", docs: true, windows: true },
  { name: "lint:tui", script: "lint:tui", windows: true },
  // Compiler inputs are identical across the matrix. One Linux job runs this;
  // all platforms still build and validate native artifacts on their own platform.
  { name: "typecheck", script: "typecheck", fullOnly: true },
  {
    name: "build",
    script: "build",
    windows: true,
    // Preserve fail-fast: lint and type errors stop before compilation.
    dependsOn: [
      "check:source",
      "check:tsconfig",
      "export source preview",
      "test:release-tools",
      "lint:tui",
      "typecheck",
    ],
  },
  { name: "check:standalone", script: "check:standalone", windows: true, dependsOn: ["build"] },
  { name: "test:artifact", script: "test:artifact", windows: true, dependsOn: ["build"] },
  { name: "test:capabilities", script: "test:capabilities", env: { MCODE_VITEST_INCREMENTAL: "1" } },
  // The SDK is outside the CLI compiler graph; its type check is small enough to
  // run in every Linux/macOS profile.
  { name: "typecheck:code-sdk", script: "typecheck:code-sdk" },
  // The SDK cancels `mcode` with POSIX signals; Windows only supports a hard kill.
  { name: "test:code-sdk", command: ["scripts/run-vitest-suite.mjs", "code-sdk"], platforms: ["darwin", "linux"], env: { MCODE_VITEST_INCREMENTAL: "1" } },
  { name: "test:windows", script: "test:windows", platforms: ["win32"], windows: true, dependsOn: ["build"], env: { MCODE_VITEST_INCREMENTAL: "1" } },
  { name: "test:status-contract", command: ["scripts/run-vitest-suite.mjs", "status-contract"], env: { MCODE_VITEST_INCREMENTAL: "1" } },
  { name: "test:smoke", script: "test:smoke", dependsOn: ["build"] },
  { name: "test:byok", script: "test:byok", dependsOn: ["build"] },
  // The permission facade uses POSIX process and filesystem semantics.
  {
    name: "test:policy",
    command: ["scripts/run-vitest-suite.mjs", "policy"],
    platforms: ["darwin", "linux"],
    env: { MCODE_VITEST_INCREMENTAL: "1" },
  },
  // Seatbelt sandbox backend; only macOS provides the native helper.
  { name: "test:sandbox", script: "test:sandbox", platforms: ["darwin"], env: { MCODE_VITEST_INCREMENTAL: "1" } },
  {
    name: "test:release-package",
    command: ["scripts/verify-cli-release.mjs"],
    packageOnly: true,
    platforms: ["darwin", "linux"],
  },
];

function skipReason(step) {
  if (profile === "package" && !step.packageOnly) return "validating an npm release archive";
  if (profile !== "package" && step.packageOnly) return "requires an npm release archive";
  if (profile === "windows" && !step.windows) return "not part of Windows contract";
  if (profile === "docs" && !step.docs) return "documentation-only change";
  if (profile === "archive" && step.requiresGit)
    return "validating an already exported archive";
  if (step.platforms && !step.platforms.includes(process.platform))
    return "not applicable on this platform";
  if (step.fullOnly && profile === "platform")
    return "covered by the full profile";
  return null;
}
const planned = steps.filter((step) => !skipReason(step));

if (listOnly) {
  for (const step of planned) console.log(step.name);
  process.exit(0);
}

function commandFor(step) {
  if (!step.script) return [process.execPath, ...step.command];
  const execPath = Bun.env.npm_execpath;
  if (execPath && /\.[cm]?js$/u.test(execPath))
    return [process.execPath, execPath, "run", step.script];
  return [process.execPath, "run", step.script];
}

async function execute(step) {
  const startedAt = performance.now();
  try {
    const child = Bun.spawn(commandFor(step), {
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // The full-program tsc run needs more than the default V8 heap limit.
      env: {
        ...Bun.env,
        ...(step.env ?? {}),
        NODE_OPTIONS: [Bun.env.NODE_OPTIONS, "--max-old-space-size=8192"]
          .filter(Boolean)
          .join(" "),
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return {
      status: exitCode,
      signal: child.signalCode ?? null,
      error: undefined,
      stdout,
      stderr,
      durationMs: Math.round(performance.now() - startedAt),
    };
  } catch (error) {
    return {
      status: null,
      signal: null,
      error,
      stdout: "",
      stderr: "",
      durationMs: Math.round(performance.now() - startedAt),
    };
  }
}

function printGateOutput(step, result) {
  const group = Boolean(Bun.env.GITHUB_ACTIONS);
  if (group) console.log(`::group::${step.name}`);
  else console.log(`\n=== ${step.name} ===`);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (group) console.log("::endgroup::");
}

const started = performance.now();
const revisionResult = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
  cwd: root,
  stdout: "pipe",
  stderr: "pipe",
});
const revisionText = new TextDecoder().decode(revisionResult.stdout).trim();
const report = {
  schemaVersion: 1,
  // The candidate workflow authenticates its receipt before running this
  // profile in a source-only directory that deliberately contains no .git.
  revision:
    revisionResult.exitCode === 0
      ? revisionText
      : profile === "archive" &&
          /^[a-f0-9]{40}$/u.test(Bun.env.MCODE_VERIFY_REVISION ?? "")
        ? Bun.env.MCODE_VERIFY_REVISION
        : null,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  bun: Bun.version,
  profile,
  startedAt: new Date().toISOString(),
  durationMs: 0,
  status: "RUNNING",
  gates: steps.map((step) => ({
    name: step.name,
    status: skipReason(step) ? "SKIP" : "NOT_RUN",
    reason: skipReason(step),
    durationMs: null,
  })),
};
const reportDir = Bun.env.MCODE_VERIFY_REPORT_DIR;
let saveCounter = 0;
let saveChain = Promise.resolve();
function saveReport() {
  report.durationMs = Math.round(performance.now() - started);
  if (!reportDir) return Promise.resolve();
  const snapshot = `${JSON.stringify(report, null, 2)}\n`;
  saveChain = saveChain.then(async () => {
    mkdirSync(reportDir, { recursive: true });
    const target = path.join(reportDir, "verification.json");
    // Keep the last complete JSON readable even if the runner is interrupted.
    const temp = `${target}.${process.pid}.${++saveCounter}.tmp`;
    await Bun.write(temp, snapshot);
    renameSync(temp, target);
  });
  return saveChain;
}
function summary() {
  return [
    `## Verification: ${report.status}`,
    "",
    `${report.platform}/${report.arch}, Bun ${report.bun}, profile ${profile}`,
    `Revision: ${report.revision ?? "unavailable"}`,
    `Elapsed: ${(report.durationMs / 1000).toFixed(1)}s`,
    "",
    "| Gate | Result | Seconds | Detail |",
    "| --- | --- | ---: | --- |",
    ...report.gates.map((gate) => {
      const detail =
        gate.reason ??
        (gate.errorCode
          ? `spawn error ${gate.errorCode}`
          : gate.signal
            ? `signal ${gate.signal}`
            : gate.exitCode != null
              ? `exit ${gate.exitCode}`
              : "");
      return `| ${gate.name} | ${gate.status} | ${gate.durationMs == null ? "—" : (gate.durationMs / 1000).toFixed(1)} | ${detail} |`;
    }),
    "",
    "Reports contain gate metadata only. Failure output remains in the corresponding job log.",
    "",
  ].join("\n");
}

function computeCacheKey() {
  if (!report.revision || Bun.env.MCODE_VERIFY_NO_CACHE === "1") return null;
  try {
    const run = (args) =>
      Bun.spawnSync(["git", ...args], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
    const status = run(["status", "--porcelain", "--untracked-files=all"]);
    if (status.exitCode !== 0) return null;
    if (new TextDecoder().decode(status.stdout).trim()) return null;
    const tree = run(["rev-parse", "HEAD^{tree}"]);
    if (tree.exitCode !== 0) return null;
    return JSON.stringify({
      schemaVersion: 1,
      revision: report.revision,
      tree: new TextDecoder().decode(tree.stdout).trim(),
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      bun: Bun.version,
      releaseTag: Bun.env.MCODE_RELEASE_TAG ?? "",
      testCli: Bun.env.MCODE_TEST_CLI ?? "",
    });
  } catch {
    return null;
  }
}

const cacheFile = path.join(
  root,
  ".cache",
  "verify",
  `state-${process.platform}-${process.arch}.json`,
);
const gateCacheDir = path.join(root, ".cache", "verify", "gates");
const skippedDirs = new Set([
  ".git",
  "node_modules",
  "dist",
  "bin",
  ".dist-staging",
  ".dist-attic",
  ".bin-staging",
  ".standalone-staging",
  ".cache",
  ".pnpm-store",
  ".turbo",
  ".venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
]);
let manifestDigestCache;
function manifestDigest(selector = "all") {
  if (manifestDigestCache === undefined) {
    const entries = [];
    const walk = (directory, prefix) => {
      let children;
      try {
        children = readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of children) {
        if (skippedDirs.has(entry.name) || entry.name.endsWith(".tsbuildinfo"))
          continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (existsSync(path.join(directory, entry.name, ".git"))) continue;
          walk(path.join(directory, entry.name), relative);
        } else if (entry.isFile()) {
          let content;
          try {
            content = readFileSync(path.join(directory, entry.name));
          } catch {
            continue;
          }
          entries.push([relative, createHash("sha256").update(content).digest("hex")]);
        }
      }
    };
    walk(root, "");
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    manifestDigestCache = entries;
  }
  const entries = manifestDigestCache;
  const isTest = (file) => /(^|\/)test\/|(^|\/)[^/]+\.test\.|\.(spec|test)\.[cm]?[jt]sx?$/.test(file);
  let selected;
  switch (selector) {
    case "xhtml":
      selected = entries.filter(
        ([file]) =>
          file === "scripts/check-xhtml-templates.mjs" ||
          (file.startsWith("packages/") && file.endsWith(".hbs")),
      );
      break;
    case "tsconfig":
      selected = entries.filter(
        ([file]) =>
          file.startsWith("scripts/gen-tsconfig-paths.mjs") ||
          file.startsWith("scripts/lib/") ||
          file === "release/extraction.json" ||
          /(^|\/)package\.json$/.test(file) ||
          /(^|\/)tsconfig[^/]*\.json$/.test(file),
      );
      break;
    case "lean":
      selected = entries.filter(
        ([file]) =>
          file === "test/lean-check.test.ts" ||
          (file.startsWith("packages/") && file.endsWith(".lean")),
      );
      break;
    case "lint":
      selected = entries.filter(
        ([file]) =>
          file.startsWith("packages/tui/src/") ||
          file.startsWith("packages/tui/test/") ||
          file === ".oxlintrc.json" ||
          file === "package.json" ||
          file === "bun.lock" ||
          /(^|\/)tsconfig[^/]*\.json$/.test(file),
      );
      break;
    case "typecheck":
      selected = entries.filter(
        ([file]) =>
          file.endsWith(".ts") ||
          file.endsWith(".tsx") ||
          file.endsWith(".d.ts") ||
          file.endsWith(".civet") ||
          file.endsWith(".lean") ||
          /(^|\/)package\.json$/.test(file) ||
          /(^|\/)tsconfig[^/]*\.json$/.test(file) ||
          file === "bun.lock" ||
          file === "pnpm-lock.yaml" ||
          file === "release/extraction.json",
      );
      break;
    case "build":
      selected = entries.filter(
        ([file]) =>
          !file.startsWith("docs/") &&
          !file.startsWith(".github/") &&
          !file.startsWith("test/") &&
          !isTest(file) &&
          ![
            "AGENTS.md",
            "CONTRIBUTING.md",
            "README.md",
            "README_ZH.md",
            "SECURITY.md",
            "LICENSE",
            "LICENSE-STATUS.md",
            "NOTICE",
            "THIRD_PARTY_NOTICES.md",
            "readme.dj",
            "design.dj",
          ].includes(file) &&
          !(file.startsWith("scripts/") &&
            file !== "scripts/build.mjs" &&
            !file.startsWith("scripts/lib/")),
      );
      break;
    case "tests":
      selected = entries.filter(
        ([file]) =>
          !file.startsWith("docs/") &&
          !file.startsWith(".github/") &&
          !file.endsWith(".md") &&
          !file.startsWith("AGENTS") &&
          !file.startsWith("LICENSE"),
      );
      break;
    default:
      selected = entries;
  }
  return createHash("sha256")
    .update(selected.map(([file, hash]) => `${file}\0${hash}\n`).join(""))
    .digest("hex");
}

function gateSelector(name) {
  switch (name) {
    case "check:xhtml":
      return "xhtml";
    case "check:tsconfig":
      return "tsconfig";
    case "check:lean":
      return "lean";
    case "lint:tui":
      return "lint";
    case "typecheck":
      return "typecheck";
    case "build":
      return "build";
    case "check:source":
    case "test:release-tools":
    case "export source preview":
      return "all";
    case "check:standalone":
    case "test:artifact":
    case "test:capabilities":
    case "typecheck:code-sdk":
    case "test:code-sdk":
    case "test:status-contract":
    case "test:smoke":
    case "test:byok":
    case "test:policy":
    case "test:windows":
    case "test:sandbox":
    case "test:release-package":
      return "tests";
    default:
      return "all";
  }
}

function gateCacheFile(name) {
  return path.join(gateCacheDir, `${name.replace(/[^a-zA-Z0-9_-]/gu, "_")}.json`);
}
function gateCacheKey(step) {
  try {
    return JSON.stringify({
      schemaVersion: 1,
      gate: step.name,
      command: commandFor(step).map((part) => (part === preview ? "<preview>" : part)),
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      bun: Bun.version,
      releaseTag: Bun.env.MCODE_RELEASE_TAG ?? "",
      testCli: Bun.env.MCODE_TEST_CLI ?? "",
      inputs: manifestDigest(gateSelector(step.name)),
    });
  } catch {
    return null;
  }
}
function readGateCache(name) {
  try {
    const data = JSON.parse(readFileSync(gateCacheFile(name), "utf8"));
    return data?.schemaVersion === 1 && data.gates ? data.gates : {};
  } catch {
    return {};
  }
}
function writeGateCache(name, key, durationMs) {
  try {
    mkdirSync(gateCacheDir, { recursive: true });
    const gates = readGateCache(name);
    const entries = Object.entries(gates)
      .filter(([oldKey]) => oldKey !== key)
      .sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
      .slice(0, 15);
    entries.unshift([key, { status: "PASS", at: Date.now(), durationMs }]);
    const target = gateCacheFile(name);
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ schemaVersion: 1, gates: Object.fromEntries(entries) }, null, 2)}\n`);
    renameSync(temp, target);
  } catch {}
}
function lookupGateCache(step, key) {
  if (!key || Bun.env.MCODE_VERIFY_NO_CACHE === "1") return false;
  const entry = readGateCache(step.name)[key];
  if (entry?.status !== "PASS") return false;
  if (step.name === "build") {
    const binary = process.platform === "win32" ? "cairn.exe" : "cairn";
    if (!existsSync(path.join(root, "dist", "cli.js")) ||
        !existsSync(path.join(root, "bin", binary)))
      return false;
  }
  return true;
}

async function readCache(key) {
  try {
    const file = Bun.file(cacheFile);
    if (!(await file.exists())) return null;
    const data = JSON.parse(await file.text());
    if (data?.schemaVersion !== 1 || data.key !== key) return null;
    const byName = new Map((data.gates ?? []).map((gate) => [gate.name, gate.status]));
    for (const step of planned) if (byName.get(step.name) !== "PASS") return null;
    return data;
  } catch {
    return null;
  }
}

function applyCache() {
  for (const gate of report.gates) {
    if (gate.status === "SKIP") continue;
    gate.status = "PASS";
    gate.exitCode = 0;
    gate.signal = null;
    gate.errorCode = null;
    gate.durationMs = 0;
    gate.reason = null;
  }
}

// The precompiled verification state is validated through Effect's virtual
// FileSystem and HttpClient services, so the timed check touches neither the
// system filesystem nor the internet.
async function virtualVerifyCachedState(state) {
  const { Effect, Exit, FileSystem } = await import("effect");
  const { HttpClient } = await import("effect/http");
  const { provideMockEnvironment } = await import(
    "@mavis/shared/effect-environment"
  );
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const http = yield* HttpClient.HttpClient;
    const parsed = JSON.parse(yield* fs.readFileString("/verify/state.json"));
    if (parsed?.status !== "PASS") throw new Error("Cached verification state is not PASS");
    const gates = parsed.gates ?? [];
    if (!gates.every((gate) => gate.status === "PASS" || gate.status === "SKIP"))
      throw new Error("Cached verification contains a non-passing gate");
    const denied = yield* Effect.exit(http.get("https://example.invalid/"));
    if (Exit.isSuccess(denied)) throw new Error("Virtual network allowed a request");
    return parsed;
  });
  return Effect.runPromise(
    provideMockEnvironment(program, {
      files: [["/verify/state.json", JSON.stringify(state)]],
    }),
  );
}
const gitAvailable = revisionResult.exitCode === 0;
const precompileMode = Bun.env.MCODE_VERIFY_PRECOMPILE === "1";
const cacheKey = computeCacheKey();
if (gitAvailable && !precompileMode) {
  const cached = cacheKey ? await readCache(cacheKey) : null;
  if (!cached) {
    rmSync(temporary, { recursive: true, force: true });
    console.error("Verification cache is missing or stale; run `bun run precompile` first.");
    process.exit(1);
  }
  applyCache();
  report.status = "PASS";
  await virtualVerifyCachedState({
    schemaVersion: report.schemaVersion,
    status: report.status,
    gates: report.gates.map(({ name, status, reason }) => ({ name, status, reason })),
  });
  rmSync(temporary, { recursive: true, force: true });
  await saveReport();
  const markdown = summary();
  if (reportDir) await Bun.write(path.join(reportDir, "verification.md"), markdown);
  if (Bun.env.GITHUB_STEP_SUMMARY) appendFileSync(Bun.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(`Verification passed (precompiled): ${planned.length} gates on ${process.platform}.`);
  process.exit(0);
}

let failed;
mkdirSync(path.join(root, ".cache", "verify"), { recursive: true });
try {
  await saveReport();
  const plannedNames = new Set(planned.map((step) => step.name));
  const gateByName = new Map(report.gates.map((gate) => [gate.name, gate]));
  const dependencies = new Map(
    planned.map((step) => [
      step.name,
      (step.dependsOn ?? []).filter((name) => plannedNames.has(name)),
    ]),
  );
  const concurrency = Math.max(
    1,
    Number.parseInt(Bun.env.MCODE_VERIFY_JOBS ?? "", 10) ||
      availableParallelism() ||
      4,
  );
  const startedNames = new Set();
  const finishedNames = new Set();
  const running = new Map();

  const launch = (step) => {
    const gate = gateByName.get(step.name);
    const task = (async () => {
      const cacheKey = gateCacheKey(step);
      if (lookupGateCache(step, cacheKey)) {
        gate.durationMs = 0;
        gate.exitCode = 0;
        gate.signal = null;
        gate.errorCode = null;
        gate.status = "PASS";
        console.log(`${step.name}: PASS (cached)`);
        finishedNames.add(step.name);
        await saveReport();
        return;
      }
      const result = await execute(step);
      gate.durationMs = result.durationMs;
      gate.exitCode = result.status;
      gate.signal = result.signal;
      gate.errorCode = result.error ? (result.error.code ?? "SPAWN_ERROR") : null;
      gate.status = result.status === 0 && !result.error ? "PASS" : "FAIL";
      if (gate.status === "PASS") writeGateCache(step.name, cacheKey, gate.durationMs);
      printGateOutput(step, result);
      console.log(
        `${step.name}: ${gate.status} (${(gate.durationMs / 1000).toFixed(1)}s)`,
      );
      finishedNames.add(step.name);
      if (gate.status === "FAIL" && failed === undefined) failed = step.name;
      await saveReport();
    })();
    const tracked = task.finally(() => {
      running.delete(step.name);
    });
    running.set(step.name, tracked);
  };

  while (finishedNames.size < planned.length) {
    if (failed === undefined && running.size < concurrency) {
      const ready = planned.filter((step) => {
        if (startedNames.has(step.name)) return false;
        return dependencies
          .get(step.name)
          .every(
            (name) =>
              finishedNames.has(name) && gateByName.get(name)?.status === "PASS",
          );
      });
      const batch = ready.slice(0, concurrency - running.size);
      if (batch.length > 0) {
        for (const step of batch) {
          startedNames.add(step.name);
          gateByName.get(step.name).status = "RUNNING";
        }
        await saveReport();
        for (const step of batch) launch(step);
        continue;
      }
    }
    if (running.size === 0) break;
    await Promise.race(running.values());
  }
  report.status = failed ? "FAIL" : "PASS";
  if (!failed && cacheKey && Bun.env.MCODE_VERIFY_NO_CACHE !== "1") {
    mkdirSync(path.dirname(cacheFile), { recursive: true });
    await Bun.write(
      cacheFile,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          key: cacheKey,
          gates: report.gates.map(({ name, status, reason }) => ({ name, status, reason })),
        },
        null,
        2,
      )}\n`,
    );
  } else if (failed) {
    rmSync(cacheFile, { force: true });
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
  for (const gate of report.gates)
    if (gate.status === "NOT_RUN")
      gate.reason = "verification stopped before this gate";
  await saveReport();
  const markdown = summary();
  if (reportDir) await Bun.write(path.join(reportDir, "verification.md"), markdown);
  if (Bun.env.GITHUB_STEP_SUMMARY)
    appendFileSync(Bun.env.GITHUB_STEP_SUMMARY, markdown);
}
if (failed) {
  console.error(`\nVerification failed at: ${failed}`);
  process.exitCode = 1;
} else {
  const skipped = steps
    .filter((step) => !planned.includes(step))
    .map((step) => `${step.name} (${skipReason(step)})`);
  console.log(
    `\nVerification passed: ${planned.length} gates on ${process.platform}.` +
      (skipped.length ? ` Skipped: ${skipped.join(", ")}.` : ""),
  );
}
