import { createRequire } from "node:module";
import { currentFileSystem, isMockEnvironmentActive, realFileSystem } from "./effect-environment.js";
import promises from "./effect-fs-promises.js";

type Fs = typeof import("node:fs");
const require = createRequire(import.meta.url);
const realFs = require("node:fs") as Fs;
const repoRoot = process.cwd();
const underRepo = (file: unknown) =>
  typeof file === "string" && (file === repoRoot || file.startsWith(repoRoot + "/"));
const realExists = (file: unknown): boolean => {
  try {
    return typeof file === "string" && realFileSystem().existsSync(file);
  } catch {
    return false;
  }
};
const delegate = (method: string) =>
  (...args: unknown[]) =>
    ((currentFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
const readDelegate = (method: string) =>
  (...args: unknown[]) => {
    try {
      return ((currentFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
    } catch (error) {
      if (
        isMockEnvironmentActive() &&
        (error as NodeJS.ErrnoException)?.code === "ENOENT" &&
        realExists(args[0])
      ) {
        return ((realFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);
      }
      throw error;
    }
  };

export const existsSync: Fs["existsSync"] = ((file: unknown) =>
  currentFileSystem().existsSync(file as never) ||
  (isMockEnvironmentActive() && realExists(file) && realFileSystem().existsSync(file as never))) as Fs["existsSync"];
export const readFileSync: Fs["readFileSync"] = readDelegate("readFileSync") as Fs["readFileSync"];
export const writeFileSync: Fs["writeFileSync"] = ((file: unknown, data: unknown, options?: unknown) => {
  const fs = currentFileSystem();
  if (options && typeof options === "object" && "mode" in options && typeof (options as { mode?: unknown }).mode === "number") {
    const mode = (options as { mode: number }).mode;
    (fs.writeFileSync as unknown as (...a: unknown[]) => void)(file, data, { ...(options as object), mode: 0o666 });
    fs.chmodSync(file as never, mode);
    return;
  }
  (fs.writeFileSync as unknown as (...a: unknown[]) => void)(file, data, options);
}) as Fs["writeFileSync"];
export const appendFileSync: Fs["appendFileSync"] = delegate("appendFileSync") as Fs["appendFileSync"];
export const mkdirSync: Fs["mkdirSync"] = delegate("mkdirSync") as Fs["mkdirSync"];
export const mkdtempSync: Fs["mkdtempSync"] = delegate("mkdtempSync") as Fs["mkdtempSync"];
export const readdirSync: Fs["readdirSync"] = readDelegate("readdirSync") as Fs["readdirSync"];
export const statSync: Fs["statSync"] = readDelegate("statSync") as Fs["statSync"];
export const lstatSync: Fs["lstatSync"] = readDelegate("lstatSync") as Fs["lstatSync"];
export const fstatSync: Fs["fstatSync"] = readDelegate("fstatSync") as Fs["fstatSync"];
export const realpathSync: Fs["realpathSync"] = readDelegate("realpathSync") as Fs["realpathSync"];
export const unlinkSync: Fs["unlinkSync"] = delegate("unlinkSync") as Fs["unlinkSync"];
export const rmSync: Fs["rmSync"] = delegate("rmSync") as Fs["rmSync"];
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
      copyRealPathSync(String(source), String(destination), false);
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
      copyRealPathSync(String(source), String(destination), recursive);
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
export const createWriteStream: Fs["createWriteStream"] = delegate("createWriteStream") as Fs["createWriteStream"];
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
