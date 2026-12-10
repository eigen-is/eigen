// The schema versions of the share registry's database, the server-wide eigen.db. The registry opens it through
// openLocalDatabase, which runs the migrations a database file has not had yet. Version 2 is the mark that the update
// pass of Eigen 0.5.0 ran: the pass builds the config with the rows it collected from every home, and every other
// opener gets the config with none.

import type { DatabaseConfig } from '../core/managed-database';
import { NotConvertedError } from '../user/update-accounts';
import * as schema from './schema';

type RegistryRow = typeof schema.shareRegistry.$inferSelect;

export function shareRegistryDbConfig(shares: readonly RegistryRow[] | null): DatabaseConfig<typeof schema> {
    return {
        name: 'share-registry',
        currentVersion: 2,
        schema,
        // FULL: the durable record of a share to a guest or a team, which nothing else can rebuild.
        synchronous: 'FULL',
        migrations: [
            {
                version: 1,
                up: (db) =>
                    db.exec(`
                    CREATE TABLE IF NOT EXISTS share_registry (
                        fromUserId TEXT NOT NULL,
                        targetIdentifier TEXT NOT NULL,
                        PRIMARY KEY (fromUserId, targetIdentifier)
                    );

                    CREATE INDEX IF NOT EXISTS idx_share_registry_target ON share_registry(targetIdentifier);
                `),
            },
            {
                // Until 0.5.0 a row named a member by address and a team by its id in lower case, so the update pass
                // replaces them all. With no rows given only an empty registry passes: one from before is never kept.
                version: 2,
                up: (db) => {
                    if (!shares) {
                        if (db.query('SELECT 1 FROM share_registry LIMIT 1').get()) throw new NotConvertedError();
                        return;
                    }
                    db.run('DELETE FROM share_registry');
                    const add = db.prepare(
                        'INSERT OR IGNORE INTO share_registry (fromUserId, targetIdentifier) VALUES (?, ?)',
                    );
                    for (const row of shares) add.run(row.fromUserId, row.targetIdentifier);
                    add.finalize();
                },
            },
        ],
    };
}

export const SHARE_REGISTRY_DB_CONFIG = shareRegistryDbConfig(null);
