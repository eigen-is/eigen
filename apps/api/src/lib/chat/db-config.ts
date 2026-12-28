// How a chat room's data.db is opened and migrated, from the first table to today's columns. Each chat file holds
// one, so a migration runs when a room's database is next opened, such as for a post or a page of messages.

import type { DatabaseConfig } from '../core/managed-database';
import { DEFAULT_RETENTION } from '../versioning/retention';
import * as schema from './schema';

export const CHAT_ROOM_DB_CONFIG: DatabaseConfig<typeof schema> = {
    name: 'chatroom',
    currentVersion: 4,
    schema,
    // FULL: a message exists nowhere else, so an acknowledged post must survive a power loss.
    synchronous: 'FULL',
    snapshot: { policy: DEFAULT_RETENTION, writesPerSnapshot: 100 },
    migrations: [
        {
            version: 1,
            up: (db) =>
                db.exec(`
                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    authorId TEXT NOT NULL,
                    authorEmail TEXT NOT NULL,
                    type TEXT NOT NULL,
                    content TEXT NOT NULL,
                    attachments TEXT,
                    whisperTo TEXT,
                    replyTo TEXT,
                    editedAt INTEGER,
                    deletedAt INTEGER,
                    createdAt INTEGER NOT NULL DEFAULT (unixepoch())
                );
                CREATE TABLE IF NOT EXISTS read_state (
                    userId TEXT PRIMARY KEY,
                    lastReadMessageId TEXT,
                    lastReadAt INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_messages_createdAt ON messages(createdAt);
                CREATE INDEX IF NOT EXISTS idx_messages_replyTo ON messages(replyTo);
                CREATE INDEX IF NOT EXISTS idx_messages_authorId ON messages(authorId);
            `),
        },
        {
            // The message row's authorId and the per-user read_state table, which nothing read, go.
            version: 2,
            up: (db) =>
                db.exec(`
                DROP INDEX IF EXISTS idx_messages_authorId;
                ALTER TABLE messages DROP COLUMN authorId;
                DROP TABLE IF EXISTS read_state;
            `),
        },
        {
            // The author is a reference. An address an older build stored is one of the kind email, so it stays.
            version: 3,
            up: (db) => db.exec('ALTER TABLE messages RENAME COLUMN authorEmail TO author'),
        },
        {
            // A delete removes the row. The rows an older build only marked deleted go too, or they would show again.
            version: 4,
            up: (db) =>
                db.exec(`
                DELETE FROM messages WHERE deletedAt IS NOT NULL;
                ALTER TABLE messages DROP COLUMN deletedAt;
            `),
        },
    ],
};
