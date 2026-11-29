// The tables of a collab document's data.db, for Drizzle. Two hold Yjs state as blobs that may be
// zstd-compressed: one row per update, and one row for the snapshot the updates fold into. The third
// holds one row, the format that content is in.

import { sql } from 'drizzle-orm';
import { blob, integer, sqliteTable } from 'drizzle-orm/sqlite-core';

export const docUpdates = sqliteTable('doc_updates', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    updateData: blob('updateData', { mode: 'buffer' }).notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

export const docSnapshots = sqliteTable('doc_snapshots', {
    id: integer('id').primaryKey({ autoIncrement: true }),
    stateData: blob('stateData', { mode: 'buffer' }).notNull(),
    lastUpdateId: integer('lastUpdateId').notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp' }).default(sql`(unixepoch())`),
});

export const docFormat = sqliteTable('doc_format', {
    id: integer('id').primaryKey(),
    version: integer('version').notNull(),
});
