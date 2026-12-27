import { createRequire } from "node:module";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  currentFileSystem,
  isMockEnvironmentActive,
  realFileSystem,
  resolveVirtualRealpath,
} from "./effect-environment.js";
import promises from "./effect-fs-promises.js";

type Fs = typeof import("node:fs");
const require = createRequire(import.meta.url);
const realFs = require("node:fs") as Fs;
const NAME_MAX_BYTES = 255;
function toFsPath(file: unknown): string | undefined {
  if (typeof file === "string") return file;
  if (file instanceof URL) {
    try {
      return fileURLToPath(file);
    } catch {
      return undefined;
    }
  }
  return undefined;
}
function assertNameLength(file: unknown): void {
  const target = toFsPath(file);
  if (!target) return;
  for (const segment of target.split("/")) {
    if (Buffer.byteLength(segment) > NAME_MAX_BYTES) {
      const error = new Error(`ENAMETOOLONG: name too long, ${target}`) as NodeJS.ErrnoException;
      error.code = "ENAMETOOLONG";
      error.path = target;
      throw error;
    }
  }
}
const isTempMirrorPath = (target: string): boolean =>
  target === "/tmp" ||
  target.startsWith("/tmp/") ||
  target === "/var/tmp" ||
  target.startsWith("/var/tmp/");
