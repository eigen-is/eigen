import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { CALENDAR_DB_CONFIG } from '../lib/calendar/db-config';
import { PATHS, SERVER_DATABASES, SERVER_DIR } from '../lib/config/paths';
import { MOUNT_DB_CONFIG } from '../lib/mount/db-config';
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

// A metadata.db this build wrote, put back to how 0.4.x left it: v10 and v11 change no table v9 had, so a file
// without the list of old sheets and stamped 9 is a v9 file. `shares` adds one file shared with those entries.
export function ageMountToV9(filePath: string, shares?: OldShare[]): void {
    const db = new Database(filePath, { readwrite: true, create: false });
    try {
        db.exec('DROP TABLE old_sheets; UPDATE __schema_version SET version = 9;');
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
