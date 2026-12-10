// The layout of a collab document's data.db: the Yjs updates as they arrive, the one snapshot they
// fold into, and the format that content is in. The managed database layer runs these migrations when
// it opens the file, and it saves a version of the file once enough writes have piled up.

import type { DatabaseConfig } from '../core/managed-database';
import { DEFAULT_RETENTION } from '../versioning/retention';
import * as schema from './schema';

export const COLLAB_DB_CONFIG: DatabaseConfig<typeof schema> = {
    name: 'collab',
    currentVersion: 2,
    schema,
    // NORMAL: every editor holds the Yjs document and sends its updates again when it reconnects.
    synchronous: 'NORMAL',
    snapshot: { policy: DEFAULT_RETENTION, writesPerSnapshot: 100 },
    migrations: [
        {
            version: 1,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS doc_updates (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    updateData BLOB NOT NULL,
                    createdAt INTEGER DEFAULT (unixepoch())
                );
                CREATE TABLE IF NOT EXISTS doc_snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    stateData BLOB NOT NULL,
                    lastUpdateId INTEGER NOT NULL,
                    createdAt INTEGER DEFAULT (unixepoch())
                );
            `),
        },
        {
            // The format of the Yjs content, in one row shaped like the schema version's. Every document from
            // before this stamp is at format 1, as a new one is.
            version: 2,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS doc_format (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    version INTEGER NOT NULL
                );
                INSERT OR IGNORE INTO doc_format (id, version) VALUES (1, 1);
            `),
        },
    ],
};
