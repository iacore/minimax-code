import { Context, Effect, Layer } from 'effect';
import { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';

/**
 * Effect wrapper over the official @duckdb/node-api package.
 *
 * Every operation is asynchronous (no synchronous DB call exists here):
 * DuckDB runs embedded, but callers only ever await Effect-wrapped promises.
 * A file in the legacy SQLite format is attached with
 * `ATTACH ... (TYPE sqlite)`, so the on-disk format stays SQLite-compatible
 * and the runtime keeps reading and writing the same files through DuckDB.
 */
export class DuckDb extends Context.Service<DuckDb, DuckDbService>()('mavis/DuckDb') {}

export interface DuckDbRow {
  readonly [column: string]: unknown;
}

export class DuckDbError extends Error {
  readonly sql?: string;
  constructor(input: { readonly cause: unknown; readonly sql?: string }) {
    super(`DuckDB operation failed: ${String(input.cause)}`, { cause: input.cause });
    this.name = 'DuckDbError';
    if (input.sql !== undefined) this.sql = input.sql;
  }
}

export interface DuckDbService {
  /** Opens (or returns) the process-wide in-memory DuckDB instance. */
  readonly instance: Effect.Effect<DuckDBInstance>;
  /** Opens a new connection on the instance. */
  readonly connect: Effect.Effect<DuckDBConnection>;
  /** Runs one statement, discarding rows. */
  readonly run: (sql: string) => Effect.Effect<void>;
  /** Runs one statement and returns every row as plain objects. */
  readonly query: (sql: string) => Effect.Effect<readonly DuckDbRow[]>;
  /** Attaches a legacy SQLite file under `alias` for reading and writing. */
  readonly attachSqlite: (file: string, alias: string) => Effect.Effect<void>;
}

const makeDuckDb = Effect.gen(function* () {
  const instance = yield* Effect.tryPromise({
    try: () => DuckDBInstance.create(':memory:'),
    catch: (error) => new DuckDbError({ cause: error }),
  });
  return {
    instance: Effect.succeed(instance),
    connect: Effect.tryPromise({
      try: () => instance.connect(),
      catch: (error) => new DuckDbError({ cause: error }),
    }),
    run: (sql: string) =>
      Effect.tryPromise({
        try: async () => {
          await instance.connect().then((connection) => connection.run(sql));
        },
        catch: (error) => new DuckDbError({ cause: error, sql }),
      }),
    query: (sql: string) =>
      Effect.tryPromise({
        try: async () => {
          const connection = await instance.connect();
          const result = await connection.runAndReadAll(sql);
          return result.getRowObjects();
        },
        catch: (error) => new DuckDbError({ cause: error, sql }),
      }),
    attachSqlite: (file: string, alias: string) =>
      Effect.tryPromise({
        try: async () => {
          const connection = await instance.connect();
          await connection.run('INSTALL sqlite; LOAD sqlite;');
          const quoted = file.replaceAll("'", "''");
          await connection.run(`ATTACH '${quoted}' AS ${alias} (TYPE sqlite)`);
        },
        catch: (error) => new DuckDbError({ cause: error, sql: `ATTACH ${alias}` }),
      }),
  } satisfies DuckDbService;
});

export const layerDuckDb: Layer.Layer<DuckDb> = Layer.effect(DuckDb)(makeDuckDb);
