// The Drizzle table of a document's comment index: one row per comment thread. The index's database config creates
// and migrates it. This file describes it for the Drizzle queries.

import type { Reference } from '@workspace/lib/types/owner';
import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// The table also has a lastMessageSnippet column from its first version. Nothing reads it, so the
// schema leaves it out, and new rows leave it empty.
export const comments = sqliteTable('comments', {
    chatName: text('chatName').primaryKey(),
    status: text('status').notNull().default('open').$type<'open' | 'resolved'>(),
    resolvedBy: text('resolvedBy').$type<Reference>(),
    resolvedAt: integer('resolvedAt', { mode: 'timestamp' }),
    lastAuthor: text('lastAuthor').$type<Reference>(),
    lastActivityAt: integer('lastActivityAt', { mode: 'timestamp' }),
    messageCount: integer('messageCount').notNull().default(0),
    createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    // The newest RECENT_TEXT_CAP characters of the thread's text, newest message first. Comment search indexes it.
    recentText: text('recentText'),
    // Null while nobody is assigned.
    assignee: text('assignee').$type<Reference>(),
    // A copy of the card title, which the client sends with each assign or status change. It can be
    // out of date.
    title: text('title'),
});
