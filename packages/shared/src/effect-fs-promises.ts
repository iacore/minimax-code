import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  currentFileSystem,
  isMockEnvironmentActive,
  realFileSystem,
  resolveVirtualRealpath,
} from "./effect-environment.js";

type FsPromises = typeof import("node:fs/promises");
const require = createRequire(import.meta.url);
const realPromises = require("node:fs/promises") as FsPromises;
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
const delegate = (method: keyof FsPromises) =>
  (...args: unknown[]) => {
    assertNameLength(args[0]);
    return ((currentFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
      String(method)
    ])(...args);
  };
const readDelegate = (method: keyof FsPromises) =>
  async (...args: unknown[]) => {
    assertNameLength(args[0]);
    try {
      return await ((currentFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
        String(method)
      ])(...args);
    } catch (error) {
      if (
        isMockEnvironmentActive() &&
        (error as NodeJS.ErrnoException)?.code === "ENOENT"
      ) {
        const fallback = realFallbackPath(args[0], true);
        if (fallback) {
          const realArgs = [fallback, ...args.slice(1)];
          return await ((realFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
            String(method)
          ])(...realArgs);
        }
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
export const realpath: FsPromises["realpath"] = (async (file: unknown) => {
  if (isMockEnvironmentActive()) return resolveVirtualRealpath(toFsPath(file) ?? String(file));
  return realPromises.realpath(file as never);
}) as FsPromises["realpath"];
export const rm: FsPromises["rm"] = (async (file: unknown, options?: unknown) => {
  assertNameLength(file);
  try {
    return await (currentFileSystem().promises.rm as unknown as (...a: unknown[]) => Promise<void>)(
      file,
      options,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if ((code === "EISDIR" || code === "ERR_FS_EISDIR") && isMockEnvironmentActive()) {
      try {
        const info = await currentFileSystem().promises.lstat(file as never);
        if (info.isSymbolicLink()) {
          await currentFileSystem().promises.unlink(file as never);
          return;
        }
      } catch {
        /* fall through to the original error */
      }
    }
    throw error;
  }
}) as FsPromises["rm"];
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
      await copyRealPath(toFsPath(source) ?? String(source), toFsPath(destination) ?? String(destination), false);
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
      await copyRealPath(toFsPath(source) ?? String(source), toFsPath(destination) ?? String(destination), recursive);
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
