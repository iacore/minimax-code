import { createRequire } from "node:module";
import { currentFileSystem } from "./effect-environment.js";

type FsPromises = typeof import("node:fs/promises");
const require = createRequire(import.meta.url);
const realPromises = require("node:fs/promises") as FsPromises;
const delegate = (method: keyof FsPromises) =>
  (...args: unknown[]) =>
    ((currentFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
      String(method)
    ])(...args);

export const readFile: FsPromises["readFile"] = delegate("readFile") as FsPromises["readFile"];
export const writeFile: FsPromises["writeFile"] = (async (file: unknown, data: unknown, options?: unknown) => {
  const fs = currentFileSystem();
  if (options && typeof options === "object" && "mode" in options && typeof (options as { mode?: unknown }).mode === "number") {
    const mode = (options as { mode: number }).mode;
    await (fs.promises.writeFile as unknown as (...a: unknown[]) => Promise<void>)(file, data, { ...(options as object), mode: 0o666 });
    await fs.promises.chmod(file as never, mode);
    return;
  }
  await (fs.promises.writeFile as unknown as (...a: unknown[]) => Promise<void>)(file, data, options);
}) as FsPromises["writeFile"];
export const mkdir: FsPromises["mkdir"] = delegate("mkdir") as FsPromises["mkdir"];
export const stat: FsPromises["stat"] = delegate("stat") as FsPromises["stat"];
export const lstat: FsPromises["lstat"] = delegate("lstat") as FsPromises["lstat"];
export const realpath: FsPromises["realpath"] = delegate("realpath") as FsPromises["realpath"];
export const rm: FsPromises["rm"] = delegate("rm") as FsPromises["rm"];
export const readdir: FsPromises["readdir"] = delegate("readdir") as FsPromises["readdir"];
export const rename: FsPromises["rename"] = delegate("rename") as FsPromises["rename"];
export const chmod: FsPromises["chmod"] = delegate("chmod") as FsPromises["chmod"];
export const access: FsPromises["access"] = delegate("access") as FsPromises["access"];
export const copyFile: FsPromises["copyFile"] = delegate("copyFile") as FsPromises["copyFile"];
export const unlink: FsPromises["unlink"] = delegate("unlink") as FsPromises["unlink"];
export const open: FsPromises["open"] = delegate("open") as FsPromises["open"];
export const mkdtemp: FsPromises["mkdtemp"] = delegate("mkdtemp") as FsPromises["mkdtemp"];
export const appendFile: FsPromises["appendFile"] = delegate("appendFile") as FsPromises["appendFile"];
export const cp: FsPromises["cp"] = delegate("cp") as FsPromises["cp"];
export const readlink: FsPromises["readlink"] = delegate("readlink") as FsPromises["readlink"];
export const symlink: FsPromises["symlink"] = delegate("symlink") as FsPromises["symlink"];
export const link: FsPromises["link"] = delegate("link") as FsPromises["link"];
export const rmdir: FsPromises["rmdir"] = delegate("rmdir") as FsPromises["rmdir"];
export const utimes: FsPromises["utimes"] = delegate("utimes") as FsPromises["utimes"];
export const opendir: FsPromises["opendir"] = delegate("opendir") as FsPromises["opendir"];
export const constants = realPromises.constants;

const promises = {
  readFile,
  writeFile,
  mkdir,
  stat,
  lstat,
  realpath,
  rm,
  readdir,
  rename,
  chmod,
  access,
  copyFile,
  unlink,
  open,
  mkdtemp,
  appendFile,
  cp,
  readlink,
  symlink,
  link,
  rmdir,
  utimes,
  opendir,
} as unknown as FsPromises;

export default promises;
