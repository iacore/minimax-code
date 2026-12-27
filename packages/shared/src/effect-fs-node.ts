import { createRequire } from "node:module";
import { currentFileSystem } from "./effect-environment.js";
import promises from "./effect-fs-promises.js";

type Fs = typeof import("node:fs");
const require = createRequire(import.meta.url);
const realFs = require("node:fs") as Fs;
const delegate = (method: string) =>
  (...args: unknown[]) =>
    ((currentFileSystem() as unknown as Record<string, (...a: unknown[]) => unknown>)[method])(...args);

export const existsSync: Fs["existsSync"] = delegate("existsSync") as Fs["existsSync"];
export const readFileSync: Fs["readFileSync"] = delegate("readFileSync") as Fs["readFileSync"];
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
export const readdirSync: Fs["readdirSync"] = delegate("readdirSync") as Fs["readdirSync"];
export const statSync: Fs["statSync"] = delegate("statSync") as Fs["statSync"];
export const lstatSync: Fs["lstatSync"] = delegate("lstatSync") as Fs["lstatSync"];
export const fstatSync: Fs["fstatSync"] = delegate("fstatSync") as Fs["fstatSync"];
export const realpathSync: Fs["realpathSync"] = delegate("realpathSync") as Fs["realpathSync"];
export const unlinkSync: Fs["unlinkSync"] = delegate("unlinkSync") as Fs["unlinkSync"];
export const rmSync: Fs["rmSync"] = delegate("rmSync") as Fs["rmSync"];
export const rmdirSync: Fs["rmdirSync"] = delegate("rmdirSync") as Fs["rmdirSync"];
export const renameSync: Fs["renameSync"] = delegate("renameSync") as Fs["renameSync"];
export const copyFileSync: Fs["copyFileSync"] = delegate("copyFileSync") as Fs["copyFileSync"];
export const cpSync: Fs["cpSync"] = delegate("cpSync") as Fs["cpSync"];
export const chmodSync: Fs["chmodSync"] = delegate("chmodSync") as Fs["chmodSync"];
export const fchmodSync: Fs["fchmodSync"] = delegate("fchmodSync") as Fs["fchmodSync"];
export const accessSync: Fs["accessSync"] = delegate("accessSync") as Fs["accessSync"];
export const openSync: Fs["openSync"] = delegate("openSync") as Fs["openSync"];
export const closeSync: Fs["closeSync"] = delegate("closeSync") as Fs["closeSync"];
export const readSync: Fs["readSync"] = delegate("readSync") as Fs["readSync"];
export const writeSync: Fs["writeSync"] = delegate("writeSync") as Fs["writeSync"];
export const fsyncSync: Fs["fsyncSync"] = delegate("fsyncSync") as Fs["fsyncSync"];
export const ftruncateSync: Fs["ftruncateSync"] = delegate("ftruncateSync") as Fs["ftruncateSync"];
export const truncateSync: Fs["truncateSync"] = delegate("truncateSync") as Fs["truncateSync"];
export const readlinkSync: Fs["readlinkSync"] = delegate("readlinkSync") as Fs["readlinkSync"];
export const symlinkSync: Fs["symlinkSync"] = delegate("symlinkSync") as Fs["symlinkSync"];
export const linkSync: Fs["linkSync"] = delegate("linkSync") as Fs["linkSync"];
export const utimesSync: Fs["utimesSync"] = delegate("utimesSync") as Fs["utimesSync"];
export const futimesSync: Fs["futimesSync"] = delegate("futimesSync") as Fs["futimesSync"];
export const opendirSync: Fs["opendirSync"] = delegate("opendirSync") as Fs["opendirSync"];
export const watch: Fs["watch"] = delegate("watch") as Fs["watch"];
export const watchFile: Fs["watchFile"] = delegate("watchFile") as Fs["watchFile"];
export const unwatchFile: Fs["unwatchFile"] = delegate("unwatchFile") as Fs["unwatchFile"];
export const createReadStream: Fs["createReadStream"] = delegate("createReadStream") as Fs["createReadStream"];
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
