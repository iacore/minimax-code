import { Effect, Layer, ManagedRuntime, Schema } from 'effect';
import { SqlClient, SqlConnection, SqlError, Statement } from 'effect/sql';
import { Stream } from 'effect';
import * as Reactivity from 'effect/reactivity/Reactivity';
import type { BetterSqlite3Instance, AppDb, PreparedStatement, RunResult } from './client.js';

export type SqlStatement<A extends object = any> = Statement.Statement<A>;
export type SqlFragment = Statement.Fragment;
export type SqlConstructor = Statement.Constructor;

const compiler = Statement.makeCompilerSqlite();
const compileOnlyAcquirer = Effect.die('compile-only SQL statement') as unknown as SqlConnection.Acquirer;

export const sql: SqlConstructor = Statement.make(
  compileOnlyAcquirer,
  compiler,
  [],
  undefined,
) as SqlConstructor;

export { SqlClient, Statement };

export function decodeRows<T>(schema: Schema.Schema<T>, rows: readonly unknown[]): T[] {
  const decode = Schema.decodeUnknownSync(schema as any) as (input: unknown) => T;
  return rows.map((row) => decode(row));
}

export function decodeRow<T>(schema: Schema.Schema<T>, row: unknown): T {
  const decode = Schema.decodeUnknownSync(schema as any) as (input: unknown) => T;
  return decode(row);
}

const ChangesRow = Schema.Struct({
  changes: Schema.Number,
  lastInsertRowid: Schema.Union([Schema.Number, Schema.BigInt]),
});

function makeConnection(client: BetterSqlite3Instance): SqlConnection.Connection {
  const fail = (cause: unknown, operation: string) =>
    new SqlError.SqlError({
      reason: SqlError.classifySqliteError(cause, {
        message: 'Failed to execute statement',
        operation,
      }),
    });

  const runRows = (text: string, params: ReadonlyArray<unknown>) =>
    Effect.try({
      try: () => client.prepare(text).all(...params) as any[],
      catch: (cause) => fail(cause, 'execute'),
    });

  const runValues = (text: string, params: ReadonlyArray<unknown>) =>
    Effect.try({
      try: () => {
        const statement = client.prepare(text) as any;
        if (typeof statement.values === 'function') return statement.values(...params) as unknown[][];
        return (client.prepare(text).all(...params) as any[]).map((row) => Object.values(row));
      },
      catch: (cause) => fail(cause, 'executeValues'),
    });

  return {
    execute: (text, params, transformRows) => {
      const rows = runRows(text, params);
      return transformRows ? Effect.map(rows, transformRows) : rows;
    },
    executeRaw: (text, params) => runRows(text, params),
    executeValues: runValues,
    executeValuesUnprepared: runValues,
    executeUnprepared: (text, params, transformRows) => {
      const rows = runRows(text, params);
      return transformRows ? Effect.map(rows, transformRows) : rows;
    },
    executeStream: (text, params) =>
      Stream.fromEffect(runRows(text, params)).pipe(Stream.flatMap((rows) => Stream.fromIterable(rows))),
  };
}

export interface EffectSqlDatabase extends AppDb {
  readonly runtime: ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, never>;
  readonly client: SqlClient.SqlClient;
  readonly sql: SqlConstructor;
}

class EffectSqlAppDb implements EffectSqlDatabase {
  readonly sql = sql;
  readonly runtime: ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, never>;
  readonly client: SqlClient.SqlClient;

  constructor(
    private readonly rawClient: BetterSqlite3Instance,
    existingRuntime?: ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, never>,
    existingClient?: SqlClient.SqlClient,
  ) {
    if (existingRuntime && existingClient) {
      this.runtime = existingRuntime;
      this.client = existingClient;
      return;
    }
    const connection = makeConnection(rawClient);
    const layer = Layer.effect(
      SqlClient.SqlClient,
      Effect.gen(function* () {
        return yield* SqlClient.make({
          acquirer: Effect.succeed(connection) as any,
          transactionAcquirer: Effect.succeed(connection) as any,
          compiler,
          driver: 'sqlite-bun',
          spanAttributes: [],
          transformRows: undefined,
        });
      }),
    );
    this.runtime = ManagedRuntime.make(Layer.provide(layer, Reactivity.layer));
    this.client = this.runtime.runSync(SqlClient.SqlClient);
  }

  private runSync<T>(effect: Effect.Effect<T, any>): T {
    try {
      return this.runtime.runSync(effect);
    } catch (error: any) {
      const cause = error?.reason?.cause ?? error?.cause;
      if (cause instanceof Error) throw cause;
      throw error;
    }
  }

  private compile(query: SqlStatement | string, params: readonly unknown[]): [string, ReadonlyArray<unknown>] {
    if (typeof query === 'string') return [query, params];
    if (query && typeof (query as any).compile === 'function') {
      const [text, bound] = (query as any).compile() as [string, ReadonlyArray<unknown>];
      return [text, bound];
    }
    throw new TypeError('Unsupported SQL query value');
  }

  all<T = any>(query: SqlStatement | string, ...params: unknown[]): T[] {
    const [text, bound] = this.compile(query, params);
    return this.runSync(this.client.unsafe(text, bound)) as T[];
  }

  get<T = any>(query: SqlStatement | string, ...params: unknown[]): T | undefined {
    return this.all<T>(query, ...params)[0];
  }

  run(query: SqlStatement | string, ...params: unknown[]): RunResult {
    const [text, bound] = this.compile(query, params);
    this.runSync(this.client.unsafe(text, bound));
    const row = this.runSync(
      this.client.unsafe('SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid'),
    )[0] as any;
    const decoded = decodeRow(ChangesRow, row);
    return {
      changes: Number(decoded.changes),
      lastInsertRowid: decoded.lastInsertRowid as number | bigint,
    };
  }

  exec(text: string): void {
    this.rawClient.exec(text);
  }

  prepare<T = any>(text: string): PreparedStatement<T> {
    return this.rawClient.prepare(text) as PreparedStatement<T>;
  }

  transaction<T>(
    fn: (tx: AppDb) => T,
    config?: { readonly behavior?: 'deferred' | 'immediate' | 'exclusive' },
  ): T {
    const tx = new EffectSqlAppDb(this.rawClient, this.runtime, this.client);
    const wrapper = this.rawClient.transaction(() => fn(tx));
    if (config?.behavior === 'immediate') return wrapper.immediate();
    if (config?.behavior === 'exclusive') return wrapper.exclusive();
    return wrapper.deferred();
  }
}

export function createEffectSqlAppDb(client: BetterSqlite3Instance): EffectSqlDatabase {
  return new EffectSqlAppDb(client);
}
