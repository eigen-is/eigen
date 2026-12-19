import { afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { eq, sql } from 'drizzle-orm';
import type { CollabDocument } from '../../lib/collab/collab-document';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import { FOLD_MAX_UPDATES, FOLD_MIN_BYTES } from '../../lib/collab/db-provider';
import { docSnapshots, docUpdates } from '../../lib/collab/schema';
import { loadYjsState } from '../../lib/collab/yjs-loader';
import { eventLoopTurn } from '../../lib/core';
import { getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, drivePost, getTestContext } from '../setup';
import { eventually } from '../wait-test-helpers';

// The stored updates fold into one snapshot once they hold a share of the document's size, or once there are many of
// them. The fold runs a turn after the update that triggers it and compresses off the event loop, so it must keep the
// updates that land meanwhile, and a close during it must lose nothing.
describe('a collab document folds its updates into one snapshot', () => {
    let ctx: TestContext;
    let home: Home;
    let rootId: string;
    const mountId = 'default';

    beforeAll(async () => {
        ctx = await getTestContext();
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
        home = await getHome(ctx.alice.user.id);
    });

    const spies: { mockRestore: () => void }[] = [];
    afterEach(() => {
        for (const spy of spies.splice(0)) spy.mockRestore();
    });

    async function openDoc(fileName: string): Promise<CollabDocument> {
        const created = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/doc`,
            { fileName: `${fileName}-${crypto.randomUUID()}` },
        );
        return home.drive.getCollabDocument(mountId, created.id);
    }

    function stored(collab: CollabDocument) {
        return home.drive.withDatabase(mountId, COLLAB_DB_CONFIG, collab.dataDbPathId, async (managedDb) => ({
            snapshots: managedDb.db.select().from(docSnapshots).all(),
            updates: managedDb.db.select().from(docUpdates).all(),
            loaded: loadYjsState(managedDb).doc,
        }));
    }

    async function lastUpdateId(collab: CollabDocument): Promise<number> {
        return Math.max(...(await stored(collab)).updates.map((update) => update.id));
    }

    async function foldedThrough(collab: CollabDocument, updateId: number): Promise<void> {
        await eventually(async () => {
            const { snapshots } = await stored(collab);
            return snapshots.some((snapshot) => snapshot.lastUpdateId >= updateId) ? true : undefined;
        }, `a snapshot through update ${updateId}`);
    }

    // Only a fold compresses with the async zstd, so the spy counts the folds, and a held gate parks them. The parked
    // compress answers at once when the gate opens, so the fold has written by the next turn.
    function watchFolds(gate?: Promise<void>) {
        const started = Promise.withResolvers<void>();
        const spy = spyOn(Bun, 'zstdCompress').mockImplementation(async (data, options) => {
            started.resolve();
            await gate;
            return Bun.zstdCompressSync(data, options);
        });
        spies.push(spy);
        return { spy, started: started.promise };
    }

    test('a small document folds once it holds the most updates a load replays', async () => {
        const collab = await openDoc('fold-small');
        const { spy } = watchFolds();
        try {
            const map = collab.doc.getMap('fold');
            for (let i = 1; i < FOLD_MAX_UPDATES; i++) map.set('n', i);
            // A fold starts on the turn after the update that triggers it.
            await eventLoopTurn();
            expect(spy).toHaveBeenCalledTimes(0);

            map.set('n', FOLD_MAX_UPDATES);
            await foldedThrough(collab, await lastUpdateId(collab));
            const { snapshots, updates, loaded } = await stored(collab);
            expect({ snapshots: snapshots.length, updates: updates.length, n: loaded.getMap('fold').get('n') }).toEqual(
                {
                    snapshots: 1,
                    updates: 0,
                    n: FOLD_MAX_UPDATES,
                },
            );
        } finally {
            await home.drive.closeCollabDocument(mountId, collab.path.id);
        }
    });

    test('a big document waits for more update bytes than a small one before it folds', async () => {
        const collab = await openDoc('fold-big');
        const { spy } = watchFolds();
        try {
            const map = collab.doc.getMap('fold');
            // A fresh document folds after FOLD_MIN_BYTES, and this snapshot is 8 times that.
            map.set('base', 'b'.repeat(8 * FOLD_MIN_BYTES));
            await foldedThrough(collab, await lastUpdateId(collab));
            expect(spy).toHaveBeenCalledTimes(1);

            // Over a small document's limit, under a quarter of this one, and 300 updates.
            map.set('more', 'm'.repeat(1.5 * FOLD_MIN_BYTES));
            for (let i = 0; i < 300; i++) map.set('n', i);
            await eventLoopTurn();
            expect(spy).toHaveBeenCalledTimes(1);

            map.set('last', 'l'.repeat(FOLD_MIN_BYTES));
            await foldedThrough(collab, await lastUpdateId(collab));
            expect(spy).toHaveBeenCalledTimes(2);
        } finally {
            await home.drive.closeCollabDocument(mountId, collab.path.id);
        }
    });

    test('updates that land while a fold compresses stay stored after it', async () => {
        const collab = await openDoc('fold-concurrent');
        const gate = Promise.withResolvers<void>();
        const { started } = watchFolds(gate.promise);
        try {
            const map = collab.doc.getMap('fold');
            map.set('big', 'x'.repeat(FOLD_MIN_BYTES));
            await started;
            for (let i = 0; i < 10; i++) map.set(`during-${i}`, i);
            const lastDuring = await lastUpdateId(collab);
            gate.resolve();
            await gate.promise;
            await eventLoopTurn();

            const { snapshots, updates, loaded } = await stored(collab);
            expect(snapshots).toHaveLength(1);
            expect(updates.map((update) => update.id).filter((id) => id > snapshots[0].lastUpdateId)).toHaveLength(10);
            expect(updates.at(-1)?.id).toBe(lastDuring);
            expect(loaded.getMap('fold').toJSON()).toEqual(collab.doc.getMap('fold').toJSON());
        } finally {
            await home.drive.closeCollabDocument(mountId, collab.path.id);
        }
    });

    test('a close and a reopen while a fold compresses lose nothing', async () => {
        const collab = await openDoc('fold-close');
        const gate = Promise.withResolvers<void>();
        const { started } = watchFolds(gate.promise);
        const map = collab.doc.getMap('fold');
        map.set('big', 'x'.repeat(FOLD_MIN_BYTES));
        await started;
        map.set('during', 'kept');
        // Opened again before the close ends, the next document keeps data.db open, so a late fold would land in it.
        const closing = home.drive.closeCollabDocument(mountId, collab.path.id);
        const reopened = await home.drive.getCollabDocument(mountId, collab.path.id);
        await closing;
        try {
            gate.resolve();
            await gate.promise;
            await eventLoopTurn();

            const { loaded } = await stored(reopened);
            expect(loaded.getMap('fold').get('during')).toBe('kept');
        } finally {
            await home.drive.closeCollabDocument(mountId, collab.path.id);
        }
    });

    // A fold would write the rows after the snapshot alone and delete the snapshot.
    test('a corrupt snapshot refuses the open and stays stored', async () => {
        const collab = await openDoc('fold-corrupt');
        collab.doc.getMap('fold').set('kept', 'yes');
        await home.drive.closeCollabDocument(mountId, collab.path.id);
        const garbage = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
        await home.drive.withDatabase(mountId, COLLAB_DB_CONFIG, collab.dataDbPathId, async (managedDb) => {
            managedDb.db.update(docSnapshots).set({ stateData: garbage }).run();
        });
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        spies.push(errors);

        expect(await rejectionOf(home.drive.getCollabDocument(mountId, collab.path.id))).toMatchObject({ status: 410 });

        expect(home.drive.hasCollabDocument(mountId, collab.path.id)).toBe(false);
        const snapshots = await home.drive.withDatabase(
            mountId,
            COLLAB_DB_CONFIG,
            collab.dataDbPathId,
            async (managedDb) =>
                managedDb.db.select().from(docSnapshots).where(eq(docSnapshots.stateData, garbage)).all(),
        );
        expect(snapshots).toHaveLength(1);
    });

    test('an update whose row failed to insert is in the snapshot the close writes', async () => {
        const created = await openDoc('fold-failed-insert');
        await home.drive.closeCollabDocument(mountId, created.path.id);
        // Reopened, so data.db holds a snapshot and no update rows.
        const collab = await home.drive.getCollabDocument(mountId, created.path.id);
        const run = (statement: string) =>
            home.drive.withDatabase(mountId, COLLAB_DB_CONFIG, collab.dataDbPathId, async (managedDb) => {
                managedDb.db.run(sql.raw(statement));
            });
        await run(
            `CREATE TRIGGER fail_update BEFORE INSERT ON doc_updates BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`,
        );
        const errors = spyOn(console, 'error').mockImplementation(() => {});
        spies.push(errors);
        try {
            collab.doc.getMap('fold').set('kept', 'yes');
            expect(errors.mock.calls).toEqual([
                [expect.stringMatching(/^\[DbProvider\] Error storing update for /), expect.any(Error)],
            ]);
        } finally {
            await run('DROP TRIGGER fail_update');
        }
        await home.drive.closeCollabDocument(mountId, collab.path.id);

        const reopened = await home.drive.getCollabDocument(mountId, collab.path.id);
        try {
            expect(reopened.doc.getMap('fold').get('kept')).toBe('yes');
        } finally {
            await home.drive.closeCollabDocument(mountId, collab.path.id);
        }
    });
});
