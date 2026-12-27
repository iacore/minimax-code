import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  currentFileSystem,
  isMockEnvironmentActive,
  isVirtualDeleted,
  markVirtualDeleted,
  markVirtualWritten,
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
  // The host deleted this virtual path; a real mirror copy of it is stale.
  if (isVirtualDeleted(target)) return undefined;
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
// Write-path fallback: the virtual volume cannot resolve a write whose parent
// chain crosses a symlink it holds into the real tree (memfs ENOTDIR), so a
// write under a mirrored symlinked directory goes to the real filesystem at
// the same path; the next mirror sync copies it back into the volume.
const hasVirtualSymlinkAncestor = (file: string): boolean => {
  const fs = currentFileSystem();
  let current = path.dirname(file);
  for (let depth = 0; depth < 40; depth += 1) {
    // A symlink whose target is missing from the volume reads as ENOENT on
    // lstat; the real mirror of the same path keeps the link, so check both.
    for (const candidate of [
      () => fs.lstatSync(current as never),
      () => realFileSystem().lstatSync(current as never),
    ]) {
      try {
        const info = candidate();
        if (info?.isSymbolicLink()) return true;
      } catch {
        /* missing segment: keep walking up */
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  return false;
};
/**
 * Resolves `file` through virtual and real symlinks. Unlike
 * `resolveVirtualRealpath`, segments missing from BOTH sides are joined
 * lexically onto the resolved prefix, so a not-yet-existing write target
 * under a virtual symlink still resolves to its real destination.
 */
const resolveWriteTarget = (file: string): string => {
  let prefix = "/";
  for (const segment of file.split("/").filter(Boolean)) {
    const candidate = path.join(prefix, segment);
    let info: import("node:fs").Stats | undefined;
    try {
      info = currentFileSystem().lstatSync(candidate as never);
    } catch {
      try {
        info = realFileSystem().lstatSync(candidate as never);
      } catch {
        info = undefined;
      }
    }
    if (info?.isSymbolicLink()) {
      let link = "";
      try {
        link = currentFileSystem().readlinkSync(candidate as never);
      } catch {
        link = realFileSystem().readlinkSync(candidate as never);
      }
      prefix = path.isAbsolute(link) ? link : path.resolve(prefix, link);
      continue;
    }
    prefix = candidate;
  }
  return prefix;
};
/**
 * Drops the real temp-mirror copy of a host-deleted path. The mirror lives at
 * the same absolute path under the temp bases, and the next real-to-virtual
 * sync (a lock acquisition, for example) would otherwise copy the stale bytes
 * back into the volume: a recreated directory clears the deletion record, so
 * only the real side can keep the deletion authoritative.
 */
const removeRealMirrorCopy = (target: unknown): void => {
  if (!isMockEnvironmentActive()) return;
  const file = toFsPath(target);
  if (!file || !isTempMirrorPath(file)) return;
  try {
    realFileSystem().rmSync(file, { recursive: true, force: true });
  } catch {
    /* best effort: the volume deletion stays authoritative */
  }
};
const writeDelegate = (method: keyof FsPromises) =>
  (async (...args: unknown[]) => {
    assertNameLength(args[0]);
    try {
      const result = await ((currentFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
        String(method)
      ])(...args);
      const written = toFsPath(args[0]);
      if (written !== undefined) markVirtualWritten(written);
      return result;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      const file = toFsPath(args[0]);
      if (
        isMockEnvironmentActive() &&
        (code === "ENOTDIR" || code === "ENOENT" || code === "EEXIST") &&
        file !== undefined &&
        hasVirtualSymlinkAncestor(file)
      ) {
        // Resolve the virtual symlink chain to its real destination and write
        // there: the volume cannot mkdir through its own dangling link.
        const resolved = resolveWriteTarget(file);
        if (resolved !== file) {
          // The resolved real destination may exist only in the volume; its
          // parent chain is created on the real tree first.
          realFileSystem().mkdirSync(path.dirname(resolved), { recursive: true });
          return await ((realFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
            String(method)
          ])(resolved, ...args.slice(1));
        }
      }
      throw error;
    }
  }) as FsPromises[typeof method];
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
        ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "")
      ) {
        const fallback = realFallbackPath(args[0], true);
        if (fallback) {
          const realArgs = [fallback, ...args.slice(1)];
          return await ((realFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
            String(method)
          ])(...realArgs);
        }
        // A write that landed on the real side of a virtual symlink is read
        // back through the resolved destination, not the volume.
        const file = toFsPath(args[0]);
        if (file !== undefined && hasVirtualSymlinkAncestor(file)) {
          const resolved = resolveWriteTarget(file);
          if (resolved !== file) {
            return await ((realFileSystem().promises as unknown as Record<string, (...a: unknown[]) => unknown>)[
              String(method)
            ])(resolved, ...args.slice(1));
          }
        }
      }
      throw error;
    }
  };

