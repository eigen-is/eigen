// The Drizzle table of a Home's notifications.db: one row per notification, which a repeat of its tag replaces. The
// NotificationCenter queries it, and its migrations create it.

import type { NotificationDetails } from '@workspace/lib/types/notification';
import type { Reference } from '@workspace/lib/types/owner';
import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const notifications = sqliteTable('notifications', {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    actor: text('actor').$type<Reference>(),
    title: text('title').notNull(),
    body: text('body'),
    tag: text('tag').unique(),
    read: integer('read', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    details: text('details', { mode: 'json' }).$type<NotificationDetails | null>(),
});
