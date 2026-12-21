// The Drizzle tables of a mount's metadata.db, such as the tree of paths, the upload queue and the file history. Mount
// and its sibling modules query them, and the mount's migrations create them.

import type { DrivePathDetails, DrivePathType } from '@workspace/lib/types/drive';
import type { DriveACL, DriveVisibility } from '@workspace/lib/types/drive-access';
import type { FileEventDetailsMap, FileEventType } from '@workspace/lib/types/file-history';
import type { Reference } from '@workspace/lib/types/owner';
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const paths = sqliteTable('paths', {
    id: text('id').primaryKey(),
    file: text('file').notNull().default(''),
    name: text('name').notNull(),
    type: text('type').notNull().$type<DrivePathType>(),
    parentId: text('parentId'),
    ownerId: text('ownerId').notNull(),
    mimeType: text('mimeType').notNull(),
    // A folder's NULL size means its cached size was dropped, and the next read computes it again.
    size: integer('size').default(0),
    thumbnail: text('thumbnail'),
    acl: text('acl', { mode: 'json' }).$type<DriveACL[] | null>(),
    visibility: text('visibility').notNull().$type<DriveVisibility>().default('private'),
    visibilityExpiresAt: integer('visibilityExpiresAt', { mode: 'timestamp' }),
    sharingRestricted: integer('sharingRestricted', { mode: 'boolean' }).notNull().default(false),
    details: text('details', { mode: 'json' }).$type<DrivePathDetails>(),
    hash: text('hash'),
    createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer('updatedAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    trashedAt: integer('trashedAt', { mode: 'timestamp' }),
    trashedFrom: text('trashedFrom'),
    // Whether a folder above the row is a document, so the row is one of its parts. Set at the insert and never
    // changed, as nothing moves a row across a document's edge.
    inDocument: integer('inDocument', { mode: 'boolean' }).notNull().default(false),
    // The Drive-wide content search. A write of a text file's body, or a container's sync, sets contentDirty, and the
    // content reindex sweep clears it. contentIndexedAt holds a container to one extract every two minutes.
    contentDirty: integer('contentDirty').notNull().default(0),
    contentIndexedAt: integer('contentIndexedAt', { mode: 'timestamp' }),
});

// One row per storage key an S3 mount still owes an upload. `stagingPath` is a bare file name, so a moved data folder
// still works, times are milliseconds, and a plain file a restore staged has no SQLite header to check (`isDatabase`).
export const pendingUploads = sqliteTable('pending_uploads', {
    storageKey: text('storageKey').primaryKey(),
    stagingPath: text('stagingPath').notNull(),
    attempt: integer('attempt').notNull().default(0),
    enqueuedAt: integer('enqueuedAt').notNull(),
    nextAttemptAt: integer('nextAttemptAt').notNull(),
    isDatabase: integer('isDatabase', { mode: 'boolean' }).notNull().default(true),
});

// The key an item's bytes are moving to on a `local` mount. The row write deletes it, so one that a mount finds when
// it opens was cut short by a crash.
export const pendingMoves = sqliteTable('pending_moves', {
    pathId: text('pathId')
        .primaryKey()
        .references(() => paths.id, { onDelete: 'cascade' }),
    toKey: text('toKey').notNull(),
});

export const fileEvents = sqliteTable(
    'file_events',
    {
        id: text('id').primaryKey(),
        pathId: text('pathId')
            .notNull()
            .references(() => paths.id, { onDelete: 'cascade' }),
        eventType: text('eventType').notNull().$type<FileEventType>(),
        actor: text('actor').notNull().$type<Reference>(),
        details: text('details', { mode: 'json' }).$type<FileEventDetailsMap[keyof FileEventDetailsMap] | null>(),
        createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    },
    (table) => ({
        pathCreated: index('idx_file_events_path_created').on(table.pathId, table.createdAt),
    }),
);

export const pathWatchers = sqliteTable(
    'path_watchers',
    {
        pathId: text('pathId')
            .notNull()
            .references(() => paths.id, { onDelete: 'cascade' }),
        userId: text('userId').notNull(),
        createdAt: integer('createdAt', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    },
    (table) => ({
        pk: primaryKey({ columns: [table.pathId, table.userId] }),
        userIdx: index('idx_path_watchers_user').on(table.userId),
    }),
);

// The sheets of a format Eigen 0.5.0 cannot read, listed once by the migration that made this table. The mount
// deletes each listed path when it next opens to serve, and a sheet made since is never on it.
export const oldSheets = sqliteTable('old_sheets', {
    pathId: text('pathId')
        .primaryKey()
        .references(() => paths.id, { onDelete: 'cascade' }),
});
