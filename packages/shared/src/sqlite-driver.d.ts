// Extracted from @types/better-sqlite3 to avoid a build-time dependency here.
type BetterSqlite3Module = new (filename?: string | Buffer, options?: any) => any;

export declare function loadBetterSqlite3(): BetterSqlite3Module;
