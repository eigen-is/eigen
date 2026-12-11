// The tables of a chat room's data.db, and the order and filters its queries share, such as the keyset every page of
// messages walks. A message names its author and a whisper's reader by reference.

import type { ChatAttachment, ChatMessageType } from '@workspace/lib/types/chat';
import type { Reference } from '@workspace/lib/types/owner';
import { and, asc, desc, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const messages = sqliteTable('messages', {
    id: text('id').primaryKey(),
    author: text('author').notNull().$type<Reference>(),
    type: text('type').notNull().$type<ChatMessageType>(),
    content: text('content').notNull(),
    attachments: text('attachments', { mode: 'json' }).$type<ChatAttachment[] | null>(),
    whisperTo: text('whisperTo').$type<Reference>(),
    replyTo: text('replyTo'),
    editedAt: integer('editedAt', { mode: 'timestamp' }),
    deletedAt: integer('deletedAt', { mode: 'timestamp' }),
    createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

// The keyset every page of messages walks. createdAt is whole seconds: rowid breaks the tie, so a page edge
// inside a second skips nothing.
export const NEWEST_FIRST = [desc(messages.createdAt), desc(sql`rowid`)];
export const OLDEST_FIRST = [asc(messages.createdAt), asc(sql`rowid`)];

// The messages a search indexes: live ones, never a whisper, whose text only its two participants may read.
export const SEARCHABLE_MESSAGES = and(isNull(messages.deletedAt), ne(messages.type, 'whisper'));

// A deleted message keeps its row, so an edit or a delete finds only a live one.
export function liveMessage(id: string) {
    return and(eq(messages.id, id), isNull(messages.deletedAt));
}

export function olderThan(cursor: { createdAt: Date; rowid: number }) {
    return or(
        lt(messages.createdAt, cursor.createdAt),
        and(eq(messages.createdAt, cursor.createdAt), lt(sql`rowid`, cursor.rowid)),
    );
}

export function newerThan(cursor: { createdAt: Date; rowid: number }) {
    return or(
        gt(messages.createdAt, cursor.createdAt),
        and(eq(messages.createdAt, cursor.createdAt), gt(sql`rowid`, cursor.rowid)),
    );
}
