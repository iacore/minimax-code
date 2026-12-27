import type { DatabaseLike } from '@mavis/local-runtime';
import { createAppDb, type AppDb, type BetterSqlite3Instance } from '../../src/infra/db/client.js';
import { runMigrations } from '../../src/infra/db/migrate.js';
import { ALL_MIGRATIONS } from '../../src/infra/db/migrations.js';

export function migratePluginTestDatabase(database: DatabaseLike): AppDb {
  runMigrations(database as never, ALL_MIGRATIONS);
  return createAppDb(database as unknown as BetterSqlite3Instance);
}
