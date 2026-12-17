import { beforeAll, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Notification } from '@workspace/lib/types/notification';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    bulkFailures,
    driveGet,
    drivePost,
    drivePut,
    driveTrash,
    getTestContext,
} from '../setup';

const MOUNT = 'default';
const BOB_EMAIL = 'bob@test.eigen.is';

describe('Delete of a direct share leaves it', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // A fresh folder per test: Bob read-only + sharing restricted (the strictest share a recipient can be given),
    // Charlie write.
    async function sharedFolder(): Promise<string> {
        const rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, 'root')).id;
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${rootId}`,
            {
                folderName: `leave-share-${crypto.randomUUID()}`,
            },
        );
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, `path/${folder.id}/acl`, {
            add: [
                { id: BOB_EMAIL.toUpperCase(), read: true, write: false },
                { id: ctx.charlie.user.email, read: true, write: true },
            ],
            sharingRestricted: true,
        });
        return folder.id;
    }

    function del(token: string, folderId: string): Promise<Response> {
        return driveTrash(token, ctx.alice.user.id, MOUNT, [folderId]);
    }

    test('a write recipient deleting a direct share leaves it instead of trashing it', async () => {
        const folderId = await sharedFolder();
        await assertJson(await del(ctx.charlie.user.sessionToken, folderId));

        const folder = await driveGet<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `path/${folderId}`,
        );
        expect(folder.trashedAt).toBeNull();
        expect<string[] | undefined>(folder.acl?.map((entry) => entry.id)).toEqual([ctx.bob.user.id]);
    });

    test('a read-only recipient deleting a direct share leaves it without a notice, even when sharing is restricted', async () => {
        const folderId = await sharedFolder();
        await drainHomeDeliveries();
        await assertJson(await del(ctx.bob.user.sessionToken, folderId));
        await drainHomeDeliveries();

        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${MOUNT}/folder/${folderId}`,
        );
        expect(res.status).toBe(403);

        const shared = await assertJson<DrivePath[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.bob.user.id}/shared/with-me`),
        );
        expect(shared.some((item) => item.id === folderId)).toBe(false);

        const { name } = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, `path/${folderId}`);
        const bell = await assertJson<Notification[]>(
            await authedRequest(ctx.bob.user.sessionToken, `/notifications/${ctx.bob.user.id}?limit=100`),
        );
        const titles = bell.filter((notification) => notification.body === name).map((n) => n.title);
        expect(titles).toEqual([`${ctx.alice.user.name} shared a folder`]);
    });

    test("the owner's copy stays in place with an empty ACL", async () => {
        const folderId = await sharedFolder();
        await assertJson(await del(ctx.charlie.user.sessionToken, folderId));
        await assertJson(await del(ctx.bob.user.sessionToken, folderId));

        const folder = await driveGet<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `path/${folderId}`,
        );
        expect(folder.trashedAt).toBeNull();
        expect(folder.acl ?? []).toEqual([]);
    });

    test('deleting after leaving is refused, like any stranger', async () => {
        const folderId = await sharedFolder();
        await assertJson(await del(ctx.bob.user.sessionToken, folderId));

        expect(await bulkFailures(await del(ctx.bob.user.sessionToken, folderId))).toEqual(['No write permission']);
    });
});
