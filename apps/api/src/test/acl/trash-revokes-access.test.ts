import { beforeAll, describe, expect, test } from 'bun:test';
import { teamOwnerId } from '@workspace/lib/types';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getPublicConfig } from '../../lib/config/server-config';
import type { TestContext } from '../setup';
import {
    addMember,
    addTeamMount,
    authedRequest,
    bulkFailures,
    createTeam,
    driveGet,
    driveGetPermission,
    drivePost,
    drivePut,
    driveRestore,
    driveTrash,
    firstMountId,
    getTestContext,
} from '../setup';

const MOUNT = 'default';

// Trash takes access away from everyone but the owner, and restore gives it back unchanged.
describe('Trash revokes access', () => {
    let ctx: TestContext;
    let rootId: string;

    function bob(path: string, init?: RequestInit): Promise<Response> {
        return authedRequest(ctx.bob.user.sessionToken, `/drive/${ctx.alice.user.id}/${MOUNT}/${path}`, init);
    }

    function reshare(pathId: string): Promise<Response> {
        return bob(`path/${pathId}/acl`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ add: [{ id: ctx.charlie.user.email, read: true, write: false }] }),
        });
    }

    // What Bob gets for each way in, as status and body, so a trashed item can be compared with one he
    // was never given.
    async function answers(pathId: string): Promise<string[]> {
        const responses = [
            await bob(`path/${pathId}`),
            await bob(`path/${pathId}/effective-members`),
            await bob(`path/${pathId}/permissions`),
            await reshare(pathId),
            await bob(`file/${pathId}/versions/save`, { method: 'POST' }),
        ];
        return Promise.all(responses.map(async (res) => `${res.status} ${await res.text()}`));
    }

    async function trash(pathId: string): Promise<void> {
        const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, [pathId]);
        expect(res.status).toBe(200);
    }

    async function restore(pathId: string): Promise<void> {
        await driveRestore(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, [pathId]);
    }

    function newDoc(parentId: string, name: string): Promise<DrivePath> {
        return drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${parentId}/create/doc`,
            {
                fileName: `${name}-${crypto.randomUUID()}`,
            },
        );
    }

    function setAcl(pathId: string, body: Record<string, unknown>): Promise<unknown> {
        return drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, `path/${pathId}/acl`, body);
    }

    function shareWithBob(pathId: string): Promise<unknown> {
        return setAcl(pathId, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
    }

    // A doc shared with Bob as an editor, in the trash.
    async function trashedDoc(): Promise<DrivePath> {
        const doc = await newDoc(rootId, 'trash-revokes');
        await shareWithBob(doc.id);
        await trash(doc.id);
        return doc;
    }

    // A folder shared with Bob as an editor, with a doc inside it, the folder in the trash.
    async function trashedFolder(): Promise<{ folder: DrivePath; inner: DrivePath }> {
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${rootId}`,
            {
                folderName: `trash-revokes-${crypto.randomUUID()}`,
            },
        );
        await shareWithBob(folder.id);
        const inner = await newDoc(folder.id, 'inner');
        await trash(folder.id);
        return { folder, inner };
    }

    // Bob's answers for a doc nobody shared, with its id swapped for the one under test.
    async function neverGiven(pathId: string): Promise<string[]> {
        const unshared = await newDoc(rootId, 'unshared');
        return (await answers(unshared.id)).map((answer) => answer.replace(unshared.id, pathId));
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, 'root')).id;
    });

    test('a sharee gets for a trashed doc what he gets for a doc he was never given', async () => {
        const doc = await trashedDoc();
        expect(await answers(doc.id)).toEqual(await neverGiven(doc.id));
    });

    test('a sharee gets the same for a doc inside a trashed folder', async () => {
        const { folder, inner } = await trashedFolder();
        expect(await answers(inner.id)).toEqual(await neverGiven(inner.id));
        expect((await bob(`folder/${folder.id}`)).status).toBe(403);
    });

    test('a stranger gets for a trashed public-read doc what he gets for a doc he was never given', async () => {
        const publicDoc = await newDoc(rootId, 'public');
        await setAcl(publicDoc.id, { visibility: 'public-read' });
        await trash(publicDoc.id);
        expect(await answers(publicDoc.id)).toEqual(await neverGiven(publicDoc.id));
    });

    test('the re-share was refused, so the ACL is unchanged', async () => {
        const doc = await trashedDoc();
        expect((await reshare(doc.id)).status).toBe(403);
        const after = await driveGet<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `path/${doc.id}`,
        );
        expect<string[] | undefined>(after.acl?.map((entry) => entry.id)).toEqual([ctx.bob.user.id]);
    });

    test('the owner can not share a trashed doc either', async () => {
        const doc = await trashedDoc();
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${MOUNT}/path/${doc.id}/acl`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ add: [{ id: ctx.charlie.user.email, read: true, write: false }] }),
            },
        );
        expect(res.status).toBe(404);
    });

    test('a sharee can not leave a trashed doc, and gets the 403 of a doc he was never given', async () => {
        const doc = await trashedDoc();
        const res = await driveTrash(ctx.bob.user.sessionToken, ctx.alice.user.id, MOUNT, [doc.id]);
        expect(await bulkFailures(res)).toEqual(['No write permission']);
    });

    test('the owner still reads them', async () => {
        const { inner } = await trashedFolder();
        const token = ctx.alice.user.sessionToken;
        const permissions = await driveGetPermission(token, ctx.alice.user.id, MOUNT, inner.id);
        expect(permissions).toEqual({ canRead: true, canWrite: true });
    });

    test('after a restore the sharee reads them again', async () => {
        const doc = await trashedDoc();
        const { folder, inner } = await trashedFolder();
        await restore(doc.id);
        await restore(folder.id);
        expect((await bob(`path/${doc.id}`)).status).toBe(200);
        expect((await bob(`path/${inner.id}`)).status).toBe(200);
        const permissions = await driveGetPermission(ctx.bob.user.sessionToken, ctx.alice.user.id, MOUNT, doc.id);
        expect(permissions).toEqual({ canRead: true, canWrite: true });
    });
});

// A team's drive belongs to its members, so trash does not take it from them.
describe('Trash keeps a team drive readable for its members', () => {
    test('a team member reads a trashed item, a stranger does not', async () => {
        const ctx = await getTestContext();
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Trash Team ${crypto.randomUUID()}`);
        const owner = teamOwnerId(teamId);
        await addMember(ctx, teamId, ctx.alice.user.id);
        await addMember(ctx, teamId, ctx.charlie.user.id);
        await addTeamMount(ctx, teamId, 'Trash Team Drive');
        const token = ctx.charlie.user.sessionToken;
        const mountId = await firstMountId(token, owner);
        const rootId = (await driveGet<DrivePath>(token, owner, mountId, 'root')).id;
        const item = await drivePost<DrivePath>(token, owner, mountId, `folder/${rootId}/create/doc`, {
            fileName: `team-trash-${crypto.randomUUID()}`,
        });

        const del = await driveTrash(token, owner, mountId, [item.id]);
        expect(del.status).toBe(200);

        const member = await authedRequest(token, `/drive/${owner}/${mountId}/path/${item.id}`);
        expect(member.status).toBe(200);
        const permissions = await driveGetPermission(token, owner, mountId, item.id);
        expect(permissions).toEqual({ canRead: true, canWrite: true });
        const stranger = await authedRequest(ctx.bob.user.sessionToken, `/drive/${owner}/${mountId}/path/${item.id}`);
        expect(stranger.status).toBe(403);
    });
});
