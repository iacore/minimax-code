import { createRequire } from 'node:module';
import path from 'node:path';
import { isBunSqliteRuntime, loadBunSqliteDatabaseConstructor } from '@mavis/shared';

export type BetterSqlite3Module<T> = T | { default?: T };

const require = createRequire(import.meta.url);

export function loadBetterSqlite3Module<T>(): T {
  const overridePath = getBetterSqlite3ModuleOverridePath(process.env.MAVIS_SQLITE3_MODULE_PATH);
  if (overridePath) {
    const mod = createRequire(path.join(overridePath, 'package.json'))('better-sqlite3');
    return normalizeBetterSqlite3Module<T>(mod as BetterSqlite3Module<T>);
  }
  if (isBunSqliteRuntime()) {
    // Bun runtime (bun start, the AOT binary): SQLite ships inside Bun.
    return normalizeBetterSqlite3Module<T>(
      loadBunSqliteDatabaseConstructor() as BetterSqlite3Module<T>,
    );
  }
  try {
    const mod = require('better-sqlite3');
    return normalizeBetterSqlite3Module<T>(mod as BetterSqlite3Module<T>);
  } catch (error) {
    // An AOT binary resolves imports from /$bunfs, which sees no node_modules;
    // the externals aot.mjs copies sit beside the executable.
    const execDir = path.dirname(process.execPath);
    for (const candidate of [
      path.join(execDir, 'node_modules', 'better-sqlite3'),
      path.join(execDir, '..', 'node_modules', 'better-sqlite3'),
    ]) {
      try {
        const mod = createRequire(path.join(candidate, 'package.json'))('better-sqlite3');
        return normalizeBetterSqlite3Module<T>(mod as BetterSqlite3Module<T>);
      } catch {
        continue;
      }
    }
    throw error;
  }
}

export function getBetterSqlite3ModuleOverridePath(value: string | undefined): string | undefined {
  const overridePath = value?.trim();
  if (!overridePath) return undefined;
  return isAsarUnpackedPath(overridePath) ? undefined : overridePath;
}

function normalizeBetterSqlite3Module<T>(mod: BetterSqlite3Module<T>): T {
  return (mod as { default?: T }).default ?? (mod as T);
}

function isAsarUnpackedPath(value: string): boolean {
  return path.normalize(value).split(path.sep).includes('app.asar.unpacked');
}
