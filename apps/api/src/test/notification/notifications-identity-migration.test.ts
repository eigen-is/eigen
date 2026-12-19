import type { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalDatabase } from '../../lib/core/managed-database';
import { NOTIFICATION_CENTER_DB_CONFIG, notificationCenterDbConfig } from '../../lib/notification-center/db-config';
import { accountsFrom, NotConvertedError } from '../../lib/user/update-accounts';
import { readRows, schemaVersionAt, writeDatabaseAt } from '../db-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import { TEST_DATA_DIR } from '../test-env';

const DIR = join(TEST_DATA_DIR, 'notifications-identity-migration');
mkdirSync(DIR, { recursive: true });
let counter = 0;
const nextDbPath = () => join(DIR, `notifications-${counter++}.db`);

const ANNA = { id: 'annaAAAAAAAAAAAAAAAAAAAAAAAAAAAA', email: 'anna@acme.test' };
const ACCOUNTS = () =>
    accountsFrom(
        () => [ANNA],
        (address) => address.endsWith('@acme.test'),
    );

function writeV2(seed: (db: Database) => void): string {
    const filePath = nextDbPath();
    writeDatabaseAt(NOTIFICATION_CENTER_DB_CONFIG, 2, filePath, seed);
    return filePath;
}

function addNotification(db: Database, id: string, type: string, actorEmail: string | null, tag?: string) {
    db.run(`INSERT INTO notifications (id, type, actorEmail, title, body, tag) VALUES (?, ?, ?, ?, 'Body', ?)`, [
        id,
        type,
        actorEmail,
        `${id} title`,
        tag ?? null,
    ]);
}

const rowsIn = (filePath: string) =>
    readRows<{ id: string; actor: string | null; tag: string | null; title: string }>(
        filePath,
        'SELECT id, actor, tag, title FROM notifications ORDER BY id',
    );

afterAll(() => rmSync(DIR, { recursive: true, force: true }));

describe('notifications.db v3, the actor and the tag', () => {
    test('with the accounts, the actor and the person in a tag become references, and a mail has no actor', async () => {
        const filePath = writeV2((db) => {
            addNotification(db, 'a-member', 'share', 'Anna@acme.test', 'share:o:m:p');
            addNotification(db, 'b-guest', 'share', 'jan@other.test');
            addNotification(db, 'c-nobody', 'comment-reply', 'gone@acme.test');
            addNotification(db, 'd-request', 'access-request', 'anna@acme.test', 'access-request:o:m:p:anna@acme.test');
            addNotification(
                db,
                'e-mention',
                'mention-comment',
                'jan@other.test',
                'mention:o:m:p:c.eigenchat:anna@acme.test',
            );
            addNotification(db, 'f-mail', 'mail', 'anna@acme.test', 'mail:new');
            addNotification(db, 'g-alert', 'admin-alert', null, 'backup-verify-o');
        });

        await (await openLocalDatabase(notificationCenterDbConfig(ACCOUNTS()), filePath)).close();

        expect(schemaVersionAt(filePath)).toBe(3);
        expect(rowsIn(filePath)).toEqual([
            { id: 'a-member', actor: ANNA.id, tag: 'share:o:m:p', title: 'a-member title' },
            { id: 'b-guest', actor: 'jan@other.test', tag: null, title: 'b-guest title' },
            { id: 'c-nobody', actor: 'gone@acme.test', tag: null, title: 'c-nobody title' },
            { id: 'd-request', actor: ANNA.id, tag: `access-request:o:m:p:${ANNA.id}`, title: 'd-request title' },
            {
                id: 'e-mention',
                actor: 'jan@other.test',
                tag: `mention:o:m:p:c.eigenchat:${ANNA.id}`,
                title: 'e-mention title',
            },
            { id: 'f-mail', actor: null, tag: 'mail:new', title: 'f-mail title' },
            { id: 'g-alert', actor: null, tag: 'backup-verify-o', title: 'g-alert title' },
        ]);
        const columns = readRows<{ name: string }>(filePath, 'PRAGMA table_info(notifications)').map((c) => c.name);
        expect(columns).not.toContain('actorEmail');
    });

    test('with no accounts, a file with an own-domain actor is refused and keeps it, at every open', async () => {
        const filePath = writeV2((db) => addNotification(db, 'a-member', 'share', 'anna@acme.test'));

        for (const _attempt of [1, 2]) {
            const refused = await rejectionOf(openLocalDatabase(NOTIFICATION_CENTER_DB_CONFIG, filePath));
            expect(refused).toBeInstanceOf(NotConvertedError);
            expect(schemaVersionAt(filePath)).toBe(2);
            expect(readRows(filePath, 'SELECT actorEmail FROM notifications')).toEqual([
                { actorEmail: 'anna@acme.test' },
            ]);
        }
    });

    test('with no accounts, a new file, an empty one and one with only mail and alerts migrate', async () => {
        const fresh = nextDbPath();
        const empty = writeV2(() => {});
        const actorless = writeV2((db) => {
            addNotification(db, 'f-mail', 'mail', 'anna@acme.test', 'mail:new');
            addNotification(db, 'g-alert', 'admin-alert', null);
        });

        for (const filePath of [fresh, empty, actorless]) {
            await (await openLocalDatabase(NOTIFICATION_CENTER_DB_CONFIG, filePath)).close();
            expect(schemaVersionAt(filePath)).toBe(3);
        }
        expect(rowsIn(actorless).map((row) => row.actor)).toEqual([null, null]);
    });
});
