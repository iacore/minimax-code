import type { AppDb } from './client.js';
import { sql } from './sql.js';

/** Read one committed JSON value from the shared local runtime KV table. */
export function readPreferenceValue<T = unknown>(db: AppDb, key: string): T | undefined {
  const row = db.get<{ valueJson: string }>(
    sql`SELECT value_json AS valueJson FROM local_runtime_preferences WHERE key = ${key} LIMIT 1`,
  );
  if (!row) return undefined;
  try {
    return JSON.parse(row.valueJson) as T;
  } catch {
    return undefined;
  }
}

/** Insert or replace one JSON value without retaining process-local state. */
export function upsertPreferenceValue(db: AppDb, key: string, value: unknown): void {
  const valueJson = JSON.stringify(value);
  if (valueJson === undefined) {
    throw new TypeError('Preference value must be JSON-serializable');
  }
  db.run(
    sql`INSERT INTO local_runtime_preferences (key, value_json) VALUES (${key}, ${valueJson})
      ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json`,
  );
}

/** Insert one JSON value only when the key is still free; the first writer wins. */
export function insertPreferenceValueIfAbsent(db: AppDb, key: string, value: unknown): void {
  const valueJson = JSON.stringify(value);
  if (valueJson === undefined) {
    throw new TypeError('Preference value must be JSON-serializable');
  }
  db.run(
    sql`INSERT INTO local_runtime_preferences (key, value_json) VALUES (${key}, ${valueJson})
      ON CONFLICT (key) DO NOTHING`,
  );
}

/** Delete one value; deleting a missing row is intentionally idempotent. */
export function deletePreferenceValue(db: AppDb, key: string): void {
  db.run(sql`DELETE FROM local_runtime_preferences WHERE key = ${key}`);
}
