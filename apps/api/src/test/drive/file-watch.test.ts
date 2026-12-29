import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { DrivePath } from '@workspace/lib/types';
import type { FileEvent, PathWatchStatus } from '@workspace/lib/types/file-history';
import { CARD_TITLE_MAX_LENGTH } from '@workspace/lib/types/file-history';
import type { Notification } from '@workspace/lib/types/notification';
import type { SSEventNotificationCreated } from '@workspace/lib/types/sse';
import { SSEventType } from '@workspace/lib/types/sse';
import * as Y from 'yjs';
import { eventLoopTurn } from '../../lib/core';
import { getSharedDrive } from '../../lib/drive/get-drive';
import { getHome } from '../../lib/home';
import * as homeRelay from '../../lib/home/home-relay';
import { getUserById } from '../../lib/user';
import * as references from '../../lib/user/references';
import { makeSpyConn, syncUpdateMessage } from '../collab-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    chatPost,
    collectSSE,
    createTestGuest,
    driveDeleteForever,
    driveGet,
    driveMove,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    driveUpload,
    driveUploadMultiple,
    getTestContext,
} from '../setup';
import { eventually, findOrFail, present } from '../wait-test-helpers';

function fileEventTag(ownerId: string, mountId: string, pathId: string): string {
    return `file-event:${ownerId}:${mountId}:${pathId}`;
}

async function notificationsFor(userId: string): Promise<Notification[]> {
    const home = await getHome(userId);
    return home.notifications.list();
}

// The watcher deliveries run after the request answers, so wait until the rows the test needs have landed.
async function notificationsWhen(
    userId: string,
    ready: (rows: Notification[]) => boolean,
    what: string,
): Promise<Notification[]> {
    return eventually(async () => {
        const rows = await notificationsFor(userId);
        return ready(rows) ? rows : undefined;
    }, what);
}

function hasTitle(rows: Notification[], tag: string, title: string): boolean {
    return rows.some((n) => n.tag === tag && n.title === title);
}