const realExists = (file: unknown): boolean => {
  try {
    const target = toFsPath(file);
    return (
      target !== undefined &&
      !isTempMirrorPath(target) &&
      realFileSystem().existsSync(target)
    );
  } catch {
    return false;
  }
};
function realFallbackPath(file: unknown, allowTemp = false): string | undefined {
  if (!isMockEnvironmentActive()) return undefined;
  const target = toFsPath(file);
  if (!target) return undefined;
  try {
    const resolved = resolveVirtualRealpath(target);
    if (
      (allowTemp || !isTempMirrorPath(resolved)) &&
      realFileSystem().existsSync(resolved)
    ) {
      return resolved;
    }
  } catch {
    /* fall through */
  }
  if (allowTemp && target && realFileSystem().existsSync(target)) return target;
  return realExists(target) ? target : undefined;
}
const delegate = (method: string) =>
  (...args: unknown[]) => {
    assertNameLength(args[0]);
    return ((currentFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
  };
const readDelegate = (method: string) =>
  (...args: unknown[]) => {
    assertNameLength(args[0]);
    try {
      return ((currentFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
    } catch (error) {
      if (
        isMockEnvironmentActive() &&
        (error as NodeJS.ErrnoException)?.code === "ENOENT"
      ) {
        const fallback = realFallbackPath(args[0], true);
        if (fallback) {
          const realArgs = [fallback, ...args.slice(1)];
          return ((realFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...realArgs);
        }
      }
      throw error;
    }
  };

export const existsSync: Fs["existsSync"] = ((file: unknown) => {
  const target = toFsPath(file);
  if (!target) return false;
  try {
    assertNameLength(target);
  } catch {
    return false;
  }
  if (currentFileSystem().existsSync(target as never)) return true;
  if (!isMockEnvironmentActive()) return false;
  const fallback = realFallbackPath(target);
  return fallback !== undefined && realFileSystem().existsSync(fallback);
}) as Fs["existsSync"];
// Write-path fallback: the virtual volume cannot resolve a write whose parent
// chain crosses a symlink it holds into the real tree (memfs ENOTDIR), so a
// write under a mirrored symlinked directory goes to the real filesystem at
// the same path; the next mirror sync copies it back into the volume.
const writeDelegate = (method: string) =>
  (...args: unknown[]) => {
    assertNameLength(args[0]);
    try {
      return ((currentFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (
        isMockEnvironmentActive() &&
        (code === "ENOTDIR" || code === "ENOENT" || code === "EEXIST") &&
        typeof args[0] === "string" &&
        realFs.existsSync(path.dirname(args[0]))
      ) {
        return ((realFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
      }
      throw error;
    }
  };
export const readFileSync: Fs["readFileSync"] = readDelegate("readFileSync") as Fs["readFileSync"];
export const writeFileSync: Fs["writeFileSync"] = ((file: unknown, data: unknown, options?: unknown) => {
  const fs = currentFileSystem();
  const write = (target: unknown, sink: (...a: unknown[]) => void, writeOptions?: unknown) => {
    if (options && typeof options === "object" && "mode" in options && typeof (options as { mode?: unknown }).mode === "number") {
      const mode = (options as { mode: number }).mode;
      sink(target, data, { ...(options as object), mode: 0o666 });
      fs.chmodSync(target as never, mode);
      return;
    }
    sink(target, data, writeOptions);
  };
  try {
    write(file, (...a: unknown[]) => (fs.writeFileSync as unknown as (...a: unknown[]) => void)(...a), options);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (
      isMockEnvironmentActive() &&
      (code === "ENOTDIR" || code === "ENOENT") &&
      typeof file === "string" &&
      realFs.existsSync(path.dirname(file))
    ) {
      write(file, (...a: unknown[]) => (realFs.writeFileSync as unknown as (...a: unknown[]) => void)(...a), options);
      return;
    }
    throw error;
  }
}) as Fs["writeFileSync"];
export const appendFileSync: Fs["appendFileSync"] = writeDelegate("appendFileSync") as Fs["appendFileSync"];
export const mkdirSync: Fs["mkdirSync"] = writeDelegate("mkdirSync") as Fs["mkdirSync"];
export const mkdtempSync: Fs["mkdtempSync"] = delegate("mkdtempSync") as Fs["mkdtempSync"];
export const readdirSync: Fs["readdirSync"] = readDelegate("readdirSync") as Fs["readdirSync"];
export const statSync: Fs["statSync"] = readDelegate("statSync") as Fs["statSync"];
export const lstatSync: Fs["lstatSync"] = readDelegate("lstatSync") as Fs["lstatSync"];
export const fstatSync: Fs["fstatSync"] = readDelegate("fstatSync") as Fs["fstatSync"];
const realpathSyncShim = ((file: unknown) => {
  if (isMockEnvironmentActive()) return resolveVirtualRealpath(toFsPath(file) ?? String(file));
  return realFs.realpathSync(file as never);
}) as Fs["realpathSync"];
// Callers reach for `realpathSync.native` (e.g. permission path identity);
// a missing property would turn every resolvable path into a TypeError.
realpathSyncShim.native = ((file: unknown) => {
  if (isMockEnvironmentActive()) return resolveVirtualRealpath(toFsPath(file) ?? String(file));
  return realFs.realpathSync.native(file as never);
}) as Fs["realpathSync"]["native"];
export const realpathSync: Fs["realpathSync"] = realpathSyncShim;
// Callback-form realpath: promisify(realpath) callers (space/transfer.ts)
// need it as a function; the JS-realpath semantics they rely on are
// realpathSync's, so route through the same shim.
export const realpath: Fs["realpath"] = ((file: unknown, options?: unknown, callback?: unknown) => {
  if (typeof options === "function") {
    return realpathSyncShim(file, options as never);
  }
  const done = callback ?? options;
  if (typeof done !== "function") return realpathSyncShim(file) as never;
  try {
    const resolved = realpathSyncShim(file, typeof options === "object" ? options : undefined);
    (done as (error: null, path: unknown) => void)(null, resolved);
  } catch (error) {
    (done as (error: Error, path?: undefined) => void)(error as Error);
  }
}) as Fs["realpath"];
realpath.native = ((file: unknown, options?: unknown, callback?: unknown) => {
  const done = (typeof options === "function" ? options : callback) as
    | ((error: Error | null, path?: unknown) => void)
    | undefined;
  if (typeof done !== "function") return realFs.realpathSync.native(file as never) as never;
  try {
    const resolved = realFs.realpathSync.native(
      file as never,
      ...(typeof options === "object" ? [options] : []),
    );
    done(null, resolved);
  } catch (error) {
    done(error as Error);
  }
}) as Fs["realpath"]["native"];
export const unlinkSync: Fs["unlinkSync"] = delegate("unlinkSync") as Fs["unlinkSync"];
export const rmSync: Fs["rmSync"] = ((file: unknown, options?: unknown) => {
  assertNameLength(file);
  try {
    return (currentFileSystem().rmSync as unknown as (...a: unknown[]) => void)(file, options);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if ((code === "EISDIR" || code === "ERR_FS_EISDIR") && isMockEnvironmentActive()) {
      try {
        const info = currentFileSystem().lstatSync(file as never);
        if (info.isSymbolicLink()) {
          currentFileSystem().unlinkSync(file as never);
          return;
        }
      } catch {
        /* fall through to the original error */
      }
    }
    throw error;
  }
}) as Fs["rmSync"];
export const rmdirSync: Fs["rmdirSync"] = delegate("rmdirSync") as Fs["rmdirSync"];
export const renameSync: Fs["renameSync"] = delegate("renameSync") as Fs["renameSync"];
function copyRealPathSync(source: string, destination: string, recursive: boolean): void {
  const fs = currentFileSystem();
  const real = realFileSystem();
  const info = real.statSync(source);
  if (info.isDirectory()) {
    if (!recursive) throw new Error("EISDIR");
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of real.readdirSync(source, { withFileTypes: true })) {
      copyRealPathSync(
        source + "/" + entry.name,
        destination + "/" + entry.name,
        true,
      );
    }
    return;
  }
  fs.mkdirSync(destination.slice(0, destination.lastIndexOf("/")) || "/", { recursive: true });
  fs.writeFileSync(destination, real.readFileSync(source));
}

export const copyFileSync: Fs["copyFileSync"] = ((source: unknown, destination: unknown, mode?: unknown) => {
  try {
    (currentFileSystem().copyFileSync as unknown as (...a: unknown[]) => void)(source, destination, mode);
  } catch (error) {
    if (isMockEnvironmentActive() && (error as NodeJS.ErrnoException)?.code === "ENOENT" && realExists(source)) {
      copyRealPathSync(toFsPath(source) ?? String(source), toFsPath(destination) ?? String(destination), false);
      return;
    }
    throw error;
  }
}) as Fs["copyFileSync"];
export const cpSync: Fs["cpSync"] = ((source: unknown, destination: unknown, options?: unknown) => {
  try {
    (currentFileSystem().cpSync as unknown as (...a: unknown[]) => void)(source, destination, options);
  } catch (error) {
    if (isMockEnvironmentActive() && (error as NodeJS.ErrnoException)?.code === "ENOENT" && realExists(source)) {
      const recursive = Boolean(options && typeof options === "object" && (options as { recursive?: boolean }).recursive);
      copyRealPathSync(toFsPath(source) ?? String(source), toFsPath(destination) ?? String(destination), recursive);
      return;
    }
    throw error;
  }
}) as Fs["cpSync"];
export const chmodSync: Fs["chmodSync"] = delegate("chmodSync") as Fs["chmodSync"];
export const fchmodSync: Fs["fchmodSync"] = delegate("fchmodSync") as Fs["fchmodSync"];
export const accessSync: Fs["accessSync"] = readDelegate("accessSync") as Fs["accessSync"];
export const openSync: Fs["openSync"] = readDelegate("openSync") as Fs["openSync"];
export const closeSync: Fs["closeSync"] = delegate("closeSync") as Fs["closeSync"];
export const readSync: Fs["readSync"] = delegate("readSync") as Fs["readSync"];
export const writeSync: Fs["writeSync"] = delegate("writeSync") as Fs["writeSync"];
export const fsyncSync: Fs["fsyncSync"] = delegate("fsyncSync") as Fs["fsyncSync"];
export const ftruncateSync: Fs["ftruncateSync"] = delegate("ftruncateSync") as Fs["ftruncateSync"];
export const truncateSync: Fs["truncateSync"] = delegate("truncateSync") as Fs["truncateSync"];
export const truncate: Fs["truncate"] = delegate("truncate") as Fs["truncate"];
export const readlinkSync: Fs["readlinkSync"] = readDelegate("readlinkSync") as Fs["readlinkSync"];
export const symlinkSync: Fs["symlinkSync"] = delegate("symlinkSync") as Fs["symlinkSync"];
export const linkSync: Fs["linkSync"] = delegate("linkSync") as Fs["linkSync"];
export const utimesSync: Fs["utimesSync"] = delegate("utimesSync") as Fs["utimesSync"];
export const futimesSync: Fs["futimesSync"] = delegate("futimesSync") as Fs["futimesSync"];
export const opendirSync: Fs["opendirSync"] = readDelegate("opendirSync") as Fs["opendirSync"];
export const watch: Fs["watch"] = delegate("watch") as Fs["watch"];
export const watchFile: Fs["watchFile"] = delegate("watchFile") as Fs["watchFile"];
export const unwatchFile: Fs["unwatchFile"] = delegate("unwatchFile") as Fs["unwatchFile"];
export const createReadStream: Fs["createReadStream"] = readDelegate("createReadStream") as Fs["createReadStream"];
export const createWriteStream: Fs["createWriteStream"] = ((file: unknown, options?: unknown) => {
  if (!isMockEnvironmentActive()) return realFs.createWriteStream(file as never, options as never);
  const target = toFsPath(file) ?? String(file);
  const flags =
    typeof options === "string"
      ? options
      : options && typeof options === "object" && typeof (options as { flags?: unknown }).flags === "string"
        ? ((options as { flags: string }).flags)
        : "w";
  const fs = currentFileSystem();
  let fd: number | undefined;
  const ensureOpen = (): number => {
    if (fd === undefined) fd = fs.openSync(target, flags);
    return fd;
  };
  const stream = new Writable({
    write(chunk: unknown, _encoding, callback) {
      try {
        const openFd = ensureOpen();
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        let offset = 0;
        while (offset < buffer.length) {
          offset += fs.writeSync(openFd, buffer, offset, buffer.length - offset);
        }
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    final(callback) {
      try {
        if (fd !== undefined) {
          fs.closeSync(fd);
          fd = undefined;
        }
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    destroy(error, callback) {
      try {
        if (fd !== undefined) {
          fs.closeSync(fd);
          fd = undefined;
        }
      } catch {
        /* ignore close failures on destroy */
      }
      callback(error);
    },
  });
  // Create the file eagerly like Node's write stream does on open.
  try {
    ensureOpen();
  } catch (error) {
    stream.destroy(error as Error);
  }
  return stream as unknown as ReturnType<Fs["createWriteStream"]>;
}) as Fs["createWriteStream"];
export const constants = realFs.constants;
export const Stats = realFs.Stats;
export const Dirent = realFs.Dirent;
export { promises };

const fs = {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  lstatSync,
  fstatSync,
  realpathSync,
  unlinkSync,
  rmSync,
  rmdirSync,
  renameSync,
  copyFileSync,
  cpSync,
  chmodSync,
  fchmodSync,
  accessSync,
  openSync,
  closeSync,
  readSync,
  writeSync,
  fsyncSync,
  ftruncateSync,
  truncateSync,
  truncate,
  readlinkSync,
  symlinkSync,
  linkSync,
  utimesSync,
  futimesSync,
  opendirSync,
  watch,
  watchFile,
  unwatchFile,
  createReadStream,
  createWriteStream,
  constants,
  Stats,
  Dirent,
  promises,
} as unknown as Fs;

export default fs;
