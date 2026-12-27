// Lightweight SQLite schema metadata used by migrations, schema-consistency checks
// and row typings. This module does not build or execute queries; query code uses
// raw SQL through AppDb (bun:sqlite).

const TableSymbol = Symbol('sqlite-table');
const SQLSymbol = Symbol('sql-schema');

export class SchemaSQL {
  readonly [SQLSymbol] = true;
  readonly chunks: unknown[];
  readonly raw: boolean;
  readonly asAlias?: string;

  constructor(chunks: unknown[], raw = false, asAlias?: string) {
    this.chunks = chunks;
    this.raw = raw;
    this.asAlias = asAlias;
  }

  as(alias: string) {
    return new SchemaSQL(this.chunks, this.raw, alias);
  }

  getSQL() {
    return this;
  }

  mapWith() {
    return this;
  }

  inlineParams() {
    return this;
  }
}

type SchemaSQLFunction = {
  (strings: TemplateStringsArray | readonly string[], ...values: unknown[]): SchemaSQL;
  raw(value: string): SchemaSQL;
  join(items: readonly unknown[], separator: unknown): SchemaSQL;
};

const RAW_SQL_TEXT = Symbol('raw-sql-text');

function rawText(text: string): { readonly [RAW_SQL_TEXT]: string } {
  return { [RAW_SQL_TEXT]: text };
}

function makeSQL(strings: readonly string[], values: readonly unknown[]): SchemaSQL {
  const chunks: unknown[] = [];
  for (let i = 0; i < strings.length; i++) {
    chunks.push(rawText(strings[i]));
    if (i < values.length) chunks.push(values[i]);
  }
  return new SchemaSQL(chunks);
}

export const sql = Object.assign(
  (strings: TemplateStringsArray | readonly string[], ...values: unknown[]) =>
    makeSQL(strings as readonly string[], values),
  {
    raw: (value: string) => new SchemaSQL([value], true),
    join: (items: readonly unknown[], separator: unknown) => {
      const chunks: unknown[] = [];
      items.forEach((item, index) => {
        if (index > 0) chunks.push(separator);
        chunks.push(item);
      });
      return new SchemaSQL(chunks);
    },
  },
) as SchemaSQLFunction;

export function asc(column: unknown) {
  return new SchemaSQL([column, rawText(' asc')]);
}

export function desc(column: unknown) {
  return new SchemaSQL([column, rawText(' desc')]);
}

export interface ColumnOptions {
  readonly dataType: string;
  readonly sqlType: string;
  readonly mode?: string;
  readonly enumValues?: readonly string[];
  readonly mapFrom?: (value: any) => any;
  readonly mapTo?: (value: any) => any;
}

export class SchemaColumn {
  table: any;
  key = '';
  readonly name: string;
  readonly dataType: string;
  readonly sqlType: string;
  readonly mode?: string;
  readonly enumValues?: readonly string[];
  readonly mapFrom?: (value: any) => any;
  readonly mapTo?: (value: any) => any;
  primary = false;
  notNull = false;
  hasDefault = false;
  default: unknown = undefined;
  autoIncrement = false;
  referencesConfig?: {
    readonly tableFn: () => SchemaColumn;
    readonly onDelete?: string;
    readonly onUpdate?: string;
  };
  uniqueFlag = false;

  constructor(name: string, options: ColumnOptions) {
    this.name = name;
    this.dataType = options.dataType;
    this.sqlType = options.sqlType;
    this.mode = options.mode;
    this.enumValues = options.enumValues;
    this.mapFrom = options.mapFrom;
    this.mapTo = options.mapTo;
  }

  getSQLType() {
    return this.sqlType;
  }

  getSQL() {
    return new SchemaSQL([this]);
  }
}

export class ColumnBuilder {
  private primaryFlag = false;
  private autoIncrementFlag = false;
  private notNullFlag = false;
  private hasDefaultFlag = false;
  private defaultValue: unknown = undefined;
  private referencesValue?: {
    readonly tableFn: () => SchemaColumn;
    readonly onDelete?: string;
    readonly onUpdate?: string;
  };
  private uniqueFlagValue = false;

  constructor(
    readonly name: string,
    readonly options: ColumnOptions,
  ) {}

  primaryKey(options?: { autoIncrement?: boolean }) {
    this.primaryFlag = true;
    if (options?.autoIncrement) this.autoIncrementFlag = true;
    this.notNullFlag = true;
    return this;
  }

  notNull() {
    this.notNullFlag = true;
    return this;
  }

  default(value: unknown) {
    this.hasDefaultFlag = true;
    this.defaultValue = value;
    return this;
  }

  references(fn: () => SchemaColumn, options?: { onDelete?: string; onUpdate?: string }) {
    this.referencesValue = { tableFn: fn, ...options };
    return this;
  }

