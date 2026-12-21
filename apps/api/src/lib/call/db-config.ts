// The schema of a home's calls.db, as versioned migrations. Calls opens the file through the managed database the first
// time somebody makes a Meeting.

import type { DatabaseConfig } from '../core/managed-database';
import * as schema from './schema';

export const CALLS_DB_CONFIG: DatabaseConfig<typeof schema> = {
    name: 'calls',
    currentVersion: 1,
    schema,
    // FULL: a Meeting's link is in other people's mail, so an acknowledged one must survive a power loss.
    synchronous: 'FULL',
    migrations: [
        {
            version: 1,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS meetings (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    access TEXT NOT NULL,
                    createdBy TEXT NOT NULL,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch())
                );
            `),
        },
    ],
};
