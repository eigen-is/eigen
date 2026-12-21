// The one table of a home's calls.db: its Meetings, each a random link to a call that has no document or chat of its
// own. Who is in a call now is never stored.

import { MEETING_ACCESS } from '@workspace/lib/types/call';
import type { Reference } from '@workspace/lib/types/owner';
import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const meetings = sqliteTable('meetings', {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    access: text('access', { enum: MEETING_ACCESS }).notNull(),
    createdBy: text('createdBy').$type<Reference>().notNull(),
    createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});
