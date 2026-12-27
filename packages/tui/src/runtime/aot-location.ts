import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// The AOT executable runs its code from Bun's virtual filesystem, so
// import.meta.url does not name a directory that holds the CLI's assets.
// The build maps import.meta.url, __dirname and require to these globals;
// assets and workers are installed beside the executable (bin/cairn -> ../dist).
const bun = (globalThis as {
  Bun?: { main?: unknown; which?: (name: string) => string | null };
}).Bun;
const mainPath = typeof bun?.main === "string" ? bun.main : "";
const isAot = /\$bunfs|~BUN|%7EBUN/iu.test(mainPath);
if (isAot) {
  const execDir = dirname(process.execPath);
  const distDir = existsSync(join(execDir, "..", "dist", "bun-worker.js"))
    ? join(execDir, "..", "dist")
    : existsSync(join(execDir, "dist", "bun-worker.js"))
      ? join(execDir, "dist")
      : execDir;
  const entryUrl = pathToFileURL(join(distDir, "cli.js")).href;
  const scope = globalThis as typeof globalThis & {
    __mavis_tuiPackageEntryUrl?: string;
    __mavis_tuiDirname?: string;
    __mavis_tuiRequire?: NodeRequire;
    __mavisScriptRuntimeExecutable?: string;
  };
  scope.__mavis_tuiPackageEntryUrl = entryUrl;
  scope.__mavis_tuiDirname = distDir;
  scope.__mavis_tuiRequire = createRequire(entryUrl);
  // process.execPath is the compiled CLI, not a JavaScript runtime. Helper
  // scripts (parent-death guardian, MCP stdio servers, miniapps) need Bun.
  scope.__mavisScriptRuntimeExecutable = bun?.which?.("bun") ?? "bun";
}
