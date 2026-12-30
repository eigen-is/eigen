import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { testRef } from '@workspace/lib/test/reference';
import type { DrivePath } from '@workspace/lib/types/drive';
import type {
    DriveACLDelta,
    DriveAccessCheckResult,
    DriveVisibility,
    EffectiveMember,
} from '@workspace/lib/types/drive-access';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { createGuestUser } from '../../lib/auth/guest-auth';
import { getPublicConfig, updateServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { addRegistryEntry } from '../../lib/share/registry';
import type { TestContext } from '../setup';
import {
    addMember,
    assertJson,
    authedRequest,
    createTeam,
    createTestUser,
    driveGet,
    driveGetList,
    drivePost,
    drivePut,
    driveTrash,
    getTestContext,
} from '../setup';
import { findOrFail } from '../wait-test-helpers';

const MOUNT = 'default';
const END = new Date('2099-01-21T00:00:00Z');

async function accessCheck(token: string, ownerId: string, pathId: string, emails: string[]): Promise<Response> {
    return authedRequest(token, `/drive/${ownerId}/${MOUNT}/path/${pathId}/access-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails }),
    });
}

describe('Drive access check', () => {
    let ctx: TestContext;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        aliceRootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, 'root')).id;
    });

    async function createFolder(name: string, parentId = aliceRootId): Promise<string> {
        const folder = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            MOUNT,
            `folder/${parentId}`,
            { folderName: `${name}-${crypto.randomUUID()}` },
        );
        return folder.id;
    }

    async function setAcl(pathId: string, body: DriveACLDelta): Promise<void> {
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, `path/${pathId}/acl`, body);
    }

    // 1. ACL read flags: read:true grants, read:false (write:true) does not.
    describe('ACL read flags', () => {
        const reader = 'ac-reader@other.example';
        const writerNoRead = 'ac-writer-noread@other.example';
        let folderId: string;

        beforeAll(async () => {
            folderId = await createFolder('acl-flags');
            await setAcl(folderId, {
                add: [
                    { id: reader, read: true, write: false },
                    { id: writerNoRead, read: false, write: true },
                ],
            });
        });

        test('read:true → hasReadAccess, read:false/write:true → no read access', async () => {
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [reader, writerNoRead]),
            );
            expect(body.recipients.find((r) => r.email === reader)?.hasReadAccess).toBe(true);
            expect(body.recipients.find((r) => r.email === writerNoRead)?.hasReadAccess).toBe(false);
        });
    });

    // A trashed path is its owner's alone, so the owner's sharing dialog counts nobody else as having
    // access, whatever its ACL and visibility say for the restore.
    describe('a path in the trash', () => {
        const reader = 'ac-trashed-reader@other.example';

        test('counts no sharee and no public link as access, and may not be shared', async () => {
            const parentId = await createFolder('trashed-parent');
            await setAcl(parentId, { add: [{ id: reader, read: true, write: false }], visibility: 'public-read' });
            const childId = await createFolder('trashed-child', parentId);
            const res = await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, [parentId]);
            expect(res.status).toBe(200);

            for (const pathId of [parentId, childId]) {
                const body = await assertJson<DriveAccessCheckResult>(
                    await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, pathId, [reader]),
                );
                expect(body.recipients.find((r) => r.email === reader)?.hasReadAccess).toBe(false);
                expect(body.canShare).toBe(false);
                const members = await assertJson<EffectiveMember[]>(
                    await authedRequest(
                        ctx.alice.user.sessionToken,
                        `/drive/${ctx.alice.user.id}/${MOUNT}/path/${pathId}/effective-members`,
                    ),
                );
                expect(members.map((m) => m.ref)).toEqual([testRef(ctx.alice.user.id)]);
            }
        });
    });

    describe('a part of a document', () => {
        test('may not be shared, not even by the owner, while its document may', async () => {
            const token = ctx.alice.user.sessionToken;
            const doc = await drivePost(token, ctx.alice.user.id, MOUNT, `folder/${aliceRootId}/create/doc`, {
                fileName: `ac-part-${crypto.randomUUID()}`,
            });
            const parts = await driveGetList(token, ctx.alice.user.id, MOUNT, `folder/${doc.id}`);
            const dataDb = findOrFail(parts, (part) => part.name === 'data.db');
            const canShare = async (pathId: string) =>
                (
                    await assertJson<DriveAccessCheckResult>(
                        await accessCheck(token, ctx.alice.user.id, pathId, [ctx.bob.user.email]),
                    )
                ).canShare;
            expect(await canShare(doc.id)).toBe(true);
            expect(await canShare(dataDb.id)).toBe(false);
        });
    });

    // 2. Public visibility: an ancestor or the path itself being public grants read; private denies.
    describe('public visibility', () => {
        const outsider = 'ac-visibility-outsider@other.example';

        test('public-read on an ancestor grants child access', async () => {
            const parentId = await createFolder('public-parent');
            await setAcl(parentId, { visibility: 'public-read' });
            const childId = await createFolder('private-child', parentId);
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, childId, [outsider]),
            );
            expect(body.recipients.find((r) => r.email === outsider)?.hasReadAccess).toBe(true);
        });

        test('public-read on the path itself grants access', async () => {
            const folderId = await createFolder('public-self');
            await setAcl(folderId, { visibility: 'public-read' });
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [outsider]),
            );
            expect(body.recipients.find((r) => r.email === outsider)?.hasReadAccess).toBe(true);
        });

        test('an own-domain address nobody holds reads a document by its public link, not by a signed-in link', async () => {
            const nobody = `ac-nobody-${crypto.randomUUID()}@test.eigen.is`;
            const checkDoc = async (
                visibility: DriveVisibility,
                visibilityExpiresAt?: Date,
                parentId = aliceRootId,
            ): Promise<DriveAccessCheckResult['recipients']> => {
                const doc = await drivePost<DrivePath>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    MOUNT,
                    `folder/${parentId}/create/doc`,
                    { fileName: `link-doc-${crypto.randomUUID()}` },
                );
                await setAcl(doc.id, { visibility, visibilityExpiresAt });
                const res = await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, doc.id, [nobody]);
                return (await assertJson<DriveAccessCheckResult>(res)).recipients;
            };
            expect(await checkDoc('link')).toEqual([
                { email: nobody, ref: null, hasReadAccess: true, needsGuestAdmission: false },
            ]);
            expect((await checkDoc('public-read'))[0]?.hasReadAccess).toBe(false);
            // A link with an end date closes on it, so a mail send doesn't count on it.
            expect((await checkDoc('link', END))[0]?.hasReadAccess).toBe(false);
            const datedFolderId = await createFolder('dated-link');
            await setAcl(datedFolderId, { visibility: 'link', visibilityExpiresAt: END });
            expect((await checkDoc('link', undefined, datedFolderId))[0]?.hasReadAccess).toBe(true);
            expect((await checkDoc('private', undefined, datedFolderId))[0]?.hasReadAccess).toBe(false);
        });

        test('a public-read with an end date does not count for a member, so a send grants an entry', async () => {
            const folderId = await createFolder('dated-public');
            await setAcl(folderId, { visibility: 'public-read', visibilityExpiresAt: END });
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [ctx.bob.user.email]),
            );
            expect(body.recipients.map((r) => r.hasReadAccess)).toEqual([false]);
        });

        test('fully private denies read', async () => {
            const folderId = await createFolder('fully-private');
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [outsider]),
            );
            expect(body.recipients.find((r) => r.email === outsider)?.hasReadAccess).toBe(false);
        });
    });

    // 3. needsGuestAdmission = !user && !openSignup && no registry entry.
    describe('needsGuestAdmission matrix', () => {
        let folderId: string;

        beforeAll(async () => {
            folderId = await createFolder('guest-admission');
        });

        afterAll(async () => {
            await updateServerSettings({ guests: { openSignup: true } });
        });

        test('unknown email × openSignup true → false', async () => {
            await updateServerSettings({ guests: { openSignup: true } });
            const email = `ac-unknown-${crypto.randomUUID()}@example.com`;
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [email]),
            );
            expect(body.recipients.find((r) => r.email === email)?.needsGuestAdmission).toBe(false);
        });

        test('unknown email × openSignup false → true', async () => {
            await updateServerSettings({ guests: { openSignup: false } });
            const email = `ac-unknown-${crypto.randomUUID()}@example.com`;
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [email]),
            );
            expect(body.recipients.find((r) => r.email === email)?.needsGuestAdmission).toBe(true);
        });

        test('unknown email with a registry entry × closed → false', async () => {
            await updateServerSettings({ guests: { openSignup: false } });
            const email = `ac-registered-${crypto.randomUUID()}@example.com`;
            await addRegistryEntry(ctx.alice.user.id, testRef(email));
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [email]),
            );
            expect(body.recipients.find((r) => r.email === email)?.needsGuestAdmission).toBe(false);
        });

        test('registered guest × closed → false', async () => {
            await updateServerSettings({ guests: { openSignup: false } });
            const email = `ac-guest-${crypto.randomUUID()}@example.com`;
            await createGuestUser(email);
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [email]),
            );
            expect(body.recipients.find((r) => r.email === email)?.needsGuestAdmission).toBe(false);
        });
    });

    // 4. The sender's own address is stripped from the recipient list.
    describe('sender exclusion', () => {
        test('the caller email never appears in recipients', async () => {
            const folderId = await createFolder('sender-exclusion');
            const other = 'ac-other@test.eigen.is';
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [
                    ctx.alice.user.email,
                    ctx.alice.user.email.toUpperCase(),
                    other,
                ]),
            );
            expect(body.recipients.some((r) => r.email === ctx.alice.user.email.toLowerCase())).toBe(false);
            expect(body.recipients.some((r) => r.email === other)).toBe(true);
        });

        test('the caller on an international domain is left out in every spelling', async () => {
            await updateServerConfig({ memberDomains: { 'xn--mnchen-3ya.de': true } });
            const zoe = await createTestUser('zoe@xn--mnchen-3ya.de', 'testpassword123', 'Zoe Huber');
            const root = await driveGet<DrivePath>(zoe.sessionToken, zoe.id, MOUNT, 'root');
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(zoe.sessionToken, zoe.id, root.id, [
                    'zoe@xn--mnchen-3ya.de',
                    'Zoe@münchen.de',
                    ctx.bob.user.email,
                ]),
            );
            expect(body.recipients.map((r) => r.email)).toEqual([ctx.bob.user.email]);
        });
    });

    // 5. SharedDrive gating: canShare mirrors updateACLDelta's write + sharing-restricted gate; strangers 403.
    describe('SharedDrive gating', () => {
        test('read-only bob → 200 canShare:false', async () => {
            const folderId = await createFolder('bob-readonly');
            await setAcl(folderId, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            const res = await accessCheck(ctx.bob.user.sessionToken, ctx.alice.user.id, folderId, [
                'probe@test.eigen.is',
            ]);
            const body = await assertJson<DriveAccessCheckResult>(res);
            expect(body.canShare).toBe(false);
        });

        test('write bob → 200 canShare:true', async () => {
            const folderId = await createFolder('bob-write');
            await setAcl(folderId, { add: [{ id: ctx.bob.user.email, read: true, write: true }] });
            const res = await accessCheck(ctx.bob.user.sessionToken, ctx.alice.user.id, folderId, [
                'probe@test.eigen.is',
            ]);
            const body = await assertJson<DriveAccessCheckResult>(res);
            expect(body.canShare).toBe(true);
        });

        test('charlie with no ACL → 403', async () => {
            const folderId = await createFolder('charlie-none');
            const res = await accessCheck(ctx.charlie.user.sessionToken, ctx.alice.user.id, folderId, [
                'probe@test.eigen.is',
            ]);
            expect(res.status).toBe(403);
        });

        test('sharingRestricted path with write bob → canShare:false', async () => {
            const folderId = await createFolder('bob-restricted');
            await setAcl(folderId, {
                add: [{ id: ctx.bob.user.email, read: true, write: true }],
                sharingRestricted: true,
            });
            const res = await accessCheck(ctx.bob.user.sessionToken, ctx.alice.user.id, folderId, [
                'probe@test.eigen.is',
            ]);
            const body = await assertJson<DriveAccessCheckResult>(res);
            expect(body.canShare).toBe(false);
        });
    });

    // 6. Team ACL entries expand to member emails, which then count as read access.
    describe('team-owned ACL expansion', () => {
        test('a member of an ACL-granted team has read access', async () => {
            const orgId = getPublicConfig().orgId;
            const teamId = await createTeam(ctx, orgId, 'Access Check Team');
            await addMember(ctx, teamId, ctx.bob.user.id);

            const folderId = await createFolder('team-shared');
            await setAcl(folderId, { add: [{ id: `team_${teamId}`, read: true, write: false }] });

            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [ctx.bob.user.email]),
            );
            expect(body.recipients.find((r) => r.email === ctx.bob.user.email.toLowerCase())?.hasReadAccess).toBe(true);
        });

        test("a team's address is the team, which reads once an entry names the team", async () => {
            const teamId = await createTeam(ctx, getPublicConfig().orgId, 'Access Check Address Team');
            const address = `ac-sales-${crypto.randomUUID()}@test.eigen.is`;
            getAuthDrizzleDb().insert(mailAddress).values({ address, teamId }).run();
            const folderId = await createFolder('team-address');
            const role = {
                email: 'postmaster@test.eigen.is',
                ref: null,
                hasReadAccess: false,
                needsGuestAdmission: false,
            };
            const check = async () =>
                assertJson<DriveAccessCheckResult>(
                    await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [address, role.email]),
                );

            const team = { email: address, ref: teamOwnerId(teamId), needsGuestAdmission: false };
            expect((await check()).recipients).toEqual([{ ...team, hasReadAccess: false }, role]);
            await setAcl(folderId, { add: [{ id: teamOwnerId(teamId), read: true, write: false }] });
            expect((await check()).recipients).toEqual([{ ...team, hasReadAccess: true }, role]);
        });
    });

    describe('the name', () => {
        test('is what the path is called now, also for a reader who may not share it', async () => {
            const folderId = await createFolder('before-rename');
            await setAcl(folderId, { add: [{ id: ctx.bob.user.email, read: true, write: false }] });
            const newName = `after-rename-${crypto.randomUUID()}`;
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, MOUNT, `path/${folderId}/rename`, {
                newName,
            });

            for (const { user } of [ctx.alice, ctx.bob]) {
                const res = await accessCheck(user.sessionToken, ctx.alice.user.id, folderId, ['probe@example.com']);
                expect((await assertJson<DriveAccessCheckResult>(res)).name).toBe(newName);
            }
        });

        test('is not told to someone who has no access', async () => {
            const folderId = await createFolder('secret-name');
            const res = await accessCheck(ctx.charlie.user.sessionToken, ctx.alice.user.id, folderId, []);
            expect(res.status).toBe(403);
            expect(await res.text()).not.toContain('secret-name');
        });
    });

    // 7. Missing path → 404; over the recipient cap → rejected before the handler.
    describe('bounds', () => {
        test('unknown pathId → 404', async () => {
            const res = await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, crypto.randomUUID(), [
                'probe@test.eigen.is',
            ]);
            expect(res.status).toBe(404);
        });

        test('over the recipient cap is rejected', async () => {
            const folderId = await createFolder('too-many');
            const emails = Array.from({ length: 101 }, (_, i) => `ac-many-${i}@example.com`);
            const res = await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, emails);
            // TypeBox maxItems violation → Elysia validation error (422 here, see integration.test.ts).
            expect(res.status).toBe(422);
        });
    });

    // 8. Addresses parseOwnerId can't turn into an ACL id (the dotless domains the send path accepts).
    describe('non-ACL-able addresses', () => {
        const dotless = 'ac-dotless@intranet';
        const normal = 'ac-dotless-normal@example.com';

        test('a dotless-domain address is skipped; a normal one alongside it still reports', async () => {
            const folderId = await createFolder('dotless');
            const body = await assertJson<DriveAccessCheckResult>(
                await accessCheck(ctx.alice.user.sessionToken, ctx.alice.user.id, folderId, [dotless, normal]),
            );
            expect(body.recipients.some((r) => r.email === dotless)).toBe(false);
            expect(body.recipients.some((r) => r.email === normal)).toBe(true);
        });
    });
});
