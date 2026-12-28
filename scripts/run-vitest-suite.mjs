import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { suiteFiles, repositoryRoot } from "./lib/vitest-suites.mjs";

const name = Bun.argv[2];
if (!name) throw new Error("Usage: bun scripts/run-vitest-suite.mjs <suite>");
const files = suiteFiles(repositoryRoot, name);
const manifestPath = Bun.resolveSync("vitest/package.json", repositoryRoot);
const manifest = await Bun.file(manifestPath).json();
const cli = path.resolve(path.dirname(manifestPath), manifest.bin.vitest);
// Windows runners expose TEMP through an 8.3 alias (RUNNER~1). Native
// fs.watch can abort inside libuv when events use the corresponding long path:
// https://github.com/libuv/libuv/issues/5010. Keep real filesystem watching in
// the tests, but create their temporary fixtures beneath the canonical path.
const environment = { ...Bun.env };
// Product copy follows the host locale, but tests assert a deliberate default
// language and cover localized rendering through explicit locale inputs. Pin
// every locale source before Vitest starts so both workers and subprocesses are
// deterministic on developer machines and in CI.
environment.LANG = "C";
environment.LANGUAGE = "C";
environment.LC_ALL = "C";
environment.LC_MESSAGES = "C";
if (process.platform === "win32") {
  environment.TEMP = environment.TMP = realpathSync.native(tmpdir());
}
const result = Bun.spawnSync(
  [
    process.execPath,
    cli,
    "run",
    "--config",
    "vitest.oss.config.mjs",
    // These suites create many SQLite databases and watched directories. On
    // Windows, concurrent files can exhaust the 5s test budget through I/O
    // contention. Serialize files without relaxing individual test deadlines.
    ...(process.platform === "win32" ? ["--maxWorkers", "1"] : []),
    ...(environment.MCODE_VITEST_INCREMENTAL === "1" ? ["--sinceLastRun"] : []),
    ...files,
  ],
  { stdin: "inherit", stdout: "inherit", stderr: "inherit", cwd: repositoryRoot, env: environment },
);
process.exitCode = result.exitCode ?? 1;
