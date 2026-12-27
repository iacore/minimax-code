import { createRequire } from "node:module";
import { currentFileSystem, isMockEnvironmentActive, realFileSystem } from "./effect-environment.js";

type FsPromises = typeof import("node:fs/promises");
const require = createRequire(import.meta.url);
const realPromises = require("node:fs/promises") as FsPromises;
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
const delegate = (method: keyof FsPromises) =>
  (...args: unknown[]) =>
    ((currentFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
      String(method)
    ])(...args);
const readDelegate = (method: keyof FsPromises) =>
  async (...args: unknown[]) => {
    try {
      return await ((currentFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
        String(method)
      ])(...args);
    } catch (error) {
      if (
        isMockEnvironmentActive() &&
        (error as NodeJS.ErrnoException)?.code === "ENOENT" &&
        realExists(args[0])
      ) {
        return await ((realFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
          String(method)
        ])(...args);
      }
      throw error;
    }
  };

export const readFile: FsPromises["readFile"] = readDelegate("readFile") as FsPromises["readFile"];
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
export const stat: FsPromises["stat"] = readDelegate("stat") as FsPromises["stat"];
export const lstat: FsPromises["lstat"] = readDelegate("lstat") as FsPromises["lstat"];
export const realpath: FsPromises["realpath"] = readDelegate("realpath") as FsPromises["realpath"];
export const rm: FsPromises["rm"] = delegate("rm") as FsPromises["rm"];
export const readdir: FsPromises["readdir"] = readDelegate("readdir") as FsPromises["readdir"];
export const rename: FsPromises["rename"] = delegate("rename") as FsPromises["rename"];
export const chmod: FsPromises["chmod"] = delegate("chmod") as FsPromises["chmod"];
export const access: FsPromises["access"] = readDelegate("access") as FsPromises["access"];
async function copyRealPath(source: string, destination: string, recursive: boolean): Promise<void> {
  const fs = currentFileSystem();
  const real = realFileSystem();
  const info = real.statSync(source);
  if (info.isDirectory()) {
    if (!recursive) throw new Error("EISDIR");
    await fs.promises.mkdir(destination, { recursive: true });
    for (const entry of real.readdirSync(source, { withFileTypes: true })) {
      await copyRealPath(source + "/" + entry.name, destination + "/" + entry.name, true);
    }
    return;
  }
  await fs.promises.mkdir(destination.slice(0, destination.lastIndexOf("/")) || "/", { recursive: true });
  await fs.promises.writeFile(destination, real.readFileSync(source));
}

export const copyFile: FsPromises["copyFile"] = (async (source: unknown, destination: unknown, mode?: unknown) => {
  try {
    await (currentFileSystem().promises.copyFile as unknown as (...a: unknown[]) => Promise<void>)(source, destination, mode);
  } catch (error) {
    if (isMockEnvironmentActive() && (error as NodeJS.ErrnoException)?.code === "ENOENT" && realExists(source)) {
      await copyRealPath(String(source), String(destination), false);
      return;
    }
    throw error;
  }
}) as FsPromises["copyFile"];
export const unlink: FsPromises["unlink"] = delegate("unlink") as FsPromises["unlink"];
export const open: FsPromises["open"] = readDelegate("open") as FsPromises["open"];
export const mkdtemp: FsPromises["mkdtemp"] = delegate("mkdtemp") as FsPromises["mkdtemp"];
export const appendFile: FsPromises["appendFile"] = delegate("appendFile") as FsPromises["appendFile"];
export const cp: FsPromises["cp"] = (async (source: unknown, destination: unknown, options?: unknown) => {
  try {
    await (currentFileSystem().promises.cp as unknown as (...a: unknown[]) => Promise<void>)(source, destination, options);
  } catch (error) {
    if (isMockEnvironmentActive() && (error as NodeJS.ErrnoException)?.code === "ENOENT" && realExists(source)) {
      const recursive = Boolean(options && typeof options === "object" && (options as { recursive?: boolean }).recursive);
      await copyRealPath(String(source), String(destination), recursive);
      return;
    }
    throw error;
  }
}) as FsPromises["cp"];
export const readlink: FsPromises["readlink"] = readDelegate("readlink") as FsPromises["readlink"];
export const symlink: FsPromises["symlink"] = delegate("symlink") as FsPromises["symlink"];
export const link: FsPromises["link"] = delegate("link") as FsPromises["link"];
export const rmdir: FsPromises["rmdir"] = delegate("rmdir") as FsPromises["rmdir"];
export const utimes: FsPromises["utimes"] = delegate("utimes") as FsPromises["utimes"];
export const opendir: FsPromises["opendir"] = readDelegate("opendir") as FsPromises["opendir"];
export const truncate: FsPromises["truncate"] = delegate("truncate") as FsPromises["truncate"];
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
  truncate,
} as unknown as FsPromises;

export default promises;
