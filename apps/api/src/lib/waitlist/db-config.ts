// The schema of the server-wide waitlist.db, as versioned migrations: one row per address that asked for an invite,
// with its invite and the account it became. The waitlist opens the file through the managed database at its first
// use, which runs the migrations it lacks.

import type { DatabaseConfig } from '../core/managed-database';
import * as schema from './schema';

export const WAITLIST_DB_CONFIG: DatabaseConfig<typeof schema> = {
    name: 'waitlist',
    currentVersion: 1,
    schema,
    // FULL: a sign-up lives only here, so an acknowledged one must survive a power loss.
    synchronous: 'FULL',
    migrations: [
        {
            version: 1,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS waitlist (
                    id TEXT PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE,
                    notes TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending',
                    inviteToken TEXT UNIQUE,
                    inviteExpiresAt INTEGER,
                    invitedAt INTEGER,
                    registeredAt INTEGER,
                    userId TEXT,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch()),
                    updatedAt INTEGER NOT NULL DEFAULT (unixepoch())
                );

                CREATE INDEX IF NOT EXISTS idx_waitlist_status ON waitlist(status);
                CREATE INDEX IF NOT EXISTS idx_waitlist_inviteToken ON waitlist(inviteToken);
            `),
        },
    ],
};