export const readFile: FsPromises["readFile"] = readDelegate("readFile") as FsPromises["readFile"];
export const writeFile: FsPromises["writeFile"] = (async (file: unknown, data: unknown, options?: unknown) => {
  const fs = currentFileSystem();
  const write = async (target: unknown, sink: typeof fs.promises.writeFile, writeOptions?: unknown) => {
    if (options && typeof options === "object" && "mode" in options && typeof (options as { mode?: unknown }).mode === "number") {
      const mode = (options as { mode: number }).mode;
      await (sink as unknown as (...a: unknown[]) => Promise<void>)(target, data, { ...(options as object), mode: 0o666 });
      await fs.promises.chmod(target as never, mode);
      return;
    }
    await (sink as unknown as (...a: unknown[]) => Promise<void>)(target, data, writeOptions);
  };
  try {
    await write(file, fs.promises.writeFile, options);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    const target = toFsPath(file);
    if (
      isMockEnvironmentActive() &&
      (code === "ENOTDIR" || code === "ENOENT") &&
      target !== undefined &&
      hasVirtualSymlinkAncestor(target)
    ) {
      const resolved = resolveWriteTarget(target);
      realFileSystem().mkdirSync(path.dirname(resolved), { recursive: true });
      await write(resolved, realFileSystem().promises.writeFile, options);
      return;
    }
    throw error;
  }
}) as FsPromises["writeFile"];
export const mkdir: FsPromises["mkdir"] = writeDelegate("mkdir") as FsPromises["mkdir"];
export const stat: FsPromises["stat"] = readDelegate("stat") as FsPromises["stat"];
export const lstat: FsPromises["lstat"] = readDelegate("lstat") as FsPromises["lstat"];
export const realpath: FsPromises["realpath"] = (async (file: unknown) => {
  if (isMockEnvironmentActive()) return resolveVirtualRealpath(toFsPath(file) ?? String(file));
  return realPromises.realpath(file as never);
}) as FsPromises["realpath"];
export const rm: FsPromises["rm"] = (async (file: unknown, options?: unknown) => {
  assertNameLength(file);
  try {
    const result = await (currentFileSystem().promises.rm as unknown as (...a: unknown[]) => Promise<void>)(
      file,
      options,
    );
    const removed = toFsPath(file);
    if (removed !== undefined) {
      markVirtualDeleted(removed);
      removeRealMirrorCopy(removed);
    }
    return result;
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
export const link: FsPromises["link"] = (async (from: unknown, to: unknown) => {
  assertNameLength(from);
  assertNameLength(to);
  await (currentFileSystem().promises.link as unknown as (...a: unknown[]) => Promise<void>)(
    from,
    to,
  );
  // A hard link created under a virtual symlink reads back only through the
  // real mirror (the volume cannot resolve a symlink to a linked inode);
  // mirror the bytes to the resolved destination so reads and spawned
  // children see the same file.
  if (!isMockEnvironmentActive()) return;
  const source = toFsPath(from);
  const destination = toFsPath(to);
  if (!source || !destination) return;
  const resolvedSource = resolveWriteTarget(source);
  const resolvedDestination = resolveWriteTarget(destination);
  if (resolvedSource === resolvedDestination || resolvedDestination === destination) return;
  try {
    realFileSystem().mkdirSync(path.dirname(resolvedDestination), { recursive: true });
    await realFileSystem().promises.writeFile(
      resolvedDestination,
      await (currentFileSystem().promises.readFile as unknown as (p: string) => Promise<Buffer>)(source),
    );
  } catch {
    /* best-effort mirror; the volume copy remains authoritative */
  }
}) as FsPromises["link"];
export const rename: FsPromises["rename"] = (async (from: unknown, to: unknown) => {
  assertNameLength(from);
  assertNameLength(to);
  try {
    return await (currentFileSystem().promises.rename as unknown as (...a: unknown[]) => Promise<void>)(
      from,
      to,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    const source = toFsPath(from);
    const destination = toFsPath(to);
    if (
      isMockEnvironmentActive() &&
      (code === "ENOTDIR" || code === "ENOENT" || code === "EEXIST") &&
      source !== undefined &&
      destination !== undefined &&
      (hasVirtualSymlinkAncestor(source) || hasVirtualSymlinkAncestor(destination))
    ) {
      const resolvedSource = resolveWriteTarget(source);
      const resolvedDestination = resolveWriteTarget(destination);
      realFileSystem().mkdirSync(path.dirname(resolvedDestination), { recursive: true });
      if (!realFileSystem().existsSync(resolvedSource)) {
        // The staged source lives only in the volume (open succeeded there);
        // publish its bytes to the real destination and drop the volume copy.
        const bytes = await (currentFileSystem().promises.readFile as unknown as (
          path: string,
        ) => Promise<Buffer>)(source);
        await realFileSystem().promises.writeFile(resolvedDestination, bytes);
        await (currentFileSystem().promises.unlink as unknown as (
          path: string,
        ) => Promise<void>)(source).catch(() => undefined);
        return;
      }
      return await (realFileSystem().promises.rename as unknown as (...a: unknown[]) => Promise<void>)(
        resolvedSource,
        resolvedDestination,
      );
    }
    throw error;
  }
}) as FsPromises["rename"];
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
export const unlink: FsPromises["unlink"] = (async (file: unknown) => {
  assertNameLength(file);
  await (currentFileSystem().promises.unlink as unknown as (...a: unknown[]) => Promise<void>)(file);
  const removed = toFsPath(file);
  if (removed !== undefined) {
    markVirtualDeleted(removed);
    removeRealMirrorCopy(removed);
  }
}) as FsPromises["unlink"];
export const open: FsPromises["open"] = readDelegate("open") as FsPromises["open"];
export const mkdtemp: FsPromises["mkdtemp"] = delegate("mkdtemp") as FsPromises["mkdtemp"];
export const appendFile: FsPromises["appendFile"] = writeDelegate("appendFile") as FsPromises["appendFile"];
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