  unique() {
    this.uniqueFlagValue = true;
    return this;
  }

  $type<T = unknown>() {
    return this as unknown as ColumnBuilder & { readonly __type?: T };
  }

  getSQLType() {
    return this.options.sqlType;
  }

  build(table: SchemaTable): SchemaColumn {
    const column = new SchemaColumn(this.name, this.options);
    column.table = table;
    column.key = '';
    column.primary = this.primaryFlag;
    column.autoIncrement = this.autoIncrementFlag;
    column.notNull = this.notNullFlag;
    column.hasDefault = this.hasDefaultFlag;
    column.default = this.defaultValue;
    column.referencesConfig = this.referencesValue;
    column.uniqueFlag = this.uniqueFlagValue;
    return column;
  }
}

export function text(
  name: string,
  config: { mode?: string; enum?: readonly string[]; length?: number } = {},
) {
  if (config.mode === 'json') {
    return new ColumnBuilder(name, {
      dataType: 'json',
      sqlType: 'text',
      mode: 'json',
      mapFrom: (value: any) => JSON.parse(value),
      mapTo: (value: any) => JSON.stringify(value),
    });
  }
  return new ColumnBuilder(name, {
    dataType: 'string',
    sqlType: config.length ? `text(${config.length})` : 'text',
    enumValues: config.enum,
  });
}

export function integer(name: string, config: { mode?: string } = {}) {
  if (config.mode === 'boolean') {
    return new ColumnBuilder(name, {
      dataType: 'boolean',
      sqlType: 'integer',
      mode: 'boolean',
      mapFrom: (value: any) => Number(value) === 1,
      mapTo: (value: any) => (value ? 1 : 0),
    });
  }
  return new ColumnBuilder(name, { dataType: 'number', sqlType: 'integer' });
}

export function real(name: string) {
  return new ColumnBuilder(name, { dataType: 'number', sqlType: 'real' });
}

export function blob(name: string) {
  return new ColumnBuilder(name, { dataType: 'blob', sqlType: 'blob' });
}

export function customType<T = unknown>(params: {
  dataType: (config?: unknown) => string;
  toDriver?: (value: any) => any;
  fromDriver?: (value: any) => any;
}) {
  return (name: string, config?: unknown) =>
    new ColumnBuilder(name, {
      dataType: 'custom',
      sqlType: params.dataType(config),
      mapTo: params.toDriver,
      mapFrom: params.fromDriver,
    });
}

export class SchemaTable {
  [key: string]: any;
  readonly [TableSymbol] = true;
  readonly tableName: string;
  declare name: any;
  readonly baseName?: string;
  readonly aliasName?: string;
  readonly columns: Record<string, SchemaColumn> = {};
  readonly columnList: SchemaColumn[] = [];
  readonly config: {
    readonly indexes: any[];
    readonly checks: any[];
    readonly primaryKeys: any[];
    readonly foreignKeys: any[];
    readonly uniqueConstraints: any[];
  } = { indexes: [], checks: [], primaryKeys: [], foreignKeys: [], uniqueConstraints: [] };
  declare readonly $inferSelect: any;
  declare readonly $inferInsert: any;

  constructor(
    name: string,
    columns: Record<string, ColumnBuilder | SchemaColumn>,
    baseName?: string,
    aliasName?: string,
  ) {
    this.tableName = name;
    this.name = name;
    this.baseName = baseName;
    this.aliasName = aliasName;
    for (const [key, input] of Object.entries(columns)) {
      const column = input instanceof ColumnBuilder ? input.build(this) : input;
      column.table = this;
      column.key = key;
      this.columns[key] = column;
      this.columnList.push(column);
      (this as any)[key] = column;
    }
  }
}

export type AnySQLiteTable = SchemaTable;
export type AnySQLTable = SchemaTable;

export function sqliteTable(
  name: string,
  columns: Record<string, ColumnBuilder | SchemaColumn>,
  extraConfig?: (table: SchemaTable) => unknown[],
) {
  const table = new SchemaTable(name, columns);
  if (extraConfig) {
    const items = extraConfig(table) ?? [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if ((item as any).__kind === 'index') table.config.indexes.push(item);
      else if ((item as any).__kind === 'check') table.config.checks.push(item);
      else if ((item as any).__kind === 'primaryKey') table.config.primaryKeys.push(item);
      else if ((item as any).__kind === 'foreignKey') table.config.foreignKeys.push(item);
      else if ((item as any).__kind === 'unique') table.config.uniqueConstraints.push(item);
    }
  }
  return table;
}

function indexBuilder(name: string, unique: boolean) {
  const builder: any = {
    __kind: 'index',
    config: { name, unique, columns: [] as unknown[], where: undefined as unknown },
    on(...columns: unknown[]) {
      builder.config.columns = columns;
      return builder;
    },
    where(expression: unknown) {
      builder.config.where = expression;
      return builder;
    },
  };
  return builder;
}

