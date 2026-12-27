import path from 'node:path';
import { loadBunSqliteDatabaseConstructor } from '@mavis/shared';

export type BetterSqlite3Module<T> = T | { default?: T };

export function loadBetterSqlite3Module<T>(): T {
  return normalizeBetterSqlite3Module<T>(
    loadBunSqliteDatabaseConstructor() as BetterSqlite3Module<T>,
  );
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
