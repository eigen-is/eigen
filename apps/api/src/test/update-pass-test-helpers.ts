import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { CALENDAR_DB_CONFIG } from '../lib/calendar/db-config';
import { PATHS, SERVER_DATABASES, SERVER_DIR } from '../lib/config/paths';
import { MOUNT_DB_CONFIG } from '../lib/mount/db-config';
import { NOTIFICATION_CENTER_DB_CONFIG } from '../lib/notification-center/db-config';
import { SHARE_REGISTRY_DB_CONFIG } from '../lib/share/db-config';
import { readRows, writeDatabaseAt } from './db-test-helpers';
import { TEST_DATA_DIR } from './test-env';

// Data roots as Eigen 0.4.x left them, for the update pass: each database is written by the migrations that existed
// before 0.5.0 and then seeded.

export type OldShare = { id: string; read: boolean; write: boolean };

export const share = (id: string): OldShare => ({ id, read: true, write: false });

// An empty data root of its own, beside the worker's.
export function newDataRoot(name: string): string {
    const root = mkdtempSync(join(TEST_DATA_DIR, `${name}-`));
    mkdirSync(join(root, SERVER_DIR), { recursive: true });
    return root;
}

// users3.db with the account rows the pass reads. An account with no role is a member.
export function writeAccounts(root: string, accounts: { id: string; email: string; role?: string }[]): void {
    const db = new Database(join(root, SERVER_DIR, SERVER_DATABASES.users), { create: true });
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS "user" (
            "id" TEXT PRIMARY KEY NOT NULL, "name" TEXT NOT NULL, "email" TEXT NOT NULL UNIQUE,
            "email_verified" INTEGER NOT NULL, "image" TEXT, "created_at" INTEGER NOT NULL,
            "updated_at" INTEGER NOT NULL, "role" TEXT
        )`);
        for (const account of accounts) {
            db.run(
                `INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at, role)
                 VALUES (?, ?, ?, 1, 0, 0, ?)`,
                [account.id, account.email, account.email, account.role ?? null],
            );
        }
    } finally {
        db.close();
    }
}

export function mountDbPath(root: string, homesDir: string, folder: string, mountId = 'default'): string {
    return join(root, homesDir, folder, PATHS.DRIVE.ROOT, mountId, PATHS.DRIVE.METADATA_DB);
}

// A v9 metadata.db with one file per entry of `acls` and one sheet per entry of `sheets`, each shared as given.
export function writeOldMount(
    filePath: string,
    acls: Record<string, OldShare[]>,
    sheets: Record<string, OldShare[]> = {},
): void {
    writeDatabaseAt(MOUNT_DB_CONFIG, 9, filePath, (db) => {
        db.run(
            `INSERT INTO paths (id, name, type, ownerId, mimeType) VALUES ('root', 'Drive', 'folder', 'owner', 'x')`,
        );
        const add = db.prepare(
            `INSERT INTO paths (id, name, type, parentId, ownerId, mimeType, acl) VALUES (?, ?, ?, 'root', 'owner', ?, ?)`,
        );
        for (const [id, acl] of Object.entries(acls)) add.run(id, id, 'file', 'text/plain', JSON.stringify(acl));
        for (const [id, acl] of Object.entries(sheets)) {
            add.run(id, id, 'sheets', 'application/eigensheets', acl.length > 0 ? JSON.stringify(acl) : null);
        }
        add.finalize();
    });
}

// A metadata.db this build wrote, put back to how 0.4.x left it: v10 added the list of old sheets, v12 named a
// history row's actor once, v13 indexed the dirty rows, v14 the shared rows and marked the parts of documents, v15 added
// the list of pending moves, v16 the end of a General access, and v11 changed no table, so a file without the lists,
// the indexes, the mark and the end, with the old history and stamped 9 is a v9 file. `shares` adds one file shared with those entries.
export function ageMountToV9(filePath: string, shares?: OldShare[]): void {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.exec(`DROP TABLE old_sheets; ${BEFORE_V12} UPDATE __schema_version SET version = 9;`);
        if (!shares) return;
        db.run(
            `INSERT INTO paths (id, name, type, parentId, ownerId, mimeType, acl)
             SELECT 'shared-file', 'Shared file', 'file', id, ownerId, 'text/plain', ? FROM paths WHERE parentId IS NULL`,
            [JSON.stringify(shares)],
        );
    } finally {
        db.close();
    }
}

// A metadata.db this build wrote, put back to v11, the last version before the history named its actor once.
export function ageMountToV11(filePath: string): void {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.exec(`${BEFORE_V12} UPDATE __schema_version SET version = 11;`);
    } finally {
        db.close();
    }
}

// The history as v5 made it, no end of a General access, no list of pending moves, no index of the dirty or the shared
// rows, and no mark on the parts of documents. The address of a member's row is not known here, and a row with none
// keeps its id.
const BEFORE_V12 = `
    ALTER TABLE paths DROP COLUMN visibilityExpiresAt;
    DROP TABLE pending_moves;
    DROP INDEX idx_paths_content_dirty;
    DROP INDEX idx_paths_acl;
    ALTER TABLE paths DROP COLUMN inDocument;
    CREATE TABLE file_events_v11 (
        id TEXT PRIMARY KEY,
        pathId TEXT NOT NULL,
        eventType TEXT NOT NULL,
        actorUserId TEXT NOT NULL,
        actorEmail TEXT NOT NULL,
        details TEXT,
        createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
        FOREIGN KEY (pathId) REFERENCES paths(id) ON DELETE CASCADE
    );
    INSERT INTO file_events_v11 (rowid, id, pathId, eventType, actorUserId, actorEmail, details, createdAt)
        SELECT rowid, id, pathId, eventType, actor, CASE WHEN actor LIKE '%@%' THEN actor ELSE '' END, details, createdAt
        FROM file_events;
    DROP TABLE file_events;
    ALTER TABLE file_events_v11 RENAME TO file_events;
    CREATE INDEX idx_file_events_path_created ON file_events(pathId, createdAt);