export function index(name: string) {
  return indexBuilder(name, false);
}

export function uniqueIndex(name: string) {
  return indexBuilder(name, true);
}

export function check(name: string, value: unknown) {
  return { __kind: 'check', name, value };
}

export function primaryKey(config: { columns: SchemaColumn[]; name?: string }) {
  return { __kind: 'primaryKey', name: config.name, columns: config.columns };
}

export function foreignKey(config: {
  columns: SchemaColumn[];
  foreignColumns: SchemaColumn[];
  name?: string;
}) {
  const builder: any = {
    __kind: 'foreignKey',
    name: config.name,
    columns: config.columns,
    foreignColumns: config.foreignColumns,
    deleteAction: undefined as string | undefined,
    updateAction: undefined as string | undefined,
    reference() {
      return {
        name: config.name,
        columns: config.columns,
        foreignTable: config.foreignColumns[0]?.table,
        foreignColumns: config.foreignColumns,
      };
    },
  };
  builder.onDelete = (action: string) => {
    builder.deleteAction = action;
    return builder;
  };
  builder.onUpdate = (action: string) => {
    builder.updateAction = action;
    return builder;
  };
  return builder;
}

export function alias(table: SchemaTable, aliasName: string) {
  const columns: Record<string, SchemaColumn> = {};
  for (const [key, column] of Object.entries(table.columns)) {
    const copy = new SchemaColumn(column.name, {
      dataType: column.dataType,
      sqlType: column.sqlType,
      mode: column.mode,
      enumValues: column.enumValues,
      mapFrom: column.mapFrom,
      mapTo: column.mapTo,
    });
    copy.primary = column.primary;
    copy.notNull = column.notNull;
    copy.hasDefault = column.hasDefault;
    copy.default = column.default;
    copy.autoIncrement = column.autoIncrement;
    copy.uniqueFlag = column.uniqueFlag;
    columns[key] = copy;
  }
  return new SchemaTable(aliasName, columns, table.tableName, aliasName);
}

export function getTableColumns(table: SchemaTable) {
  return { ...table.columns };
}

export function getTableName(table: SchemaTable) {
  return table.aliasName ?? table.tableName;
}

export function getTableConfig(table: SchemaTable) {
  const foreignKeys = [
    ...table.columnList
      .filter((column) => column.referencesConfig)
      .map((column) => {
        const target = column.referencesConfig!.tableFn();
        return {
          name: undefined,
          onDelete: column.referencesConfig!.onDelete,
          onUpdate: column.referencesConfig!.onUpdate,
          reference: () => ({
            name: undefined,
            columns: [column],
            foreignTable: target.table,
            foreignColumns: [target],
          }),
        };
      }),
    ...table.config.foreignKeys.map((foreignKey) => ({
      name: foreignKey.name,
      onDelete: foreignKey.deleteAction,
      onUpdate: foreignKey.updateAction,
      reference: () => ({
        name: foreignKey.name,
        columns: foreignKey.columns,
        foreignTable: foreignKey.foreignColumns[0]?.table,
        foreignColumns: foreignKey.foreignColumns,
      }),
    })),
  ];
  return {
    name: table.tableName,
    columns: table.columnList,
    indexes: table.config.indexes,
    foreignKeys,
    checks: table.config.checks,
    primaryKeys: table.config.primaryKeys,
    uniqueConstraints: table.config.uniqueConstraints,
  };
}

function escapeSqliteString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function compileSchemaValue(node: unknown): string {
  if (node instanceof SchemaSQL) {
    if (node.raw) return String(node.chunks[0] ?? '');
    let out = '';
    for (const chunk of node.chunks) out += compileSchemaValue(chunk);
    return out;
  }
  if (node && typeof node === 'object' && RAW_SQL_TEXT in (node as object)) {
    return (node as { readonly [RAW_SQL_TEXT]: string })[RAW_SQL_TEXT];
  }
  if (node instanceof SchemaColumn) return `"${node.name}"`;
  if (node && typeof node === 'object' && TableSymbol in (node as object)) {
    return `"${(node as SchemaTable).aliasName ?? (node as SchemaTable).tableName}"`;
  }
  if (typeof node === 'string') return escapeSqliteString(node);
  if (typeof node === 'number' || typeof node === 'bigint') return String(node);
  if (typeof node === 'boolean') return node ? '1' : '0';
  if (node === null || node === undefined) return 'NULL';
  return String(node);
}

export class SQLiteSyncDialect {
  sqlToQuery(query: unknown, _mode?: string) {
    return { sql: compileSchemaValue(query), params: [] };
  }
}
