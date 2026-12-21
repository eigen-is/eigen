// The schema of every mount's metadata.db, as one list of versioned migrations. The database runs the ones a file
// lacks when a mount opens it, and a backup restore refuses an archived metadata.db newer than the last one. A
// migration that ran never changes, so each one keeps what it needs inline and says why it exists. One that turns a
// stored address into a member's id asks the accounts it is built with, which only the update pass has.

import { isSearchableTextFile } from '@workspace/lib/constants';
import type { DatabaseConfig } from '../core/managed-database';
import type { UpdateAccounts } from '../user/update-accounts';
import { NO_ACCOUNTS } from '../user/update-accounts';
import * as schema from './schema';

// The schema every mount's metadata.db is migrated to.
const CURRENT_VERSION = 16;

export function mountDbConfig(accounts: UpdateAccounts): DatabaseConfig<typeof schema> {
    return {
        name: 'mount-metadata',
        currentVersion: CURRENT_VERSION,
        schema,
        // FULL: the Drive tree itself. A sync client that got a 201 and then finds the row gone deletes its local file.
        synchronous: 'FULL',
        migrations: [
            {
                version: 1,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE IF NOT EXISTS paths (
                        id TEXT PRIMARY KEY,
                        file TEXT NOT NULL DEFAULT '',
                        name TEXT NOT NULL,
                        type TEXT NOT NULL,
                        parentId TEXT,
                        ownerId TEXT NOT NULL,
                        mimeType TEXT NOT NULL,
                        size INTEGER DEFAULT 0,
                        thumbnail TEXT,
                        acl TEXT,
                        visibility TEXT DEFAULT 'private',
                        sharingRestricted INTEGER NOT NULL DEFAULT 0,
                        details TEXT,
                        hash TEXT,
                        trashedAt INTEGER,
                        trashedFrom TEXT,
                        createdAt INTEGER DEFAULT (unixepoch()),
                        updatedAt INTEGER DEFAULT (unixepoch()),
                        FOREIGN KEY (parentId) REFERENCES paths(id) ON DELETE CASCADE
                    );

                    CREATE INDEX IF NOT EXISTS idx_paths_ownerId ON paths(ownerId);
                    CREATE INDEX IF NOT EXISTS idx_paths_type ON paths(type);
                    CREATE INDEX IF NOT EXISTS idx_paths_mimeType ON paths(mimeType);
                    CREATE INDEX IF NOT EXISTS idx_paths_parentId_name ON paths(parentId, name);
                    CREATE INDEX IF NOT EXISTS idx_paths_type_parentId ON paths(type, parentId);
                    CREATE INDEX IF NOT EXISTS idx_paths_trashed_from
                        ON paths(trashedFrom, trashedAt) WHERE trashedFrom IS NOT NULL;
                    CREATE INDEX IF NOT EXISTS idx_paths_parent_trash
                        ON paths(parentId, trashedAt);
                `),
            },
            {
                version: 2,
                up: (db) =>
                    db.exec(`
                    CREATE VIRTUAL TABLE IF NOT EXISTS paths_fts USING fts5(
                        name,
                        content='paths',
                        content_rowid='rowid',
                        tokenize='porter unicode61'
                    );

                    CREATE TRIGGER IF NOT EXISTS paths_ai AFTER INSERT ON paths BEGIN
                        INSERT INTO paths_fts(rowid, name) VALUES (new.rowid, new.name);
                    END;

                    CREATE TRIGGER IF NOT EXISTS paths_ad AFTER DELETE ON paths BEGIN
                        INSERT INTO paths_fts(paths_fts, rowid, name) VALUES ('delete', old.rowid, old.name);
                    END;

                    -- Gate on name change so trivial updates (size/hash/thumbnail/trashedAt/acl/details)
                    -- don't churn the FTS shadow tables. mail's draft updates rewrite multiple indexed
                    -- columns and can't usefully gate; drive only indexes name, so the gate is safe.
                    CREATE TRIGGER IF NOT EXISTS paths_au AFTER UPDATE ON paths
                        WHEN old.name IS NOT new.name
                    BEGIN
                        INSERT INTO paths_fts(paths_fts, rowid, name) VALUES ('delete', old.rowid, old.name);
                        INSERT INTO paths_fts(rowid, name) VALUES (new.rowid, new.name);
                    END;

                    INSERT INTO paths_fts(rowid, name) SELECT rowid, name FROM paths;
                `),
            },
            {
                // Non-file rows (folders + eigendoc containers) shift from "always 0" to
                // lazy-computed: NULL = needs recompute, populated on first read.
                version: 3,
                up: (db) =>
                    db.exec(`
                    UPDATE paths SET size = NULL WHERE type != 'file';
                `),
            },
            {
                // Write-behind upload queue. Additive; never touches existing rows.
                version: 4,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE IF NOT EXISTS pending_uploads (
                        storageKey TEXT PRIMARY KEY,
                        stagingPath TEXT NOT NULL,
                        attempt INTEGER NOT NULL DEFAULT 0,
                        enqueuedAt INTEGER NOT NULL,
                        nextAttemptAt INTEGER NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_pending_uploads_next ON pending_uploads(nextAttemptAt);
                `),
            },
            {
                // File history + watch. Additive; never touches existing rows.
                version: 5,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE IF NOT EXISTS file_events (
                        id TEXT PRIMARY KEY,
                        pathId TEXT NOT NULL,
                        eventType TEXT NOT NULL,
                        actorUserId TEXT NOT NULL,
                        actorEmail TEXT NOT NULL,
                        details TEXT,
                        createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                        FOREIGN KEY (pathId) REFERENCES paths(id) ON DELETE CASCADE
                    );
                    CREATE INDEX IF NOT EXISTS idx_file_events_path_created ON file_events(pathId, createdAt);

                    CREATE TABLE IF NOT EXISTS path_watchers (
                        pathId TEXT NOT NULL,
                        userId TEXT NOT NULL,
                        createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                        PRIMARY KEY (pathId, userId),
                        FOREIGN KEY (pathId) REFERENCES paths(id) ON DELETE CASCADE
                    );
                    CREATE INDEX IF NOT EXISTS idx_path_watchers_user ON path_watchers(userId);
                `),
            },
            {
                // The Drive-wide content index is additive and can be built again. The five container types are
                // EIGEN_DOC_TYPES as at v6, kept literal so this migration never shifts when that constant changes.
                version: 6,
                up: (db) => {
                    db.exec(`
                    CREATE TABLE IF NOT EXISTS path_content (
                        pathId TEXT PRIMARY KEY,
                        body TEXT NOT NULL
                    );

                    CREATE VIRTUAL TABLE IF NOT EXISTS paths_content_fts USING fts5(
                        body,
                        content='path_content',
                        content_rowid='rowid',
                        tokenize='porter unicode61'
                    );

                    CREATE TRIGGER IF NOT EXISTS path_content_ai AFTER INSERT ON path_content BEGIN
                        INSERT INTO paths_content_fts(rowid, body) VALUES (new.rowid, new.body);
                    END;
                    CREATE TRIGGER IF NOT EXISTS path_content_ad AFTER DELETE ON path_content BEGIN
                        INSERT INTO paths_content_fts(paths_content_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
                    END;
                    CREATE TRIGGER IF NOT EXISTS path_content_au AFTER UPDATE ON path_content BEGIN
                        INSERT INTO paths_content_fts(paths_content_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
                        INSERT INTO paths_content_fts(rowid, body) VALUES (new.rowid, new.body);
                    END;

                    -- Atomic cleanup: a deleted path takes its content row (and FTS shadow) with it.
                    CREATE TRIGGER IF NOT EXISTS path_content_cleanup AFTER DELETE ON paths BEGIN
                        DELETE FROM path_content WHERE pathId = old.id;
                    END;

                    ALTER TABLE paths ADD COLUMN contentDirty INTEGER NOT NULL DEFAULT 0;
                    ALTER TABLE paths ADD COLUMN contentIndexedAt INTEGER;

                    -- Backfill containers: mark every eigendoc-type row dirty so the first sweep
                    -- indexes pre-existing content. Touches ONLY contentDirty (not name/updatedAt),
                    -- so paths_fts is untouched.
                    UPDATE paths SET contentDirty = 1
                    WHERE trashedAt IS NULL
                      AND type IN ('doc', 'sheets', 'slides', 'stickies', 'chat');
                `);

                    // Text files through isSearchableTextFile, so the rule lives in one place.
                    const files = db
                        .query<{ id: string; name: string; mimeType: string }, []>(
                            `SELECT id, name, mimeType FROM paths WHERE type = 'file' AND trashedAt IS NULL`,
                        )
                        .all();
                    const mark = db.prepare(`UPDATE paths SET contentDirty = 1 WHERE id = ?`);
                    for (const f of files) {
                        if (isSearchableTextFile(f.mimeType, f.name)) mark.run(f.id);
                    }
                    mark.finalize();
                },
            },
            {
                // Two creates of one name can both pass assertUniqueName and share a disk path on a by-name mount.
                // The partial unique index makes the loser throw, which mount.ts answers with 409.
                version: 7,
                up: (db) => {
                    // The index cannot be created over a duplicate, so every one but the oldest is renamed first, rows
                    // trashed with a folder included (restoreDescendants checks no conflict). Only `name` changes.

                    // This folds case as SQLite's LOWER() does, ASCII letters only, like the index and
                    // assertUniqueName, so the dedup renames exactly the rows CREATE UNIQUE INDEX would reject.
                    const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
                    // The suffix goes before the extension. A leading dot makes a dotfile, not an extension, as in
                    // buildStorageKey.
                    const split = (name: string): { base: string; ext: string } => {
                        const dot = name.lastIndexOf('.');
                        return dot > 0 ? { base: name.slice(0, dot), ext: name.slice(dot) } : { base: name, ext: '' };
                    };

                    const parents = db
                        .query<{ parentId: string }, []>(`
                            SELECT DISTINCT parentId FROM (
                                SELECT parentId FROM paths
                                WHERE trashedFrom IS NULL AND parentId IS NOT NULL
                                GROUP BY parentId, LOWER(name)
                                HAVING COUNT(*) > 1
                            )
                        `)
                        .all();

                    const cohortInParent = db.query<{ id: string; name: string }, [string]>(
                        `SELECT id, name FROM paths WHERE parentId = ? AND trashedFrom IS NULL ORDER BY createdAt ASC, rowid ASC`,
                    );
                    const rename = db.prepare(`UPDATE paths SET name = ? WHERE id = ?`);

                    for (const { parentId } of parents) {
                        const rows = cohortInParent.all(parentId);
                        // Every lower-name in the parent's dedup cohort, so a generated suffix collides
                        // with nothing live now or after a folder restore.
                        const taken = new Set(rows.map((r) => lower(r.name)));
                        // Group by lower-name in oldest-first order; the first row of each group keeps its name.
                        const groups = new Map<string, { id: string; name: string }[]>();
                        for (const r of rows) {
                            const key = lower(r.name);
                            const g = groups.get(key);
                            if (g) g.push(r);
                            else groups.set(key, [r]);
                        }
                        // The " (n)" suffix rule is inlined, not getUniqueFileName: a later change to that
                        // shared helper must not alter what v7 did to already-migrated rows.
                        for (const group of groups.values()) {
                            for (const dup of group.slice(1)) {
                                const { base, ext } = split(dup.name);
                                let n = 2;
                                let candidate = `${base} (${n})${ext}`;
                                while (taken.has(lower(candidate))) {
                                    n += 1;
                                    candidate = `${base} (${n})${ext}`;
                                }
                                taken.add(lower(candidate));
                                rename.run(candidate, dup.id);
                            }
                        }
                    }
                    rename.finalize();

                    // The scope of getChildByName and assertUniqueName: a trashed item does not block a live name.
                    db.exec(
                        `CREATE UNIQUE INDEX IF NOT EXISTS idx_paths_unique_active_name ON paths(parentId, LOWER(name)) WHERE trashedAt IS NULL;`,
                    );
                },
            },
            {
                version: 8,
                up: (db) =>
                    // A restore stages plain files too, which the queue must not check for a SQLite header.
                    db.exec(`ALTER TABLE pending_uploads ADD COLUMN isDatabase INTEGER NOT NULL DEFAULT 1;`),
            },
            {
                // The item on a Stickies board is called a card, so its events are too. No reader knows the old names.
                version: 9,
                up: (db) =>
                    db.exec(`
                    UPDATE file_events SET eventType = 'card-added' WHERE eventType = 'sticky-added';
                    UPDATE file_events SET eventType = 'card-moved' WHERE eventType = 'sticky-moved';
                    UPDATE file_events SET eventType = 'card-removed' WHERE eventType = 'sticky-removed';
                `),
            },
            {
                // Eigen 0.5.0 cannot read a sheet of the old format, so each is listed, trashed ones too, for the
                // mount to delete when it next opens to serve. The type and MIME type are a sheet's as at v10, literal.
                version: 10,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE old_sheets (
                        pathId TEXT PRIMARY KEY REFERENCES paths(id) ON DELETE CASCADE
                    );
                    INSERT INTO old_sheets (pathId)
                        SELECT id FROM paths WHERE type = 'sheets' AND mimeType = 'application/eigensheets';
                `),
            },
            {
                // Until 0.5.0 a share entry named a person by address. A member's address becomes the member's id,
                // and an address on a member domain that nobody holds is a deleted user's, so its entry goes.
                version: 11,
                up: (db) => {
                    const shared = db
                        .query<{ id: string; name: string; acl: string }, []>(
                            `SELECT id, name, acl FROM paths WHERE acl IS NOT NULL`,
                        )
                        .all();
                    const write = db.prepare(`UPDATE paths SET acl = ? WHERE id = ?`);
                    for (const row of shared) {
                        const entries: { id: string; read: boolean; write: boolean }[] = JSON.parse(row.acl);
                        // Only an address asks the accounts, so a file with none to convert opens without them.
                        if (!entries.some((entry) => entry.id.includes('@'))) continue;
                        // Two entries can come to name one person, such as two spellings of an address. A rights
                        // change replaces one entry per person, so one stays, with the higher rights of the two.
                        const converted = new Map<string, (typeof entries)[number]>();
                        for (const entry of entries) {
                            const id = entry.id.includes('@') ? accounts.convertAddress(entry.id) : entry.id;
                            if (!id) {
                                console.warn(`[mount-metadata] "${row.name}" is no longer shared with ${entry.id}`);
                                continue;
                            }
                            const same = converted.get(id);
                            if (same) {
                                same.read ||= entry.read;
                                same.write ||= entry.write;
                            } else {
                                converted.set(id, { ...entry, id });
                            }
                        }
                        write.run(converted.size > 0 ? JSON.stringify([...converted.values()]) : null, row.id);
                    }
                    write.finalize();
                },
            },
            {
                // Until 0.5.0 a history row named its actor by account id and by address, and its details' people by
                // address. Each becomes one reference, a row whose actor names no one goes, and the two columns go.
                version: 12,
                up: (db) => {
                    db.exec(`
                    CREATE TABLE file_events_v12 (
                        id TEXT PRIMARY KEY,
                        pathId TEXT NOT NULL,
                        eventType TEXT NOT NULL,
                        actor TEXT NOT NULL,
                        details TEXT,
                        createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                        FOREIGN KEY (pathId) REFERENCES paths(id) ON DELETE CASCADE
                    );
                `);
                    const rows = db
                        .query<
                            {
                                rowid: number;
                                id: string;
                                pathId: string;
                                eventType: string;
                                actorUserId: string;
                                actorEmail: string;
                                details: string | null;
                                createdAt: number;
                                name: string;
                            },
                            []
                        >(
                            `SELECT file_events.rowid, file_events.*, paths.name FROM file_events JOIN paths ON paths.id = file_events.pathId`,
                        )
                        .all();
                    const insert = db.prepare(
                        `INSERT INTO file_events_v12 (rowid, id, pathId, eventType, actor, details, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    );
                    // An own-domain address that nobody holds names nobody, and is kept as the plain address.
                    const person = (value: string) =>
                        value.includes('@') ? (accounts.convertAddress(value) ?? value) : value;
                    for (const row of rows) {
                        let details = row.details;
                        // The two kinds that name people, as at v12, literal.
                        if (details && row.eventType === 'acl-changed') {
                            const people: { added: string[]; removed: string[] } = JSON.parse(details);
                            details = JSON.stringify({
                                ...people,
                                added: people.added.map(person),
                                removed: people.removed.map(person),
                            });
                        }
                        if (details && row.eventType === 'assigned') {
                            const assigned: { assignee: string } = JSON.parse(details);
                            details = JSON.stringify({ ...assigned, assignee: person(assigned.assignee) });
                        }
                        const actor = accounts.convertActor(row.actorUserId, row.actorEmail);
                        if (!actor) {
                            console.warn(
                                `[mount-metadata] "${row.name}" loses a history row by ${row.actorEmail || row.actorUserId}`,
                            );
                            continue;
                        }
                        insert.run(row.rowid, row.id, row.pathId, row.eventType, actor, details, row.createdAt);
                    }
                    insert.finalize();
                    db.exec(`
                    DROP TABLE file_events;
                    ALTER TABLE file_events_v12 RENAME TO file_events;
                    CREATE INDEX idx_file_events_path_created ON file_events(pathId, createdAt);
                `);
                },
            },
            {
                // The content reindex reads only the rows this index holds. From v13 every write shifts the cached
                // folder sizes, so a size an older build left wrong would stay wrong: each is counted again on read.
                version: 13,
                up: (db) =>
                    db.exec(`
                    CREATE INDEX idx_paths_content_dirty ON paths(contentIndexedAt)
                        WHERE contentDirty = 1 AND trashedAt IS NULL;
                    UPDATE paths SET size = NULL WHERE type != 'file';
                `),
            },
            {
                // Few rows are shared, so the acl index answers which are; each row keeps whether a document holds it.
                version: 14,
                up: (db) =>
                    db.exec(`
                    CREATE INDEX IF NOT EXISTS idx_paths_acl ON paths(id) WHERE acl IS NOT NULL;
                    ALTER TABLE paths ADD COLUMN inDocument INTEGER NOT NULL DEFAULT 0;
                    WITH RECURSIVE parts(id) AS (
                        SELECT part.id FROM paths part JOIN paths doc ON doc.id IN (part.parentId, part.trashedFrom)
                        WHERE doc.type IN ('doc', 'stickies', 'slides', 'sheets', 'chat', 'vector')
                        UNION
                        SELECT part.id FROM paths part JOIN parts ON part.parentId = parts.id
                        UNION
                        SELECT part.id FROM paths part JOIN parts ON part.trashedFrom = parts.id
                    )
                    UPDATE paths SET inDocument = 1 WHERE id IN (SELECT id FROM parts);
                    -- The lists of one type compare bytes.
                    UPDATE paths SET mimeType = lower(mimeType) WHERE mimeType != lower(mimeType);
                `),
            },
            {
                // A kill between a disk rename and its row write left a row whose bytes were elsewhere. Each move on a
                // `local` mount is listed here until its row write, so the next open can undo it.
                version: 15,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE pending_moves (
                        pathId TEXT PRIMARY KEY REFERENCES paths(id) ON DELETE CASCADE,
                        toKey TEXT NOT NULL
                    );
                `),
            },
            {
                // The moment a path's General access ends, in Unix seconds; a row past it reads as private.
                version: 16,
                up: (db) => db.exec('ALTER TABLE paths ADD COLUMN visibilityExpiresAt INTEGER;'),
            },
        ],
    };
}

export const MOUNT_DB_CONFIG = mountDbConfig(NO_ACCOUNTS);
