import { sqliteTable, text } from '../schema-core.js';

export const preferences = sqliteTable('local_runtime_preferences', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
});
