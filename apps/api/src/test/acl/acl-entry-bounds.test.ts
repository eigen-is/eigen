import { beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { MAX_SEND_RECIPIENTS } from '@workspace/lib/constants/mail';
import type { DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { EMAIL_MAX_LENGTH } from '@workspace/lib/validation';
import { getPublicConfig } from '../../lib/config/server-config';
import { drainHomeDeliveries } from '../../lib/home/home-relay';
import { getEntriesForTarget } from '../../lib/share/registry';
import { mailing } from '../mail-test-helpers';
import type { TestContext } from '../setup';
import { authedRequest, createTeam, driveGet, drivePost, getTestContext } from '../setup';

const MOUNT = 'default';

const viewer = (id: string) => ({ id, read: true, write: false });
const withoutRights = (id: string) => ({ id, read: false, write: false });

// An ACL id is a member's id, an email or a team id. The chat invite route bounds the same field by EMAIL_MAX_LENGTH,
// and an unbounded one would flow into the share registry, notifications and invite mail as-is.
describe('ACL entry bounds', () => {
    let ctx: TestContext;
    let rootId: string;
    let folderId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, 'root')).id;
    });

    // Each test shares a folder of its own, so an entry one test stores is not in the next one's.
    beforeEach(async () => {
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${rootId}`,
            {
                folderName: `acl-bounds-${crypto.randomUUID()}`,
            },
        );
        folderId = folder.id;
    });

    async function putAcl(...add: { id: string; read: boolean; write: boolean }[]): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/${MOUNT}/path/${folderId}/acl`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ add }),
        });
    }

    async function storedAcl(): Promise<DrivePath['acl']> {
        const path = await driveGet<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `path/${folderId}`,
        );
        return path.acl;
    }

    test('an id over EMAIL_MAX_LENGTH is refused at the schema, nothing is stored', async () => {
        const res = await putAcl(viewer(`${'x'.repeat(EMAIL_MAX_LENGTH)}@example.com`));
        expect(res.status).toBe(422);
        expect(await storedAcl()).toBeNull();
    });

    // The access-check route caps its email list the same way: one share request reaches 100 people at most.
    test('more than MAX_SEND_RECIPIENTS entries are refused at the schema, nothing is stored', async () => {
        const ids = Array.from({ length: MAX_SEND_RECIPIENTS + 1 }, (_, i) => `acl-many-${i}@example.com`);
        const res = await putAcl(...ids.map(viewer));
        expect(res.status).toBe(422);
        expect(await storedAcl()).toBeNull();
    });

    test('an id at the limit is accepted', async () => {
        const domain = '@example.com';
        const id = `${'a'.repeat(EMAIL_MAX_LENGTH - domain.length)}${domain}`;
        const res = await putAcl(viewer(id));
        expect(res.status).toBe(200);
        expect<unknown>(await storedAcl()).toEqual([viewer(id)]);
    });

    test.each([
        ['a member', async () => ctx.bob.user.id],
        ['a team', async () => teamOwnerId(await createTeam(ctx, getPublicConfig().orgId, 'No rights'))],
        ['an outside address', async () => `no-rights-${crypto.randomUUID()}@example.com`],
    ])('an entry with neither read nor write is refused for %s, stores nothing and mails nobody', async (_, target) => {
        const id = await target();
        await mailing(async ({ sent }) => {
            const res = await putAcl(withoutRights(id));
            await drainHomeDeliveries();
            expect<unknown>({
                status: res.status,
                acl: await storedAcl(),
                registry: await getEntriesForTarget(id),
                mails: sent().length,
            }).toEqual({ status: 400, acl: null, registry: [], mails: 0 });
            expect(await res.text()).toBe('An added entry needs read or write');
        });
    });

    test('an entry with neither read nor write leaves the one stored for that person as it was', async () => {
        const bob = ctx.bob.user.id;
        expect((await putAcl(viewer(bob))).status).toBe(200);
        expect((await putAcl(withoutRights(bob))).status).toBe(400);
        expect<unknown>(await storedAcl()).toEqual([viewer(bob)]);
    });

    test('one entry with neither read nor write refuses the good one beside it too', async () => {
        const res = await putAcl(viewer(ctx.bob.user.id), withoutRights(ctx.charlie.user.id));
        expect(res.status).toBe(400);
        expect(await storedAcl()).toBeNull();
    });
});