`;

// A history row as 0.4.x wrote it, in a metadata.db at v9 or v11.
export function addOldHistoryRow(
    filePath: string,
    row: { id: string; pathId: string; actorUserId: string; actorEmail: string; eventType?: string; details?: object },
): void {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.run(
            `INSERT INTO file_events (id, pathId, eventType, actorUserId, actorEmail, details) VALUES (?, ?, ?, ?, ?, ?)`,
            [
                row.id,
                row.pathId,
                row.eventType ?? 'edited',
                row.actorUserId,
                row.actorEmail,
                row.details ? JSON.stringify(row.details) : null,
            ],
        );
    } finally {
        db.close();
    }
}

// Each history row of a metadata.db as the current build reads it: its actor and its details.
export function historyIn(filePath: string): Record<string, { actor: string; details: unknown }> {
    const rows = readRows<{ id: string; actor: string; details: string | null }>(
        filePath,
        'SELECT id, actor, details FROM file_events',
    );
    return Object.fromEntries(
        rows.map((row) => [row.id, { actor: row.actor, details: row.details && JSON.parse(row.details) }]),
    );
}

export function notificationsDbPath(root: string, homesDir: string, folder: string): string {
    return join(root, homesDir, folder, PATHS.NOTIFICATIONS.DB);
}

// A v2 notifications.db with one notification per row, as 0.4.x wrote them.
export function writeOldNotifications(
    filePath: string,
    rows: { id: string; type: string; actorEmail: string | null; tag?: string }[],
): void {
    writeDatabaseAt(NOTIFICATION_CENTER_DB_CONFIG, 2, filePath, (db) => {
        for (const row of rows) {
            db.run(`INSERT INTO notifications (id, type, actorEmail, title, tag) VALUES (?, ?, ?, 'Title', ?)`, [
                row.id,
                row.type,
                row.actorEmail,
                row.tag ?? null,
            ]);
        }
    });
}

// A notifications.db this build wrote, put back to v2, which named a notification's actor by address.
export function ageNotificationsToV2(filePath: string): void {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.exec(`
            ALTER TABLE notifications ADD COLUMN actorEmail TEXT;
            ALTER TABLE notifications DROP COLUMN actor;
            UPDATE __schema_version SET version = 2;
        `);
    } finally {
        db.close();
    }
}

// Each notification of a notifications.db as the current build reads it: its actor and its tag.
export function notificationsIn(filePath: string): Record<string, { actor: string | null; tag: string | null }> {
    const rows = readRows<{ id: string; actor: string | null; tag: string | null }>(
        filePath,
        'SELECT id, actor, tag FROM notifications',
    );
    return Object.fromEntries(rows.map((row) => [row.id, { actor: row.actor, tag: row.tag }]));
}

export function calendarDbPath(root: string, homesDir: string, folder: string): string {
    return join(root, homesDir, folder, PATHS.CALENDAR.DB);
}

// A v2 calendar.db with one calendar that holds an event and the given shares.
export function writeOldCalendar(filePath: string, shareTargets: string[]): void {
    writeDatabaseAt(CALENDAR_DB_CONFIG, 2, filePath, (db) => {
        const shares = shareTargets.map((targetId) => ({ targetId, permission: 'read' }));
        db.run(`INSERT INTO calendars (id, name, color, isDefault, shares) VALUES ('work', 'Work', '#2563eb', 1, ?)`, [
            shares.length > 0 ? JSON.stringify(shares) : null,
        ]);
        db.exec(`
            INSERT INTO resources (id, calendarId, uri, uid, ics, etag, resourceCtag)
                VALUES ('r1', 'work', 'one.ics', 'one@eigen', x'00', 'e', 1);
            INSERT INTO events (id, resourceId, calendarId, uid, title, startTime, endTime)
                VALUES ('e1', 'r1', 'work', 'one@eigen', 'Standup', 0, 0);
        `);
    });
}

export function registryPath(root: string): string {
    return join(root, SERVER_DIR, SERVER_DATABASES.shares);
}

// A v1 eigen.db with the given pairs of owner and target.
export function writeOldRegistry(root: string, rows: [fromUserId: string, target: string][] = []): void {
    writeDatabaseAt(SHARE_REGISTRY_DB_CONFIG, 1, registryPath(root), (db) => {
        for (const row of rows) db.run('INSERT INTO share_registry (fromUserId, targetIdentifier) VALUES (?, ?)', row);
    });
}

export function registryRows(root: string): string[] {
    return readRows<{ pair: string }>(
        registryPath(root),
        `SELECT fromUserId || ' → ' || targetIdentifier AS pair FROM share_registry ORDER BY pair`,
    ).map((row) => row.pair);
}

// The share entries of each shared path in a metadata.db, by path id.
export function sharesIn(filePath: string): Record<string, string[]> {
    const rows = readRows<{ id: string; acl: string }>(filePath, 'SELECT id, acl FROM paths WHERE acl IS NOT NULL');
    return Object.fromEntries(
        rows.map((row) => {
            const acl: OldShare[] = JSON.parse(row.acl);
            return [row.id, acl.map((entry) => entry.id)];
        }),
    );
}

// Runs with EIGEN_DATA_ROOT pointing at `root`, as a server started on that folder.
export async function onDataRoot<T>(root: string, run: () => T | Promise<T>): Promise<T> {
    const worker = process.env['EIGEN_DATA_ROOT'];
    process.env['EIGEN_DATA_ROOT'] = root;
    try {
        return await run();
    } finally {
        process.env['EIGEN_DATA_ROOT'] = worker;
    }
}
