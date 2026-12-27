import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

declare const __CLI_VERSION__: string | undefined;

export type StandalonePayloadFile = {
  readonly path: string;
  readonly sha256: string;
  readonly mode: number;
  /** bunfs location of the file inside the compiled executable. */
  readonly file: string;
};

function payloadVersion(): string {
  return typeof __CLI_VERSION__ === "string" && __CLI_VERSION__.length > 0 ? __CLI_VERSION__ : "unknown";
}

function cacheRoot(): string {
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  if (xdg !== undefined && xdg !== "" && xdg.startsWith("/")) return join(xdg, "mcode");
  const home = process.env.HOME?.trim();
  if (home !== undefined && home !== "" && home.startsWith("/")) return join(home, ".cache", "mcode");
  return join(tmpdir(), "mcode");
}

/** Where a lone compiled executable materializes its embedded dist tree. */
export function standaloneDistDirectory(): string {
  return join(cacheRoot(), "standalone", payloadVersion());
}

export function standaloneScriptRuntimeShimPath(directory: string = standaloneDistDirectory()): string {
  return join(directory, "runtime-shim");
}

function verified(destination: string, entry: StandalonePayloadFile): boolean {
  try {
    const stats = statSync(destination);
    if (!stats.isFile() || (stats.mode & 0o777) !== entry.mode) return false;
    return createHash("sha256").update(readFileSync(destination)).digest("hex") === entry.sha256;
  } catch {
    return false;
  }
}

function writeFileAtomically(destination: string, bytes: Buffer, mode: number): void {
  const staged = `${destination}.tmp-${process.pid}`;
  writeFileSync(staged, bytes);
  chmodSync(staged, mode);
  renameSync(staged, destination);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

let materializedDirectory: string | undefined;

/**
 * Writes the embedded dist tree to the cache directory and verifies every
 * file against its build-time sha256. Children spawn these files, so a
 * partially written file must never be observable: each file lands through a
 * rename.
 */
export function materializeStandaloneDist(files: readonly StandalonePayloadFile[]): string {
  if (materializedDirectory !== undefined) return materializedDirectory;
  const directory = standaloneDistDirectory();
  for (const entry of files) {
    if (entry.path.includes("..") || !entry.path.startsWith("assets/") && !entry.path.startsWith("bin/") &&
        !entry.path.startsWith("configs/") && !entry.path.startsWith("embedded/") &&
        !entry.path.startsWith("internal-bin/") && !entry.path.startsWith("vendor/") &&
        !/^[-.\w]+\.(js|wasm|md|gz)$/.test(entry.path)) {
      throw new Error(`Refusing to materialize unexpected payload path: ${entry.path}`);
    }
    const destination = join(directory, entry.path);
    if (verified(destination, entry)) continue;
    mkdirSync(dirname(destination), { recursive: true });
    const bytes = readFileSync(entry.file);
    if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
      throw new Error(`Embedded payload file ${entry.path} failed its integrity check.`);
    }
    writeFileAtomically(destination, bytes, entry.mode);
  }
  // The shim turns this executable into the JavaScript runtime every child
  // spawn expects: `<shim> script.js args...` becomes `cairn --run-module ...`.
  const shim = standaloneScriptRuntimeShimPath(directory);
  const shimContent = `#!/bin/sh\nexec ${shellQuote(process.execPath)} --run-module "$@"\n`;
  if (!existsSync(shim) || readFileSync(shim, "utf8") !== shimContent) {
    writeFileAtomically(shim, Buffer.from(shimContent, "utf8"), 0o755);
  }
  materializedDirectory = directory;
  return directory;
}
