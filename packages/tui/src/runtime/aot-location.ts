import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  materializeStandaloneDist,
  standaloneDistDirectory,
  standaloneScriptRuntimeShimPath,
  type StandalonePayloadFile,
} from "./standalone-payload.js";

// The AOT executable runs its code from Bun's virtual filesystem, so
// import.meta.url does not name a directory that holds the CLI's assets.
// The build maps import.meta.url, __dirname and require to these globals.
// Two layouts provide the dist tree the globals point into: an installation
// that carries dist/ beside the executable, and a lone executable, which
// materializes the dist tree embedded in its bunfs to a cache directory.
const bun = (globalThis as {
  Bun?: { main?: unknown; which?: (name: string) => string | null };
}).Bun;
const mainPath = typeof bun?.main === "string" ? bun.main : "";
const isAot = /\$bunfs|~BUN|%7EBUN/iu.test(mainPath);
if (isAot) {
  const execDir = dirname(process.execPath);
  const installedDistDir = existsSync(join(execDir, "..", "dist", "bun-worker.js"))
    ? join(execDir, "..", "dist")
    : existsSync(join(execDir, "dist", "bun-worker.js"))
      ? join(execDir, "dist")
      : undefined;
  // standalone-entry.ts plants the payload before importing the application.
  const payloadFiles: StandalonePayloadFile[] = installedDistDir
    ? []
    : ((globalThis as { __mavisStandalonePayloadFiles?: StandalonePayloadFile[] })
        .__mavisStandalonePayloadFiles ?? []);
  if (installedDistDir === undefined && payloadFiles.length === 0) {
    throw new Error("The standalone payload is missing from this executable.");
  }
  const distDir = installedDistDir ?? standaloneDistDirectory();
  const resolveDistDir = (): string =>
    installedDistDir ?? materializeStandaloneDist(payloadFiles);
  const scope = globalThis as typeof globalThis & {
    __mavis_tuiPackageEntryUrl?: string;
    __mavis_tuiDirname?: string;
    __mavis_tuiRequire?: NodeRequire;
    __mavisScriptRuntimeExecutable?: string;
    __mavisStandaloneExecutable?: string;
    __mavisRgBinaryPath?: string;
  };
  let entryUrl: string | undefined;
  Object.defineProperty(scope, "__mavis_tuiPackageEntryUrl", {
    configurable: true,
    enumerable: true,
    get: () => {
      entryUrl ??= pathToFileURL(join(resolveDistDir(), "cli.js")).href;
      return entryUrl;
    },
  });
  Object.defineProperty(scope, "__mavis_tuiDirname", {
    configurable: true,
    enumerable: true,
    get: () => resolveDistDir(),
  });
  scope.__mavis_tuiRequire = createRequire(pathToFileURL(join(distDir, "cli.js")));
  if (installedDistDir) {
    // process.execPath is the compiled CLI, not a JavaScript runtime. Helper
    // scripts (parent-death guardian, MCP stdio servers, miniapps) need Bun.
    scope.__mavisScriptRuntimeExecutable = bun?.which?.("bun") ?? "bun";
  } else {
    Object.defineProperty(scope, "__mavisScriptRuntimeExecutable", {
      configurable: true,
      enumerable: true,
      get: () => {
        materializeStandaloneDist(payloadFiles);
        return standaloneScriptRuntimeShimPath();
      },
    });
    scope.__mavisStandaloneExecutable = process.execPath;
    if (payloadFiles.some((entry) => entry.path === "bin/rg")) {
      Object.defineProperty(scope, "__mavisRgBinaryPath", {
        configurable: true,
        enumerable: true,
        get: () => join(materializeStandaloneDist(payloadFiles), "bin", "rg"),
      });
    }
  }
}