describe('File watch + fan-out', () => {
    let ctx: TestContext;
    let aliceToken: string;
    let bobToken: string;
    let aliceOwnerId: string;
    let mountId: string;
    // A fresh folder per run, so a rerun finds none of the names below taken.
    let parentId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceToken = ctx.alice.user.sessionToken;
        bobToken = ctx.bob.user.sessionToken;
        aliceOwnerId = ctx.alice.user.id;

        const mounts = await assertJson<{ id: string }[]>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/mounts`),
        );
        mountId = mounts[0].id;
        const root = await assertJson<{ id: string }>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/root`),
        );
        const parent = await drivePost(aliceToken, aliceOwnerId, mountId, `folder/${root.id}`, {
            folderName: `watch-${crypto.randomUUID()}`,
        });
        parentId = parent.id;
    });

    async function createFolder(name: string): Promise<DrivePath> {
        return drivePost(aliceToken, aliceOwnerId, mountId, `folder/${parentId}`, { folderName: name });
    }

    async function shareWith(pathId: string, email: string): Promise<void> {
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${pathId}/acl`, {
            add: [{ id: email, read: true, write: false }],
        });
    }

    function watch(token: string, pathId: string): Promise<Response> {
        return authedRequest(token, `/drive/${aliceOwnerId}/${mountId}/path/${pathId}/watch`, { method: 'POST' });
    }

    function unwatch(token: string, pathId: string): Promise<Response> {
        return authedRequest(token, `/drive/${aliceOwnerId}/${mountId}/path/${pathId}/watch`, { method: 'DELETE' });
    }

    async function watchStatus(token: string, pathId: string): Promise<PathWatchStatus> {
        return assertJson<PathWatchStatus>(
            await authedRequest(token, `/drive/${aliceOwnerId}/${mountId}/path/${pathId}/watch`),
        );
    }

    test('watch requires read access: 403 unshared, 200 after share', async () => {
        const folder = await createFolder('WatchACL');

        const denied = await watch(bobToken, folder.id);
        expect(denied.status).toBe(403);

        await shareWith(folder.id, ctx.bob.user.email);
        const allowed = await watch(bobToken, folder.id);
        expect(allowed.status).toBe(200);
        expect(await allowed.json()).toEqual({ success: true });
    });

    test('folder watch cascades to nested descendants', async () => {
        const folder = await createFolder('WatchCascade');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);

        // Nested subfolder created by alice → bob notified (burst tag on the watched folder)
        const sub = await drivePost<DrivePath>(aliceToken, aliceOwnerId, mountId, `folder/${folder.id}`, {
            folderName: 'Nested',
        });
        // File two levels deep → uploaded (burst tag on subfolder), then renamed (tag on file)
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, sub.id, new File(['x'], 'deep.txt'));
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'deeper.txt' });

        const notifications = await notificationsWhen(
            ctx.bob.user.id,
            (rows) =>
                hasTitle(rows, fileEventTag(aliceOwnerId, mountId, file.id), 'Alice Test renamed') &&
                [folder.id, sub.id].every((id) => rows.some((n) => n.tag === fileEventTag(aliceOwnerId, mountId, id))),
            'the cascade notifications',
        );
        const tags = notifications.filter((n) => n.type === 'file-event').map((n) => n.tag);
        expect(tags).toContain(fileEventTag(aliceOwnerId, mountId, folder.id));
        expect(tags).toContain(fileEventTag(aliceOwnerId, mountId, sub.id));
        expect(tags).toContain(fileEventTag(aliceOwnerId, mountId, file.id));

        const renamed = notifications.find((n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id));
        expect(renamed?.title).toBe('Alice Test renamed');
        expect(renamed?.body).toBe('deep.txt → deeper.txt');
        expect(renamed?.actor).toBe(testRef(ctx.alice.user.id));
    });

    test('events in an unwatched sibling tree do not notify', async () => {
        const watched = await createFolder('WatchSiblingA');
        const sibling = await createFolder('WatchSiblingB');
        await shareWith(watched.id, ctx.bob.user.email);
        await shareWith(sibling.id, ctx.bob.user.email);
        await watch(bobToken, watched.id);

        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, sibling.id, new File(['x'], 'sib.txt'));
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'sib2.txt' });

        const notifications = await notificationsFor(ctx.bob.user.id);
        const siblingTags = [
            fileEventTag(aliceOwnerId, mountId, sibling.id),
            fileEventTag(aliceOwnerId, mountId, file.id),
        ];
        expect(notifications.some((n) => siblingTags.includes(n.tag ?? ''))).toBe(false);
    });

    test('the actor is never notified about their own events', async () => {
        const folder = await createFolder('WatchSelf');
        const ownWatch = await watch(aliceToken, folder.id);
        expect(ownWatch.status).toBe(200);

        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'self.txt'));
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'self2.txt' });

        const notifications = await notificationsFor(ctx.alice.user.id);
        const ownTags = [fileEventTag(aliceOwnerId, mountId, folder.id), fileEventTag(aliceOwnerId, mountId, file.id)];
        expect(notifications.some((n) => ownTags.includes(n.tag ?? ''))).toBe(false);
    });

    test('a watcher whose share was revoked is silently skipped', async () => {
        const folder = await createFolder('WatchRevoked');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'rev.txt'));

        // Revoke bob's access, then mutate inside the still-watched folder
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${folder.id}/acl`, { remove: [ctx.bob.user.id] });
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'rev2.txt' });

        const notifications = await notificationsFor(ctx.bob.user.id);
        expect(notifications.some((n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id))).toBe(false);
    });

    test('trash notifies folder watchers via the pre-trash chain', async () => {
        const folder = await createFolder('WatchTrash');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'doomed.txt'));

        const res = await driveTrash(aliceToken, aliceOwnerId, mountId, [file.id]);
        expect(res.status).toBe(200);

        const notifications = await notificationsWhen(
            ctx.bob.user.id,
            (rows) => hasTitle(rows, fileEventTag(aliceOwnerId, mountId, file.id), 'Alice Test trashed'),
            'the trash notification',
        );
        const trashed = notifications.find((n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id));
        expect(trashed?.title).toBe('Alice Test trashed');
        expect(trashed?.body).toBe('doomed.txt');
    });

    test('restore notifies via the post-restore chain', async () => {
        const folder = await createFolder('WatchRestore');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'phoenix.txt'));

        await driveTrash(aliceToken, aliceOwnerId, mountId, [file.id]);
        const res = await driveRestore(aliceToken, aliceOwnerId, mountId, [file.id]);
        expect(res.status).toBe(200);

        // Same tag as the trash notification — the upsert leaves the latest verb
        const notifications = await notificationsWhen(
            ctx.bob.user.id,
            (rows) => hasTitle(rows, fileEventTag(aliceOwnerId, mountId, file.id), 'Alice Test restored'),
            'the restore notification',
        );
        const restored = notifications.find((n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id));
        expect(restored?.title).toBe('Alice Test restored');
        expect(restored?.body).toBe('phoenix.txt');
    });

    test('move notifies watchers of both the old and new parent', async () => {
        const oldParent = await createFolder('WatchMoveFrom');
        const newParent = await createFolder('WatchMoveTo');
        await shareWith(oldParent.id, ctx.bob.user.email);
        await shareWith(newParent.id, ctx.charlie.user.email);
        await watch(bobToken, oldParent.id);
        await watch(ctx.charlie.user.sessionToken, newParent.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, oldParent.id, new File(['x'], 'mover.txt'));

        await driveMove(aliceToken, aliceOwnerId, mountId, [file.id], newParent.id);

        const tag = fileEventTag(aliceOwnerId, mountId, file.id);
        const bobMoved = (
            await notificationsWhen(ctx.bob.user.id, (rows) => hasTitle(rows, tag, 'Alice Test moved'), 'bob moved')
        ).find((n) => n.tag === tag);
        const charlieMoved = (
            await notificationsWhen(
                ctx.charlie.user.id,
                (rows) => hasTitle(rows, tag, 'Alice Test moved'),
                'charlie moved',
            )
        ).find((n) => n.tag === tag);
        expect(bobMoved?.title).toBe('Alice Test moved');
        expect(bobMoved?.body).toBe('mover.txt');
        expect(charlieMoved?.title).toBe('Alice Test moved');
        expect(charlieMoved?.body).toBe('mover.txt');
    });

    test('permanent delete notifies watchers and removes the watch rows', async () => {
        const folder = await createFolder('WatchDelete');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'gone.txt'));
        await watch(bobToken, file.id);

        await driveTrash(aliceToken, aliceOwnerId, mountId, [file.id]);
        const res = await driveDeleteForever(aliceToken, aliceOwnerId, mountId, [file.id]);
        expect(res.status).toBe(200);

        const deleteTag = fileEventTag(aliceOwnerId, mountId, file.id);
        const deleted = (
            await notificationsWhen(
                ctx.bob.user.id,
                (rows) => hasTitle(rows, deleteTag, 'Alice Test deleted'),
                'the delete notification',
            )
        ).find((n) => n.tag === deleteTag);
        expect(deleted?.title).toBe('Alice Test deleted');
        expect(deleted?.body).toBe('gone.txt');

        // path_watchers cascade: bob's watch on the file is gone, the folder watch survives
        const watches = await assertJson<DrivePath[]>(await authedRequest(bobToken, `/drive/${aliceOwnerId}/watches`));
        expect(watches.some((w) => w.id === file.id)).toBe(false);
        expect(watches.some((w) => w.id === folder.id)).toBe(true);
    });

    test('a delete forever has handed the watchers their notification by the time it returns', async () => {
        const folder = await createFolder('WatchDeleteAnswer');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'answered.txt'));
        await driveTrash(aliceToken, aliceOwnerId, mountId, [file.id]);
        // The name lookup takes a turn of the event loop, so a delete that did not wait for the watchers returns first.
        const lookUp = references.lookUpReferences;
        const slowLookUp = spyOn(references, 'lookUpReferences').mockImplementation(async (refs) => {
            await eventLoopTurn();
            return lookUp(refs);
        });
        const pushed = spyOn(homeRelay, 'pushToHomes');
        try {
            const home = await getHome(aliceOwnerId);
            await home.drive.permanentlyDelete(mountId, file.id, present(await getUserById(aliceOwnerId), 'Alice'));
            const deliveries = pushed.mock.calls.map(([homeIds, delivery]) => [
                homeIds,
                delivery.type === 'notification' ? delivery.notification.body : delivery.type,
            ]);
            expect(deliveries).toEqual([[[ctx.bob.user.id], 'answered.txt']]);
        } finally {
            slowLookUp.mockRestore();
            pushed.mockRestore();
        }
    });

    test('a link opened until a date tells a watcher, without naming the day', async () => {
        const folder = await createFolder('WatchLink');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const pushed = spyOn(homeRelay, 'pushToHomes');
        try {
            await drivePut(aliceToken, aliceOwnerId, mountId, `path/${folder.id}/acl`, {
                visibility: 'link',
                visibilityExpiresAt: new Date('2099-01-21T00:00:00Z'),
            });
            const told = pushed.mock.calls.flatMap(([homeIds, delivery]) =>
                delivery.type === 'notification' ? [[homeIds, delivery.notification.details]] : [],
            );
            expect(told).toMatchObject([
                [[ctx.bob.user.id], { secondary: 'Anyone with the link can view, with an expiry date' }],
            ]);
        } finally {
            pushed.mockRestore();
        }
    });

    test('a folder delete leaves an item trashed on its own from inside it in the trash, and tells nobody', async () => {
        const folder = await createFolder('WatchDeleteOrphan');
        await shareWith(folder.id, ctx.bob.user.email);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'orphan.txt'));
        await watch(bobToken, file.id);

        await driveTrash(aliceToken, aliceOwnerId, mountId, [file.id]);
        await driveTrash(aliceToken, aliceOwnerId, mountId, [folder.id]);
        const alice = await getHome(aliceOwnerId);
        const emit = spyOn(alice.drive, 'emit');
        let res: Response;
        let emitted: string[];
        try {
            res = await driveDeleteForever(aliceToken, aliceOwnerId, mountId, [folder.id]);
        } finally {
            emitted = emit.mock.calls.map(([type, path]) => `${type} ${path.id}`);
            emit.mockRestore();
        }
        expect(res.status).toBe(200);
        expect((await alice.drive.getPath(mountId, file.id))?.trashedAt).toBeInstanceOf(Date);
        expect(emitted).toEqual([`${SSEventType.DRIVE_FOLDER_DELETED} ${folder.id}`]);
    });

    test('events on items already in trash do not fan out', async () => {
        const folder = await createFolder('WatchTrashedNoFanout');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'silent.txt'));

        await driveTrash(aliceToken, aliceOwnerId, mountId, [file.id]);

        // A trashed item takes no ACL change, so no acl-changed event can follow the trash.
        const acl = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/path/${file.id}/acl`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ add: [{ id: ctx.charlie.user.email, read: true, write: false }] }),
        });
        expect(acl.status).toBe(404);

        const notifications = await notificationsWhen(
            ctx.bob.user.id,
            (rows) => hasTitle(rows, fileEventTag(aliceOwnerId, mountId, file.id), 'Alice Test trashed'),
            'the trash notification',
        );
        const latest = notifications.find((n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id));
        // Still the trash notification — the acl-changed event never fired
        expect(latest?.title).toBe('Alice Test trashed');
        expect(latest?.body).toBe('silent.txt');
    });

    test('coalesce: repeat events within the window upsert one row and refresh the bell without a toast', async () => {
        const folder = await createFolder('WatchCoalesce');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'co.txt'));

        const sse = await collectSSE(ctx.bob.user.id);

        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'co1.txt' });
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'co2.txt' });

        const tag = fileEventTag(aliceOwnerId, mountId, file.id);
        const landed = await notificationsWhen(
            ctx.bob.user.id,
            (rows) => rows.some((n) => n.tag === tag && n.body === 'co1.txt → co2.txt'),
            'the coalesced rename',
        );
        sse.stop();
        const broadcasts = sse.events.filter(
            (e): e is SSEventNotificationCreated => e.type === SSEventType.NOTIFICATION_CREATED && 'tag' in e,
        );
        expect(broadcasts.filter((e) => e.tag === tag)).toHaveLength(1);
        // The repeat re-marks the row unread, so the bell must still hear of it.
        expect(sse.events.filter((e) => e.type === SSEventType.NOTIFICATION_CHANGED)).toHaveLength(1);

        const rows = landed.filter((n) => n.tag === tag);
        expect(rows).toHaveLength(1);
        expect(rows[0].title).toBe('Alice Test renamed');
        expect(rows[0].body).toBe('co1.txt → co2.txt');
    });

    test('burst: multiple uploads into a watched folder collapse to one row tagged on the parent', async () => {
        const folder = await createFolder('WatchBurst');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);

        await driveUploadMultiple(aliceToken, aliceOwnerId, mountId, folder.id, [
            new File(['1'], 'b1.txt'),
            new File(['2'], 'b2.txt'),
            new File(['3'], 'b3.txt'),
        ]);

        const tag = fileEventTag(aliceOwnerId, mountId, folder.id);
        const rows = (
            await notificationsWhen(
                ctx.bob.user.id,
                (all) => all.some((n) => n.tag === tag && n.title.includes('uploaded')),
                'the burst notification',
            )
        ).filter((n) => n.tag === tag);
        expect(rows).toHaveLength(1);
        expect(rows[0].title).toContain('uploaded');
    });

    test('an upload in which one file fails still tells a watcher once of the files that landed', async () => {
        const folder = await createFolder('WatchPartialUpload');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);

        // No file may be called "..", so the server refuses that one.
        const body = new FormData();
        for (const name of ['first.txt', '..', 'last.txt']) body.append('file', new File(['x'], name));
        const pushed = spyOn(homeRelay, 'pushToHomes');
        try {
            const res = await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/file/${folder.id}`, {
                method: 'POST',
                body,
            });
            expect(res.status).toBe(400);
            const told = pushed.mock.calls.flatMap(([homeIds, delivery]) =>
                delivery.type === 'notification' ? [[homeIds, delivery.notification.body]] : [],
            );
            expect(told).toEqual([[[ctx.bob.user.id], 'last.txt']]);
        } finally {
            pushed.mockRestore();
        }
    });

    test('watch status reports direct watches and the nearest watched ancestor', async () => {
        const folder = await createFolder('WatchStatus');
        await shareWith(folder.id, ctx.bob.user.email);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'st.txt'));

        await watch(bobToken, folder.id);

        expect(await watchStatus(bobToken, folder.id)).toEqual({ direct: true });
        expect(await watchStatus(bobToken, file.id)).toEqual({
            direct: false,
            viaAncestor: { pathId: folder.id, name: 'WatchStatus' },
        });
        // Alice's own status is independent of bob's
        expect((await watchStatus(aliceToken, folder.id)).direct).toBe(false);

        const res = await unwatch(bobToken, folder.id);
        expect(res.status).toBe(200);
        expect((await watchStatus(bobToken, folder.id)).direct).toBe(false);
    });

    test('GET /drive/:ownerId/watches lists watched items as hydrated paths', async () => {
        const folder = await createFolder('WatchList');
        await shareWith(folder.id, ctx.bob.user.email);
        const file = await driveUpload(
            aliceToken,
            aliceOwnerId,
            mountId,
            folder.id,
            new File(['x'], 'listed.txt', { type: 'text/plain' }),
        );
        await watch(bobToken, file.id);

        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'listed2.txt' });

        const watches = await assertJson<DrivePath[]>(await authedRequest(bobToken, `/drive/${aliceOwnerId}/watches`));
        const item = findOrFail(watches, (w) => w.id === file.id);
        expect([item.ownerId, item.mountId, item.name, item.type, item.mimeType]).toEqual([
            aliceOwnerId,
            mountId,
            'listed2.txt',
            'file',
            'text/plain',
        ]);
    });

    test('watches the caller can no longer read are filtered out', async () => {
        const folder = await createFolder('WatchListRevoked');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);

        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${folder.id}/acl`, { remove: [ctx.bob.user.id] });

        const watches = await assertJson<DrivePath[]>(await authedRequest(bobToken, `/drive/${aliceOwnerId}/watches`));
        expect(watches.some((w) => w.id === folder.id)).toBe(false);
    });

    test("a path whose share was revoked is no longer among the user's watches, asked of the owner's drive", async () => {
        const folder = await createFolder('WatchOwnerDriveRevoked');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const bob = (await getHome(ctx.bob.user.id)).user;
        const drive = (await getHome(aliceOwnerId)).drive;
        expect((await drive.getWatches(bob)).map((path) => path.id)).toContain(folder.id);

        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${folder.id}/acl`, { remove: [ctx.bob.user.id] });

        expect((await drive.getWatches(bob)).map((path) => path.id)).not.toContain(folder.id);
    });

    test('the watch list keeps exactly the watches some ancestor still grants', async () => {
        const upload = (parentId: string, name: string): Promise<DrivePath> =>
            driveUpload(aliceToken, aliceOwnerId, mountId, parentId, new File(['x'], name));
        const shared = await createFolder('WatchMixShared');
        await shareWith(shared.id, ctx.bob.user.email);
        const inShared = await upload(shared.id, 'in-shared.txt');
        const revoked = await createFolder('WatchMixRevoked');
        await shareWith(revoked.id, ctx.bob.user.email);
        const inRevoked = await upload(revoked.id, 'in-revoked.txt');
        const unshared = await createFolder('WatchMixUnshared');
        const ownGrant = await upload(unshared.id, 'own-grant.txt');
        await shareWith(ownGrant.id, ctx.bob.user.email);
        const watched = [shared, inShared, revoked, inRevoked, ownGrant];
        for (const path of watched) await watch(bobToken, path.id);

        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${revoked.id}/acl`, { remove: [ctx.bob.user.id] });

        const watches = await assertJson<DrivePath[]>(await authedRequest(bobToken, `/drive/${aliceOwnerId}/watches`));
        const listed = new Set(watches.map((w) => w.id));
        expect(watched.filter((p) => listed.has(p.id)).map((p) => p.id)).toEqual([shared.id, inShared.id, ownGrant.id]);
    });

    test('listing shared watches costs the same number of selects however many rows there are', async () => {
        const home = await getHome(aliceOwnerId);
        const bob = await getUserById(ctx.bob.user.id);
        const drive = await getSharedDrive(aliceOwnerId, bob!);
        const countSelects = async (): Promise<number> => {
            await drive.getWatches(bob!); // warm the folder-size cache so only the listing itself is counted
            const spies = home.drive.getMounts().map((mount) => spyOn(mount.db, 'select'));
            try {
                await drive.getWatches(bob!);
                return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
            } finally {
                for (const spy of spies) spy.mockRestore();
            }
        };

        const folder = await createFolder('WatchSelectCount');
        await shareWith(folder.id, ctx.bob.user.email);
        await watch(bobToken, folder.id);
        const before = await countSelects();

        for (const name of ['c1.txt', 'c2.txt', 'c3.txt']) {
            const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], name));
            await watch(bobToken, file.id);
        }
        expect(await countSelects()).toBe(before);
    });

    // A guest's account id goes with the account and the address stays, so a guest is stored as the address.
    test("a guest's change names the guest by address in the history and in a watcher's notification", async () => {
        const guest = await createTestGuest('Actor Guest');
        const folder = await createFolder('WatchGuestActor');
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${folder.id}/acl`, {
            add: [
                { id: guest.email, read: true, write: true },
                { id: ctx.bob.user.email, read: true, write: false },
            ],
        });
        await watch(bobToken, folder.id);
        const file = await driveUpload(aliceToken, aliceOwnerId, mountId, folder.id, new File(['x'], 'by-guest.txt'));

        await drivePut(guest.sessionToken, aliceOwnerId, mountId, `path/${file.id}/rename`, { newName: 'renamed.txt' });

        const events = await assertJson<FileEvent[]>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/path/${file.id}/history`),
        );
        expect(findOrFail(events, (event) => event.eventType === 'renamed').actor).toBe(testRef(guest.email));
        const rows = await notificationsWhen(
            ctx.bob.user.id,
            (list) => list.some((n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id)),
            "the guest's rename",
        );
        const renamed = findOrFail(rows, (n) => n.tag === fileEventTag(aliceOwnerId, mountId, file.id));
        expect(renamed.actor).toBe(testRef(guest.email));
        expect(renamed.title).toBe(`${guest.name} renamed`);
    });

    test('guests cannot watch', async () => {
        const { email, sessionToken: guestToken } = await createTestGuest('Watch Guest');

        const folder = await createFolder('WatchGuest');
        await shareWith(folder.id, email);

        const res = await watch(guestToken, folder.id);
        expect(res.status).toBe(403);
    });
});

describe('File events: collab edits, client posts, comments', () => {
    let ctx: TestContext;
    let aliceToken: string;
    let bobToken: string;
    let aliceOwnerId: string;
    let mountId: string;
    // A fresh folder per run, so a rerun finds none of the names below taken.
    let parentId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceToken = ctx.alice.user.sessionToken;
        bobToken = ctx.bob.user.sessionToken;
        aliceOwnerId = ctx.alice.user.id;

        const mounts = await assertJson<{ id: string }[]>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/mounts`),
        );
        mountId = mounts[0].id;
        const root = await assertJson<{ id: string }>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/root`),
        );
        const parent = await drivePost(aliceToken, aliceOwnerId, mountId, `folder/${root.id}`, {
            folderName: `events-${crypto.randomUUID()}`,
        });
        parentId = parent.id;
    });

    function createDoc(name: string, type: 'doc' | 'stickies' = 'doc'): Promise<DrivePath> {
        return drivePost(aliceToken, aliceOwnerId, mountId, `folder/${parentId}/create/${type}`, { fileName: name });
    }

    async function shareWith(pathId: string, email: string, write = false): Promise<void> {
        await drivePut(aliceToken, aliceOwnerId, mountId, `path/${pathId}/acl`, {
            add: [{ id: email, read: true, write }],
        });
    }

    async function history(pathId: string): Promise<FileEvent[]> {
        return assertJson<FileEvent[]>(
            await authedRequest(aliceToken, `/drive/${aliceOwnerId}/${mountId}/path/${pathId}/history`),
        );
    }

    // The collab update handler records an edit without waiting for the write.
    function waitForEdited(pathId: string, count: number): Promise<FileEvent[]> {
        return eventually(async () => {
            const edited = (await history(pathId)).filter((e) => e.eventType === 'edited');
            return edited.length >= count ? edited : undefined;
        }, `${count} edited rows`);
    }

    function postClientEvent(token: string, pathId: string, body: Record<string, unknown>): Promise<Response> {
        return authedRequest(token, `/drive/${aliceOwnerId}/${mountId}/path/${pathId}/history`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    describe('collab edited attribution', () => {
        test('a WS-origin update records an edited event attributed to the connection user', async () => {
            const doc = await createDoc('EditAttrib');
            const home = await getHome(aliceOwnerId);
            const collab = await home.drive.getCollabDocument(mountId, doc.id);
            const aliceUser = present(await getUserById(ctx.alice.user.id), 'Alice');
            const conn = makeSpyConn();
            collab.subscribe(aliceUser, conn);

            const edit = new Y.Doc();
            edit.getMap('m').set('k', 'v');
            await collab.handleMessage(conn, syncUpdateMessage(edit), async () => true);

            const edited = await waitForEdited(doc.id, 1);
            expect(edited).toHaveLength(1);
            expect(edited[0].actor).toBe(testRef(ctx.alice.user.id));
        });

        test('edits from two users record two attributed rows', async () => {
            const doc = await createDoc('EditTwoUsers');
            const home = await getHome(aliceOwnerId);
            const collab = await home.drive.getCollabDocument(mountId, doc.id);
            const aliceUser = present(await getUserById(ctx.alice.user.id), 'Alice');
            const bobUser = present(await getUserById(ctx.bob.user.id), 'Bob');
            const connA = makeSpyConn();
            const connB = makeSpyConn();
            collab.subscribe(aliceUser, connA);
            collab.subscribe(bobUser, connB);

            const editA = new Y.Doc();
            editA.getMap('m').set('a', '1');
            await collab.handleMessage(connA, syncUpdateMessage(editA), async () => true);
            const editB = new Y.Doc();
            editB.getMap('m').set('b', '2');
            await collab.handleMessage(connB, syncUpdateMessage(editB), async () => true);

            const edited = await waitForEdited(doc.id, 2);
            expect(edited.map((e) => e.actor).sort()).toEqual(
                [testRef(ctx.alice.user.id), testRef(ctx.bob.user.id)].sort(),
            );
        });

        test('repeat edits from the same user within the throttle window record one row', async () => {
            const doc = await createDoc('EditThrottle');
            const home = await getHome(aliceOwnerId);
            const collab = await home.drive.getCollabDocument(mountId, doc.id);
            const aliceUser = present(await getUserById(ctx.alice.user.id), 'Alice');
            const conn = makeSpyConn();
            collab.subscribe(aliceUser, conn);
            const record = spyOn(home.drive, 'recordFileEvent');

            try {
                const first = new Y.Doc();
                first.getMap('m').set('k1', 'v1');
                await collab.handleMessage(conn, syncUpdateMessage(first), async () => true);
                const second = new Y.Doc();
                second.getMap('m').set('k2', 'v2');
                await collab.handleMessage(conn, syncUpdateMessage(second), async () => true);
                // An update asks for its write before handleMessage resolves, so the calls are all there is.
                expect(record.mock.calls.map((call) => call[3])).toEqual([{ eventType: 'edited' }]);
            } finally {
                record.mockRestore();
            }
            expect(await waitForEdited(doc.id, 1)).toHaveLength(1);
        });

        test('server-origin updates do not record edited events', async () => {
            const doc = await createDoc('EditServerOrigin');
            const home = await getHome(aliceOwnerId);
            const collab = await home.drive.getCollabDocument(mountId, doc.id);
            collab.subscribe(present(await getUserById(ctx.alice.user.id), 'Alice'), makeSpyConn());
            const connB = makeSpyConn();
            collab.subscribe(present(await getUserById(ctx.bob.user.id), 'Bob'), connB);

            collab.doc.transact(() => {
                collab.doc.getMap('m').set('k', 'v');
            });
            // Bob's edit records its row the same way, after any row the server's update asked for.
            const edit = new Y.Doc();
            edit.getMap('m').set('b', '1');
            await collab.handleMessage(connB, syncUpdateMessage(edit), async () => true);

            const edited = await waitForEdited(doc.id, 1);
            expect(edited.map((e) => e.actor)).toEqual([testRef(ctx.bob.user.id)]);
        });
    });

    describe('client-posted history events', () => {
        const cardMoved = {
            eventType: 'card-moved',
            details: { card: 'Buy milk', toColumn: 'Done', cardId: 'card-1' },
        };

        test('a writer can post a card-moved event with details', async () => {
            const board = await createDoc('ClientBoard', 'stickies');
            const res = await postClientEvent(aliceToken, board.id, cardMoved);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ success: true });

            const moved = (await history(board.id)).filter((e) => e.eventType === 'card-moved');
            expect(moved.map((e) => [e.details, e.actor])).toEqual([[cardMoved.details, testRef(ctx.alice.user.id)]]);
        });

        test('a read-only collaborator cannot post client events', async () => {
            const board = await createDoc('ClientBoardRO', 'stickies');
            await shareWith(board.id, ctx.bob.user.email);
            const res = await postClientEvent(bobToken, board.id, cardMoved);
            expect(res.status).toBe(403);
            expect(await res.text()).toBe('No write permission');
            expect((await history(board.id)).filter((e) => e.eventType === 'card-moved')).toEqual([]);
        });

        test('server-only event types are rejected by the route schema', async () => {
            const board = await createDoc('ClientBoardServerOnly', 'stickies');
            const res = await postClientEvent(aliceToken, board.id, { eventType: 'created', details: {} });
            expect(res.status).toBe(422);
        });

        test('identical client events within the dedupe window record one row', async () => {
            const board = await createDoc('ClientBoardDedupe', 'stickies');
            await postClientEvent(aliceToken, board.id, cardMoved);
            await postClientEvent(aliceToken, board.id, cardMoved);
            const moved = (await history(board.id)).filter((e) => e.eventType === 'card-moved');
            expect(moved).toHaveLength(1);
        });

        test('a writer can post a card-added event with the card title', async () => {
            const board = await createDoc('ClientBoardAdd', 'stickies');
            const details = { card: 'Write tests', toColumn: 'Todo', cardId: 'card-2' };
            const res = await postClientEvent(aliceToken, board.id, { eventType: 'card-added', details });
            expect(res.status).toBe(200);
            const added = (await history(board.id)).find((e) => e.eventType === 'card-added');
            expect(added?.details).toEqual(details);
        });

        test('card-removed is accepted and recorded with the card title', async () => {
            const board = await createDoc('ClientVocab', 'stickies');
            const details = { card: 'Old card', cardId: 'card-3' };
            const res = await postClientEvent(aliceToken, board.id, { eventType: 'card-removed', details });
            expect(res.status).toBe(200);
            const recorded = await history(board.id);
            expect(recorded.find((e) => e.eventType === 'card-removed')?.details).toEqual(details);
        });

        test('details longer than an activity row shows are rejected by the route', async () => {
            const board = await createDoc('ClientBoardLong', 'stickies');
            const long = 'x'.repeat(CARD_TITLE_MAX_LENGTH + 1);
            for (const details of [
                { ...cardMoved.details, card: long },
                { ...cardMoved.details, toColumn: long },
                { ...cardMoved.details, cardId: long },
            ]) {
                const res = await postClientEvent(aliceToken, board.id, { eventType: 'card-moved', details });
                expect(res.status).toBe(422);
            }
            const fits = { ...cardMoved.details, card: 'x'.repeat(CARD_TITLE_MAX_LENGTH) };
            const res = await postClientEvent(aliceToken, board.id, { eventType: 'card-moved', details: fits });
            expect(res.status).toBe(200);
            expect((await history(board.id)).filter((e) => e.eventType === 'card-moved')).toHaveLength(1);
        });

        test('deferred semantic types (slide-reordered, sheet-rows-inserted) are rejected by the route', async () => {
            const board = await createDoc('ClientDeferred', 'stickies');
            for (const body of [
                { eventType: 'slide-reordered', details: { slideId: 's1', newIndex: 2 } },
                { eventType: 'sheet-rows-inserted', details: { count: 3 } },
            ]) {
                const res = await postClientEvent(aliceToken, board.id, body);
                expect(res.status).toBe(422);
            }
        });

        // Per-card comment threads + attachment media are created inside the container;
        // they must never surface in its activity timeline (the leaking "created
        // comment-…" rows the design suppresses).
        test('entities created inside an eigendoc container stay out of the timeline', async () => {
            const board = await createDoc('SuppressBoard', 'stickies');
            const children = await driveGet<DrivePath[]>(aliceToken, aliceOwnerId, mountId, `folder/${board.id}`);
            const chatFolder = findOrFail(children, (c) => c.name === 'chat');
            const thread = await drivePost(aliceToken, aliceOwnerId, mountId, `folder/${chatFolder.id}/create/chat`, {
                fileName: 'comment-internal',
            });
            expect([thread.name, thread.parentId]).toEqual(['comment-internal.eigenchat', chatFolder.id]);
            const evts = await history(board.id);
            expect(evts.some((e) => e.pathName === 'comment-internal')).toBe(false);
        });

        test('entities inside a standalone chat container are also suppressed', async () => {
            const chat = await drivePost(aliceToken, aliceOwnerId, mountId, `folder/${parentId}/create/chat`, {
                fileName: 'TeamChat',
            });
            const children = await driveGet<DrivePath[]>(aliceToken, aliceOwnerId, mountId, `folder/${chat.id}`);
            const media = findOrFail(children, (c) => c.name === 'media');
            const file = new File(['x'], 'attachment.txt', { type: 'text/plain' });
            const attachment = await driveUpload<DrivePath>(aliceToken, aliceOwnerId, mountId, media.id, file);
            expect(attachment.parentId).toBe(media.id);
            const evts = await history(chat.id);
            expect(evts.some((e) => e.pathName === 'attachment.txt')).toBe(false);
        });
    });

    describe('commented events', () => {
        async function createCommentChat(docId: string, name: string): Promise<DrivePath> {
            const children = await driveGet<DrivePath[]>(aliceToken, aliceOwnerId, mountId, `folder/${docId}`);
            const chatFolder = findOrFail(children, (c) => c.name === 'chat');
            return drivePost(aliceToken, aliceOwnerId, mountId, `folder/${chatFolder.id}/create/chat`, {
                fileName: name,
            });
        }

        test('a comment records a commented row on the container and notifies watchers once', async () => {
            const doc = await createDoc('CommentWatch');
            await shareWith(doc.id, ctx.bob.user.email);
            await authedRequest(bobToken, `/drive/${aliceOwnerId}/${mountId}/path/${doc.id}/watch`, {
                method: 'POST',
            });
            const chat = await createCommentChat(doc.id, 'c1');

            await chatPost(aliceToken, aliceOwnerId, mountId, `${chat.id}/messages`, { content: 'first comment' });

            const commented = (await history(doc.id)).filter((e) => e.eventType === 'commented');
            expect(commented).toHaveLength(1);
            expect(commented[0].pathId).toBe(doc.id);
            // toMatchObject, not toEqual: chat.ts additively records `chatName` in commented
            // details (its deep-link field) — assert the preview here, leave chatName to chat's tests.
            expect(commented[0].details).toMatchObject({ preview: 'first comment' });
            expect(commented[0].actor).toBe(testRef(ctx.alice.user.id));

            // bob (watcher, never commented) gets exactly ONE file-event row, no comment-reply
            const notifications = await notificationsWhen(
                ctx.bob.user.id,
                (rows) => rows.some((n) => n.tag === fileEventTag(aliceOwnerId, mountId, doc.id)),
                'the comment file-event',
            );
            const fileEvents = notifications.filter((n) => n.tag === fileEventTag(aliceOwnerId, mountId, doc.id));
            expect(fileEvents).toHaveLength(1);
            expect(fileEvents[0].title).toBe('Alice Test commented on "CommentWatch"');
            expect(fileEvents[0].body).toBe('“first comment”');
            expect(notifications.some((n) => n.type === 'comment-reply' && (n.tag ?? '').includes(doc.id))).toBe(false);
        });

        test('mentioned watchers get the mention notification, not the file-event', async () => {
            const doc = await createDoc('CommentMention');
            await shareWith(doc.id, ctx.charlie.user.email);
            await authedRequest(
                ctx.charlie.user.sessionToken,
                `/drive/${aliceOwnerId}/${mountId}/path/${doc.id}/watch`,
                { method: 'POST' },
            );
            const chat = await createCommentChat(doc.id, 'c2');

            await chatPost(aliceToken, aliceOwnerId, mountId, `${chat.id}/messages`, {
                content: `hey <@${ctx.charlie.user.id}>`,
            });

            const notifications = await notificationsWhen(
                ctx.charlie.user.id,
                (rows) => rows.some((n) => n.type === 'mention-comment' && (n.tag ?? '').includes(doc.id)),
                'the comment mention',
            );
            expect(notifications.some((n) => n.type === 'mention-comment' && (n.tag ?? '').includes(doc.id))).toBe(
                true,
            );
            expect(notifications.some((n) => n.tag === fileEventTag(aliceOwnerId, mountId, doc.id))).toBe(false);
        });

        test('whispers never record commented rows', async () => {
            const doc = await createDoc('CommentWhisper');
            await shareWith(doc.id, ctx.bob.user.email);
            const chat = await createCommentChat(doc.id, 'c3');

            await chatPost(aliceToken, aliceOwnerId, mountId, `${chat.id}/messages`, {
                content: 'psst, secret',
                type: 'whisper',
                whisperTo: ctx.bob.user.id,
            });

            const commented = (await history(doc.id)).filter((e) => e.eventType === 'commented');
            expect(commented).toHaveLength(0);
        });
    });
});
