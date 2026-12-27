import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import {
  currentFileSystem,
  isMockEnvironmentActive,
  isVirtualDeleted,
  mirroredRealRoots,
  mirroredVirtualPaths,
  realFileSystem,
  setTempMirrorEnsure,
  setTempMirrorSync,
} from "./effect-environment.js";

type ChildProcessModule = typeof import("node:child_process");
type Fs = typeof import("node:fs");

const require = createRequire(import.meta.url);
const realChildProcess = require("node:child_process") as ChildProcessModule;
const realFs = realFileSystem();
const MIRROR_BASES = ["/tmp", "/var/tmp"] as const;

function existsIn(fs: Fs, target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function mirrorEntryToReal(vfs: Fs, vpath: string, rpath: string, pruneReal: boolean): void {
  mirroredVirtualPaths().add(vpath);
  const stat = vfs.lstatSync(vpath);
  if (stat.isSymbolicLink()) {
    mirrorSnapshot.set(vpath, undefined);
    mirrorSnapshot.set(vpath, undefined);
    mirrorSnapshot.set(vpath, undefined);
    mirrorSnapshot.set(vpath, undefined);
    const target = vfs.readlinkSync(vpath);
    if (existsIn(realFs, rpath)) realFs.rmSync(rpath, { recursive: true, force: true });
    realFs.mkdirSync(path.dirname(rpath), { recursive: true });
    realFs.symlinkSync(target, rpath);
    return;
  }
  if (stat.isDirectory()) {
    mirrorSnapshot.set(vpath, undefined);
    if (existsIn(realFs, rpath) && !realFs.lstatSync(rpath).isDirectory()) {
      realFs.rmSync(rpath, { force: true });
    }
    realFs.mkdirSync(rpath, { recursive: true });
    try {
      realFs.chmodSync(rpath, stat.mode & 0o7777);
    } catch {
      /* best effort */
    }
    const virtualChildren = new Set(vfs.readdirSync(vpath) as string[]);
    if (pruneReal) {
      for (const child of realFs.readdirSync(rpath)) {
        if (!virtualChildren.has(child)) {
          realFs.rmSync(path.join(rpath, child), { recursive: true, force: true });
        }
      }
    }
    for (const child of virtualChildren) {
      mirrorEntryToReal(vfs, path.join(vpath, child), path.join(rpath, child), pruneReal);
    }
    try {
      realFs.utimesSync(rpath, stat.atime, stat.mtime);
    } catch {
      /* best effort */
    }
    return;
  }
  if (stat.isFile()) {
    if (existsIn(realFs, rpath) && !realFs.lstatSync(rpath).isFile()) {
      realFs.rmSync(rpath, { recursive: true, force: true });
    }
    realFs.mkdirSync(path.dirname(rpath), { recursive: true });
    if (existsIn(realFs, rpath)) {
      try {
        realFs.chmodSync(rpath, 0o666);
      } catch {
        /* best effort; writeFileSync reports the real problem */
      }
    }
    const mirrored = vfs.readFileSync(vpath);
    realFs.writeFileSync(rpath, mirrored);
    mirrorSnapshot.set(vpath, Buffer.from(mirrored));
    try {
      realFs.chmodSync(rpath, stat.mode & 0o7777);
    } catch {
      /* best effort */
    }
    try {
      realFs.utimesSync(rpath, stat.atime, stat.mtime);
    } catch {
      /* best effort */
    }
  }
}

/** Content of each mirrored file at mirror time; a host-side write after the
 * snapshot makes the virtual copy newer than the real mirror. */
const mirrorSnapshot = new Map<string, Buffer | undefined>();
/** A virtual entry the host created or wrote after the last mirror snapshot. */
function hostOwnsVirtualEntry(vpath: string): boolean {
  if (!mirroredVirtualPaths().has(vpath)) return true;
  const snapshot = mirrorSnapshot.get(vpath);
  if (snapshot === undefined) return false; // a directory mirrored as-is
  try {
    const stat = currentFileSystem().lstatSync(vpath as never);
    if (!stat.isFile()) return true;
    return Buffer.compare(currentFileSystem().readFileSync(vpath as never), snapshot) !== 0;
  } catch {
    return true; // gone from the volume: nothing to protect
  }
}

function mirrorVirtualTree(pruneReal = true): void {
  if (!isMockEnvironmentActive()) return;
  const vfs = currentFileSystem();
  const roots = mirroredRealRoots();
  for (const root of [...roots]) {
    if (!existsIn(vfs, root)) {
      try {
        realFs.rmSync(root, { recursive: true, force: true });
      } catch {
        /* already gone */
      }
      roots.delete(root);
    }
  }
  for (const base of MIRROR_BASES) {
    let names: string[];
    try {
      names = vfs.readdirSync(base) as string[];
    } catch {
      continue;
    }
    for (const name of names) {
      const vpath = path.join(base, name);
      mirrorEntryToReal(vfs, vpath, vpath, pruneReal);
      roots.add(vpath);
    }
  }
}

/** chmod only when the mode differs: an unchanged chmod still emits a watch change. */
function chmodVirtualIfChanged(vfs: Fs, vpath: string, mode: number): void {
  try {
    const current = vfs.lstatSync(vpath).mode & 0o7777;
    if (current === mode) return;
    vfs.chmodSync(vpath, mode);
  } catch {
    /* best effort */
  }
}

function copyRealEntryToVirtual(vfs: Fs, rpath: string, vpath: string): void {
  const stat = realFs.lstatSync(rpath);
  if (stat.isSymbolicLink()) {
    const target = realFs.readlinkSync(rpath);
    if (existsIn(vfs, vpath)) vfs.rmSync(vpath, { recursive: true, force: true });
    vfs.mkdirSync(path.dirname(vpath), { recursive: true });
    vfs.symlinkSync(target, vpath);
    return;
  }
  if (stat.isDirectory()) {
    if (existsIn(vfs, vpath) && !vfs.lstatSync(vpath).isDirectory()) {
      vfs.rmSync(vpath, { recursive: true, force: true });
    }
    vfs.mkdirSync(vpath, { recursive: true });
    for (const child of realFs.readdirSync(rpath)) {
      copyRealEntryToVirtual(vfs, path.join(rpath, child), path.join(vpath, child));
    }
    chmodVirtualIfChanged(vfs, vpath, stat.mode & 0o7777);
    return;
  }
  if (stat.isFile()) {
    if (existsIn(vfs, vpath) && !vfs.lstatSync(vpath).isFile()) {
      vfs.rmSync(vpath, { recursive: true, force: true });
    }
    vfs.mkdirSync(path.dirname(vpath), { recursive: true });
    vfs.writeFileSync(vpath, realFs.readFileSync(rpath));
    chmodVirtualIfChanged(vfs, vpath, stat.mode & 0o7777);
  }
}

function syncEntryFromReal(vfs: Fs, vpath: string, rpath: string): void {
  if (path.basename(vpath).endsWith(".lock")) return;
  // A host-side deletion outranks the real mirror: do not resurrect it.
  if (isVirtualDeleted(vpath)) return;
  const vExists = existsIn(vfs, vpath);
  const rExists = existsIn(realFs, rpath);
  if (!vExists && !rExists) return;
  if (vExists && !rExists) {
    // Only entries copied into the mirror before the child ran can have been
    // deleted by it; a virtual entry the host created or wrote after the
    // mirror snapshot stays.
    if (mirroredVirtualPaths().has(vpath) && !hostOwnsVirtualEntry(vpath)) {
      vfs.rmSync(vpath, { recursive: true, force: true });
    }
    return;
  }
  if (!vExists && rExists) {
    copyRealEntryToVirtual(vfs, rpath, vpath);
    return;
  }
  const rstat = realFs.lstatSync(rpath);
  const vstat = vfs.lstatSync(vpath);
  if (rstat.isDirectory()) {
    if (!vstat.isDirectory()) {
      vfs.rmSync(vpath, { recursive: true, force: true });
      vfs.mkdirSync(vpath, { recursive: true });
    }
    const realChildren = new Set(realFs.readdirSync(rpath));
    const virtualChildren = new Set(vfs.readdirSync(vpath) as string[]);
    for (const child of realChildren) {
      syncEntryFromReal(vfs, path.join(vpath, child), path.join(rpath, child));
    }
    for (const child of virtualChildren) {
      if (!realChildren.has(child)) {
        const vchild = path.join(vpath, child);
        if (!hostOwnsVirtualEntry(vchild)) {
          vfs.rmSync(vchild, { recursive: true, force: true });
        }
      }
    }
    chmodVirtualIfChanged(vfs, vpath, rstat.mode & 0o7777);
    return;
  }
  if (rstat.isSymbolicLink()) {
    const target = realFs.readlinkSync(rpath);
    if (vstat.isSymbolicLink() && vfs.readlinkSync(vpath) === target) return;
    vfs.rmSync(vpath, { recursive: true, force: true });
    vfs.mkdirSync(path.dirname(vpath), { recursive: true });
    vfs.symlinkSync(target, vpath);
    return;
  }
  if (rstat.isFile()) {
    // The child wrote to the real mirror only when the real content diverged
    // from the snapshot; a virtual entry the host wrote after the snapshot
    // keeps its newer content.
    if (hostOwnsVirtualEntry(vpath)) return;
    const data = realFs.readFileSync(rpath);
    let same = false;
    if (vstat.isFile()) {
      try {
        same = Buffer.compare(vfs.readFileSync(vpath), data) === 0;
      } catch {
        same = false;
      }
    } else {
      vfs.rmSync(vpath, { recursive: true, force: true });
    }
    if (!same) {
      vfs.mkdirSync(path.dirname(vpath), { recursive: true });
      vfs.writeFileSync(vpath, data);
    }
    chmodVirtualIfChanged(vfs, vpath, rstat.mode & 0o7777);
  }
}

function syncRealTreeToVirtual(): void {
  if (!isMockEnvironmentActive()) return;
  const vfs = currentFileSystem();
  for (const base of MIRROR_BASES) {
    let names: string[];
    try {
      names = vfs.readdirSync(base) as string[];
    } catch {
      continue;
    }
    for (const name of names) {
      const vpath = path.join(base, name);
      syncEntryFromReal(vfs, vpath, vpath);
    }
  }
}

setTempMirrorSync(syncRealTreeToVirtual);
setTempMirrorEnsure(mirrorVirtualTree);

function wrapChild<T extends { prependListener?: (event: string, listener: () => void) => unknown }>(
  child: T,
): T {
  if (typeof child.prependListener === "function") {
    child.prependListener("exit", syncRealTreeToVirtual);
    child.prependListener("close", syncRealTreeToVirtual);
  }
  return child;
}

function withSync<T>(run: () => T): T {
  mirrorVirtualTree();
  try {
    return run();
  } finally {
    syncRealTreeToVirtual();
  }
}

export const spawn: ChildProcessModule["spawn"] = ((...args: Parameters<ChildProcessModule["spawn"]>) => {
  mirrorVirtualTree();
  const child = realChildProcess.spawn(...args);
  return wrapChild(child);
}) as ChildProcessModule["spawn"];

export const spawnSync: ChildProcessModule["spawnSync"] = ((...args: Parameters<ChildProcessModule["spawnSync"]>) =>
  withSync(() => realChildProcess.spawnSync(...args))) as ChildProcessModule["spawnSync"];

export const exec: ChildProcessModule["exec"] = ((...args: Parameters<ChildProcessModule["exec"]>) => {
  mirrorVirtualTree();
  const child = realChildProcess.exec(...args);
  return wrapChild(child);
}) as ChildProcessModule["exec"];

export const execSync: ChildProcessModule["execSync"] = ((...args: Parameters<ChildProcessModule["execSync"]>) =>
  withSync(() => realChildProcess.execSync(...args))) as ChildProcessModule["execSync"];

export const execFile: ChildProcessModule["execFile"] = ((...args: Parameters<ChildProcessModule["execFile"]>) => {
  mirrorVirtualTree();
  const child = realChildProcess.execFile(...args);
  return wrapChild(child);
}) as ChildProcessModule["execFile"];

export const execFileSync: ChildProcessModule["execFileSync"] = ((...args: Parameters<ChildProcessModule["execFileSync"]>) =>
  withSync(() => realChildProcess.execFileSync(...args))) as ChildProcessModule["execFileSync"];

export const fork: ChildProcessModule["fork"] = ((...args: Parameters<ChildProcessModule["fork"]>) => {
  mirrorVirtualTree();
  const child = realChildProcess.fork(...args);
  return wrapChild(child);
}) as ChildProcessModule["fork"];

const realExecAsync = promisify(realChildProcess.exec);
const realExecFileAsync = promisify(realChildProcess.execFile);

(exec as unknown as Record<symbol, unknown>)[promisify.custom] = async (
  ...args: Parameters<typeof realExecAsync>
) => {
  mirrorVirtualTree();
  try {
    return await realExecAsync(...args);
  } finally {
    syncRealTreeToVirtual();
  }
};
(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (
  ...args: Parameters<typeof realExecFileAsync>
) => {
  mirrorVirtualTree();
  try {
    return await realExecFileAsync(...args);
  } finally {
    syncRealTreeToVirtual();
  }
};

export const ChildProcess = realChildProcess.ChildProcess;

const childProcess = {
  spawn,
  spawnSync,
  exec,
  execSync,
  execFile,
  execFileSync,
  fork,
  ChildProcess,
} as unknown as ChildProcessModule;

export default childProcess;
