import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { eventLoopTurn } from '../../lib/core';
import { ApiError } from '../../lib/core/errors';
import { getHome } from '../../lib/home/get-home';
import type { Home } from '../../lib/home/home';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { statusOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, getTestContext } from '../setup';

const MOUNT = 'default';

// A trash sends nothing to the homes a path is shared with. What Bob's Shared with me lists must still match
// what Alice's ACL and trash say, whatever runs at the same time.
describe('Shared with me around a trash', () => {
    let ctx: TestContext;
    let alice: Home;
    let bob: Home;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        alice = await getHome(ctx.alice.user.id);
        bob = await getHome(ctx.bob.user.id);
        rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, 'root')).id;
    });

    async function shareWithBob(pathId: string): Promise<void> {
        await alice.drive.updateACLDelta(
            MOUNT,
            pathId,
            { add: [{ id: ctx.bob.user.email, read: true, write: false }] },
            alice.user,
        );
        await drainHomeDeliveries();
    }

    async function inBobsList(pathId: string): Promise<boolean> {
        await drainHomeDeliveries();
        return (await bob.drive.getSharedPathsWithMe()).some((p) => p.id === pathId);
    }

    test('a trash that fails keeps the item in Bob’s Shared with me', async () => {
        const folder = await alice.drive.createFolder(
            MOUNT,
            rootId,
            `failing-trash-${crypto.randomUUID()}`,
            alice.user,
        );
        await shareWithBob(folder.id);
        expect(await inBobsList(folder.id)).toBe(true);

        const { mount } = await alice.drive.resolveFile(MOUNT, folder.id);
        const spy = spyOn(mount, 'trashPath').mockImplementationOnce(async () => {
            throw new ApiError(503, 'storage unavailable');
        });
        const status = await statusOf(alice.drive.deletePath(MOUNT, folder.id, alice.user));
        spy.mockRestore();

        expect(status).toBe(503);
        expect((await mount.getPath(folder.id))?.trashedAt).toBeNull();
        expect(await inBobsList(folder.id)).toBe(true);
    });

    test('a share that lands while a folder goes to the trash never reaches Bob', async () => {
        const folder = await alice.drive.createFolder(
            MOUNT,
            rootId,
            `share-during-trash-${crypto.randomUUID()}`,
            alice.user,
        );
        const inner = await alice.drive.createFileFromData(
            MOUNT,
            folder.id,
            'inner.txt',
            'text/plain',
            Buffer.from('x'),
            alice.user,
        );
        const { mount } = await alice.drive.resolveFile(MOUNT, folder.id);
        // The share passes its checks before the trash, and its row write waits until the trash is in.
        const trashDone = Promise.withResolvers<void>();
        const updatePath = mount.updatePath.bind(mount);
        const writeSpy = spyOn(mount, 'updatePath').mockImplementationOnce(async (...args) => {
            await trashDone.promise;
            return updatePath(...args);
        });
        const trashPath = mount.trashPath.bind(mount);
        let share: Promise<unknown> = Promise.resolve();
        const trashSpy = spyOn(mount, 'trashPath').mockImplementationOnce(async (pathId) => {
            share = shareWithBob(inner.id).catch((e: unknown) => e);
            const trashedItem = await trashPath(pathId);
            trashDone.resolve();
            return trashedItem;
        });
        try {
            await alice.drive.deletePath(MOUNT, folder.id, alice.user);
        } finally {
            trashSpy.mockRestore();
            writeSpy.mockRestore();
        }
        const result = await share;

        expect(result instanceof ApiError && result.status).toBe(404);
        expect((await mount.getPath(inner.id))?.acl).toBeNull();
        expect(await inBobsList(inner.id)).toBe(false);
    });

    async function newFile(name: string): Promise<DrivePath> {
        const fileName = `${name}-${crypto.randomUUID()}.txt`;
        return alice.drive.createFileFromData(MOUNT, rootId, fileName, 'text/plain', Buffer.from('x'), alice.user);
    }

    test('sharing changes and a trash of one path run in the order they came, past a refused one', async () => {
        const file = await newFile('in-order');
        const { mount } = await alice.drive.resolveFile(MOUNT, file.id);
        const share = (id: string) =>
            alice.drive.updateACLDelta(MOUNT, file.id, { add: [{ id, read: true, write: false }] }, alice.user);
        const gate = Promise.withResolvers<void>();
        const updatePath = mount.updatePath.bind(mount);
        const writeSpy = spyOn(mount, 'updatePath').mockImplementationOnce(async (...args) => {
            await gate.promise;
            return updatePath(...args);
        });
        try {
            const first = share(ctx.bob.user.id);
            const refused = statusOf(
                alice.drive.updateACLDelta(MOUNT, file.id, { visibilityExpiresAt: new Date(0) }, alice.user),
            );
            const second = share(ctx.charlie.user.id);
            const trash = alice.drive.deletePath(MOUNT, file.id, alice.user);
            // The trash reads the path before it queues, and all of that ends within the turn.
            await eventLoopTurn();
            const late = statusOf(share('late@other.example'));
            gate.resolve();

            await Promise.all([first, second, trash]);
            expect([await refused, await late]).toEqual([400, 404]);
        } finally {
            writeSpy.mockRestore();
        }
        const trashed = await mount.getPath(file.id);
        expect(trashed?.trashedAt).toBeInstanceOf(Date);
        expect(trashed?.acl).toMatchObject([{ id: ctx.bob.user.id }, { id: ctx.charlie.user.id }]);
    });

    // Each takes the path's own lock too, and the trash and the rename the tree's, so a wrong order would hang here.
    test('a save, a rename, a share and a trash of one file at once all finish and leave it free', async () => {
        const file = await newFile('at-once');
        const { mount } = await alice.drive.resolveFile(MOUNT, file.id);
        const outcomes = await Promise.allSettled([
            alice.drive.deletePath(MOUNT, file.id, alice.user),
            alice.drive.writeFileContent(MOUNT, file.id, Buffer.from('saved'), { user: alice.user }),
            alice.drive.renamePath(MOUNT, file.id, `renamed-${file.name}`, alice.user),
            shareWithBob(file.id),
            alice.drive.deletePath(MOUNT, file.id, alice.user),
        ]);
        const refusals = outcomes.flatMap((outcome) => (outcome.status === 'rejected' ? [outcome.reason] : []));
        expect(refusals.filter((reason) => !(reason instanceof ApiError))).toEqual([]);
        expect((await mount.getPath(file.id))?.trashedAt).toBeInstanceOf(Date);

        await alice.drive.restorePath(MOUNT, file.id, alice.user);
        const add = [{ id: ctx.charlie.user.id, read: true, write: false }];
        await alice.drive.updateACLDelta(MOUNT, file.id, { add }, alice.user);
        expect((await mount.getPath(file.id))?.acl).toMatchObject([
            { id: ctx.bob.user.id },
            { id: ctx.charlie.user.id },
        ]);
    });
});
