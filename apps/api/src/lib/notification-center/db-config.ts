// The schema of a Home's notifications.db, as one list of versioned migrations. The database runs the ones a file
// lacks when the Home opens it. One that turns a stored address into a member's id asks the accounts it is built
// with, which only the update pass has, so every other opener refuses such a file.

import type { DatabaseConfig } from '../core/managed-database';
import type { UpdateAccounts } from '../user/update-accounts';
import { NO_ACCOUNTS } from '../user/update-accounts';
import * as schema from './schema';

export function notificationCenterDbConfig(accounts: UpdateAccounts): DatabaseConfig<typeof schema> {
    return {
        name: 'notification-center',
        currentVersion: 3,
        schema,
        // FULL: a notification lives only here, so one the bell showed must survive a power loss.
        synchronous: 'FULL',
        migrations: [
            {
                version: 1,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE IF NOT EXISTS notifications (
                        id TEXT PRIMARY KEY,
                        type TEXT NOT NULL,
                        actorEmail TEXT,
                        title TEXT NOT NULL,
                        body TEXT,
                        tag TEXT UNIQUE,
                        read INTEGER NOT NULL DEFAULT 0,
                        createdAt INTEGER NOT NULL DEFAULT (unixepoch())
                    );

                    CREATE INDEX IF NOT EXISTS idx_notifications_read_createdAt ON notifications(read, createdAt);
                    CREATE INDEX IF NOT EXISTS idx_notifications_createdAt ON notifications(createdAt);
                `),
            },
            {
                version: 2,
                up: (db) => db.exec(`ALTER TABLE notifications ADD COLUMN details TEXT;`),
            },
            {
                // Until 0.5.0 a notification named who acted by address, and so did the tag of an access request and
                // of a mention, at its end. Each becomes a reference. A mail names its sender only by the From line,
                // which anyone can write, so it has no actor. The text keeps the names it was written with.
                version: 3,
                up: (db) => {
                    db.exec(`ALTER TABLE notifications ADD COLUMN actor TEXT;`);
                    const rows = db
                        .query<{ id: string; type: string; actorEmail: string | null; tag: string | null }, []>(
                            `SELECT id, type, actorEmail, tag FROM notifications
                             WHERE actorEmail IS NOT NULL OR tag LIKE 'access-request:%' OR tag LIKE 'mention:%'`,
                        )
                        .all();
                    const write = db.prepare(`UPDATE notifications SET actor = ?, tag = ? WHERE id = ?`);
                    // An own-domain address that nobody holds names nobody, and is kept as the plain address.
                    const person = (address: string) => accounts.convertAddress(address) ?? address;
                    for (const row of rows) {
                        const actor = row.type !== 'mail' && row.actorEmail ? person(row.actorEmail) : null;
                        let tag = row.tag;
                        const named = tag?.slice(tag.lastIndexOf(':') + 1);
                        if (tag && named?.includes('@') && /^(access-request|mention):/.test(tag)) {
                            tag = `${tag.slice(0, -named.length)}${person(named)}`;
                        }
                        write.run(actor, tag, row.id);
                    }
                    write.finalize();
                    db.exec(`ALTER TABLE notifications DROP COLUMN actorEmail;`);
                },
            },
        ],
    };
}

export const NOTIFICATION_CENTER_DB_CONFIG = notificationCenterDbConfig(NO_ACCOUNTS);
