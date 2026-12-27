import { createRequire } from 'node:module';

/**
 * A better-sqlite3-shaped facade over Bun's built-in `bun:sqlite`.
 *
 * Under Bun (bun start, the AOT binary) there is no native module to load:
 * SQLite ships inside the runtime. Under Node (vitest) the
 * driver uses this compatibility surface:
 * prepare/exec/pragma/transaction/defaultSafeIntegers/close and the statement
 * methods run/get/all/iterate/raw/pluck/safeIntegers/columns/finalize.
 */

type BunDatabase = {
  prepare(sql: string): BunStatement;
  exec(sql: string): void;
  transaction<A extends unknown[], R>(fn: (...args: A) => R): BunTransaction<A, R>;
  close(): void;
  filename: string;
  inTransaction: boolean;
};

type BunStatement = {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined | null;
  all(...params: unknown[]): Record<string, unknown>[];
  iterate(...params: unknown[]): Iterable<Record<string, unknown>>;
  values(...params: unknown[]): unknown[][];
  safeIntegers(on?: boolean): unknown;
  columnNames?: readonly string[];
  finalize?: () => void;
};

type BunTransaction<A extends unknown[], R> = ((...args: A) => R) & {
  deferred: (...args: A) => R;
  immediate: (...args: A) => R;
  exclusive: (...args: A) => R;
};

export interface BetterSqliteLikeOptions {
  readonly readonly?: boolean;
  readonly fileMustExist?: boolean;
  readonly timeout?: number;
  readonly defaultSafeIntegers?: boolean;
}

export function isBunSqliteRuntime(): boolean {
  return typeof process !== 'undefined' && typeof process.versions?.bun === 'string';
}

/**
 * The better-sqlite3 `Database` constructor, backed by bun:sqlite. Never call
 * this outside Bun: `bun:sqlite` does not exist under Node.
 */
export function loadBunSqliteDatabaseConstructor(): unknown {
  // createRequire keeps `bun:sqlite` a runtime resolve: a bare `require` would
  // be hoisted into a static ESM import, which breaks loading the bundle under
  // Node (`Received protocol 'bun:'`).
  const virtualDatabase = (globalThis as { __mavisSqliteDatabase?: unknown })
    .__mavisSqliteDatabase;
  const { Database } = (virtualDatabase === undefined
    ? createRequire(import.meta.url)('bun:sqlite')
    : { Database: virtualDatabase }) as {
    Database: new (filename: string, options?: Record<string, unknown>) => BunDatabase;
  };

  return class BunSqliteCompatDatabase {
    private readonly db: BunDatabase;
    private safeIntegers: boolean;

    constructor(filename: string = ':memory:', options: BetterSqliteLikeOptions = {}) {
      this.db = new Database(filename, {
        readonly: options.readonly === true,
        create: options.fileMustExist !== true,
        safeIntegers: options.defaultSafeIntegers === true,
      });
      this.safeIntegers = options.defaultSafeIntegers === true;
    }

    get name(): string {
      return this.db.filename;
    }

    get memory(): boolean {
      return this.db.filename === ':memory:';
    }

    get inTransaction(): boolean {
      return this.db.inTransaction;
    }

    prepare(sql: string) {
      const stmt = this.db.prepare(sql);
      if (this.safeIntegers) stmt.safeIntegers(true);
      let raw = false;
      let pluck = false;
      const shape = (row: Record<string, unknown>) => {
        if (pluck) return Object.values(row)[0];
        // bun:sqlite rows have a null prototype; better-sqlite3 rows are plain objects.
        return raw ? Object.values(row) : { ...row };
      };
      const api = {
        run: (...params: unknown[]) => {
          const result = stmt.run(...params);
          return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
        },
        // bun:sqlite returns null for no row; better-sqlite3 returns undefined.
        get: (...params: unknown[]) => {
          const row = stmt.get(...params);
          return row === undefined || row === null ? undefined : shape(row);
        },
        all: (...params: unknown[]) => stmt.all(...params).map(shape),
        // Statement value rows.
        values: (...params: unknown[]) => stmt.values(...params),
        iterate: (...params: unknown[]) =>
          (function* () {
            for (const row of stmt.iterate(...params)) yield shape(row);
          })(),
        pluck: (on = true) => {
          pluck = on;
          return api;
        },
        raw: (on = true) => {
          raw = on;
          return api;
        },
        safeIntegers: (on = true) => {
          stmt.safeIntegers(on);
          return api;
        },
        columns: () =>
          (stmt.columnNames ?? []).map((name) => ({
            name,
            column: null,
            table: null,
            database: null,
            type: null,
          })),
        bind: () => api,
        finalize: () => {
          try {
            stmt.finalize?.();
          } catch {}
        },
      };
      return api;
    }

    exec(sql: string) {
      this.db.exec(sql);
      return this;
    }

    pragma(sql: string, options?: { readonly simple?: boolean }) {
      const rows = this.db.prepare(`PRAGMA ${sql}`).all();
      if (options?.simple === true) {
        const first = rows[0];
        return first === undefined ? undefined : Object.values(first)[0];
      }
      return rows;
    }

    /**
     * better-sqlite3's online backup API; bun:sqlite has no backup method, so
     * VACUUM INTO writes the same consistent snapshot to a new file.
     */
    async backup(filename: string): Promise<{ totalPages: number; remainingPages: number }> {
      this.db.exec(`VACUUM INTO '${filename.replaceAll("'", "''")}'`);
      return { totalPages: 0, remainingPages: 0 };
    }

    transaction<A extends unknown[], R>(fn: (...args: A) => R) {
      return this.db.transaction(fn);
    }

    defaultSafeIntegers(on = true) {
      this.safeIntegers = on;
      return this;
    }

    close() {
      this.db.close();
    }
  };
}