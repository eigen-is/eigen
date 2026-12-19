import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OrgMember } from '@workspace/lib/types/admin';
import type { DrivePath } from '@workspace/lib/types/drive';
import { FAILED_RESTORE_SUFFIX, PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { mailAddress, member, teamMember } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import * as jobs from '../../lib/backup/jobs';
import { collectHomeObjects, deleteBucketObjects } from '../../lib/backup/safety-copy';
import { getAvatarsDir } from '../../lib/config/paths';
import { getPublicConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { evictHome, getHome } from '../../lib/home/get-home';
import { LocalStorage } from '../../lib/storage/local-storage';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import { getMemberships, getOrgRole, getOwnerExists } from '../../lib/user/user';
import { FakeS3Server } from '../fake-s3-server';
import { statusOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    assertJson,
    authedRequest,
    createTeam,
    createTestUserOnStorage,
    driveUpload,
    freshUser,
    getTestContext,
    openMetadataFile,
    TEST_PNG_BYTES,
} from '../setup';
import { TEST_DATA_DIR } from '../test-env';
import { eventually, findOrFail } from '../wait-test-helpers';

// list-members answers a page of 100, and one sequential run of the suite holds more users than that.
const EVERY_MEMBER = 100_000;

describe('Delete user', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // A fresh user whose Home has data on disk.
    async function userWithHome(name: string): Promise<TestUser> {
        const user = await freshUser(name);
        expect((await authedRequest(user.sessionToken, `/home/${user.id}/size`)).status).toBe(200);
        return user;
    }

    function deleteAsAdmin(userId: string): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, `/settings/user/${userId}`, { method: 'DELETE' });
    }

    test('non-admin cannot delete a user', async () => {
        const target = await userWithHome('Delete Me');
        const res = await authedRequest(ctx.bob.user.sessionToken, `/settings/user/${target.id}`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(403);
        expect(await getOwnerExists(target.id)).toBe(true);
        expect(existsSync(join(TEST_DATA_DIR, 'home', target.id))).toBe(true);
    });

    test('admin cannot delete themselves', async () => {
        const res = await deleteAsAdmin(ctx.alice.user.id);
        expect(res.status).toBe(400);
        expect(await getOwnerExists(ctx.alice.user.id)).toBe(true);
    });

    test('admin cannot delete non-existent user', async () => {
        const res = await deleteAsAdmin('00000000000000000000000000000000');
        expect(res.status).toBe(404);
    });

    test('admin can fully delete a user', async () => {
        const target = await userWithHome('Delete Me');
        const homePath = join(TEST_DATA_DIR, 'home', target.id);
        expect(existsSync(homePath)).toBe(true);
        const avatarPath = join(getAvatarsDir(), `${target.id}.webp`);
        writeFileSync(avatarPath, TEST_PNG_BYTES);

        expect((await deleteAsAdmin(target.id)).status).toBe(200);

        expect(existsSync(homePath)).toBe(false);
        expect(existsSync(avatarPath)).toBe(false);

        // Deleted user can no longer authenticate
        const authRes = await authedRequest(target.sessionToken, `/home/${target.id}/size`);
        expect(authRes.status).toBe(401);
    });

    test("a deleted user no longer exists as an owner, and an address never does, even a living member's", async () => {
        const target = await userWithHome('Delete Me');
        expect((await deleteAsAdmin(target.id)).status).toBe(200);
        expect(await getOwnerExists(target.id)).toBe(false);
        expect(await getOwnerExists(ctx.alice.user.id)).toBe(true);
        expect(await getOwnerExists(ctx.alice.user.email)).toBe(false);
    });

    test('admin retains admin rights after deleting a user', async () => {
        const target = await userWithHome('Delete Me');
        expect((await deleteAsAdmin(target.id)).status).toBe(200);
        // Admin can still read settings (requireAdmin check)
        const settingsRes = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
        expect(settingsRes.status).toBe(200);
    });

    test('admin org membership is intact after deletion', async () => {
        const target = await userWithHome('Delete Me');
        expect((await deleteAsAdmin(target.id)).status).toBe(200);
        const role = await getOrgRole(ctx.alice.user.id);
        expect(role).toBe('owner');

        const memberships = await getMemberships(ctx.alice.user.id);
        expect(memberships.orgIds).toEqual([getPublicConfig().orgId]);
    });

    test('active organization survives user deletion', async () => {
        const orgId = getPublicConfig().orgId;
        const aliceHeaders = new Headers({ cookie: `better-auth.session_token=${ctx.alice.user.sessionToken}` });

        // Set active org on admin session (like the frontend does)
        const setActiveRes = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        expect(setActiveRes.status).toBe(200);

        // Verify it's set
        const sessionBefore = await auth.api.getSession({ headers: aliceHeaders });
        expect(sessionBefore?.session.activeOrganizationId).toBe(orgId);

        // Create and delete another user
        const target = await userWithHome('Delete Me 2');
        expect((await deleteAsAdmin(target.id)).status).toBe(200);

        // Check: does admin still have activeOrganizationId?
        const sessionAfter = await auth.api.getSession({ headers: aliceHeaders });
        expect(sessionAfter?.session.activeOrganizationId).toBe(orgId);

        // Check: can admin still list members?
        const listRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/auth/organization/list-members?organizationId=${orgId}&limit=${EVERY_MEMBER}`,
        );
        expect(listRes.status).toBe(200);
        const data = await assertJson<{ members: OrgMember[] }>(listRes);
        findOrFail(data.members, (m) => m.userId === ctx.alice.user.id);
    });

    test('other users retain their membership after deletion', async () => {
        const target = await userWithHome('Delete Me');
        expect((await deleteAsAdmin(target.id)).status).toBe(200);
        // Bob can still authenticate and access his own data
        const bobRes = await authedRequest(ctx.bob.user.sessionToken, `/home/${ctx.bob.user.id}/size`);
        expect(bobRes.status).toBe(200);

        const bobRole = await getOrgRole(ctx.bob.user.id);
        expect(bobRole).toBe('member');
    });

    test("a deletion while the user's home slot is held answers 409 and keeps the home and the sign-in", async () => {
        const user = await freshUser('Busy Home');
        const credentials = { email: user.email, password: 'testpassword123' };
        const userId = user.id;
        const token = user.sessionToken;
        await getHome(userId);
        await evictHome(userId);
        const homePath = join(TEST_DATA_DIR, 'home', userId);
        const preRestore = `${homePath}${PRE_RESTORE_SUFFIX}20200101-000000`;
        cpSync(homePath, preRestore, { recursive: true });

        const release = await jobs.waitForHomeSlot(userId, 'restore');
        try {
            const res = await deleteAsAdmin(userId);
            // better-auth drops sessions and the password before the user row, and nothing rolls them back.
            const expectStillSignedIn = async () => {
                expect((await authedRequest(token, `/home/${userId}/size`)).status).toBe(200);
                expect((await auth.api.signInEmail({ body: credentials })).user.id).toBe(userId);
            };
            expect(res.status).toBe(409);
            await expectStillSignedIn();
            expect(await statusOf(deleteUserCompletely(userId))).toBe(409);
            await expectStillSignedIn();
            expect(existsSync(homePath)).toBe(true);
            expect(existsSync(preRestore)).toBe(true);
        } finally {
            release();
        }

        const res = await deleteAsAdmin(userId);
        expect(res.status).toBe(200);
        expect(existsSync(homePath)).toBe(false);
        expect(existsSync(preRestore)).toBe(false);
    });

    test('a home slot taken after the pre-check still answers 409 from the delete hook, as a team delete does', async () => {
        const userId = (await freshUser('Late Slot')).id;
        await getHome(userId);
        await evictHome(userId);

        const release = await jobs.waitForHomeSlot(userId, 'restore');
        // The pre-check passes, as if a job took the slot right after it.
        const preCheck = spyOn(jobs, 'requireHomeSlotFree').mockImplementationOnce(() => {});
        try {
            const viaSettings = await deleteAsAdmin(userId);
            expect(viaSettings.status).toBe(409);
            expect(await viaSettings.text()).toBe('A restore of this home is running');
            expect(existsSync(join(TEST_DATA_DIR, 'home', userId))).toBe(true);
        } finally {
            preCheck.mockRestore();
            release();
        }
        await deleteUserCompletely(userId);
    });

    test('deleting same user again returns 404', async () => {
        const target = await userWithHome('Delete Me');
        expect((await deleteAsAdmin(target.id)).status).toBe(200);
        const res = await deleteAsAdmin(target.id);
        expect(res.status).toBe(404);
    });

    test('deleting a user removes the address rows that name them', async () => {
        const db = getAuthDrizzleDb();
        const userId = (await freshUser('Aliased')).id;
        db.insert(mailAddress)
            .values({ address: `alias-${crypto.randomUUID()}@test.eigen.is`, userId })
            .run();

        expect((await deleteAsAdmin(userId)).status).toBe(200);
        expect(db.select().from(mailAddress).where(eq(mailAddress.userId, userId)).all()).toEqual([]);
    });

    test('deleting a user removes org and team membership rows', async () => {
        const orgId = getPublicConfig().orgId;
        const db = getAuthDrizzleDb();

        const userId = (await freshUser('Member Rows')).id;
        const teamId = await createTeam(ctx, orgId, `Delete User Team ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, userId);

        // The user-create hook auto-added the user to the default org and its default team
        expect(db.select().from(member).where(eq(member.userId, userId)).all()).toHaveLength(1);
        expect(db.select().from(teamMember).where(eq(teamMember.userId, userId)).all()).toHaveLength(2);

        expect((await deleteAsAdmin(userId)).status).toBe(200);

        expect(db.select().from(member).where(eq(member.userId, userId)).all()).toHaveLength(0);
        expect(db.select().from(teamMember).where(eq(teamMember.userId, userId)).all()).toHaveLength(0);

        const listRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/auth/organization/list-members?organizationId=${orgId}&limit=${EVERY_MEMBER}`,
        );
        expect(listRes.status).toBe(200);
    });
});

describe("Delete user: the home's bucket objects", () => {
    const backing = join(TEST_DATA_DIR, 'delete-user-s3-backing');
    let ctx: TestContext;
    let fake: FakeS3Server;
    // Users the tests keep: a later whole-server backup would try their homes on a bucket that is gone.
    const kept: { user: TestUser; keys: string[] }[] = [];

    beforeAll(async () => {
        ctx = await getTestContext();
        fake = new FakeS3Server(new LocalStorage(backing));
        await updateServerSettings({ defaults: { mount: { s3Config: await fake.start() } } });
    });

    afterAll(async () => {
        for (const { user, keys } of kept) {
            await deleteUserCompletely(user.id);
            await deleted(keys);
        }
        await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
        await fake.stop();
        rmSync(backing, { recursive: true, force: true });
    });

    // The bucket deletes a user deletion runs in the background.
    async function deleted(keys: string[]): Promise<void> {
        await eventually(
            async () => {
                for (const key of keys) if (await fake.store.exists(key)) return undefined;
                return true;
            },
            `the bucket deletes of ${keys.join(', ')}`,
        );
    }

    function homeDirOf(userId: string): string {
        return join(TEST_DATA_DIR, 'home', userId);
    }

    function metadataPathOf(folder: string): string {
        return join(folder, 'mounts', 'default', 'metadata.db');
    }

    // A user whose default drive is the server's bucket: its settings.json carries no S3 config of its own.
    async function s3UserWithUploads(name: string, count = 1): Promise<{ user: TestUser; keys: string[] }> {
        const user = await createTestUserOnStorage('s3', name);
        const root = await assertJson<DrivePath>(
            await authedRequest(user.sessionToken, `/drive/${user.id}/default/root`),
        );
        for (let i = 0; i < count; i++) {
            const file = new File([TEST_PNG_BYTES], `photo-${i}.png`, { type: 'image/png' });
            await driveUpload(user.sessionToken, user.id, 'default', root.id, file);
        }
        await evictHome(user.id);
        const settings = JSON.parse(readFileSync(join(homeDirOf(user.id), 'settings.json'), 'utf8'));
        expect(settings.mounts.default.storageType).toBe('s3');
        expect(settings.mounts.default.s3Config).toBeUndefined();
        const keys = fileKeysOf(metadataPathOf(homeDirOf(user.id)));
        expect(keys).toHaveLength(count);
        for (const key of keys) expect(await fake.store.exists(key)).toBe(true);
        return { user, keys };
    }

    function fileKeysOf(metadataPath: string): string[] {
        const db = openMetadataFile(metadataPath);
        try {
            return db
                .query<{ file: string }, []>("SELECT file FROM paths WHERE type = 'file'")
                .all()
                .map((row) => row.file);
        } finally {
            db.close();
        }
    }

    // A copy of the folder `source` whose file rows all name `key`, an object only this copy points at.
    async function copyNaming(source: string, target: string, metadataPath: string, key: string): Promise<void> {
        cpSync(source, target, { recursive: true });
        const db = openMetadataFile(metadataPath);
        try {
            db.run("UPDATE paths SET file = ? WHERE type = 'file'", [key]);
        } finally {
            db.close();
        }
        await fake.store.write(key, TEST_PNG_BYTES);
    }

    test('deleting a user takes every object its s3 drives and safety copies name, and the copies', async () => {
        const { user: doomed, keys: doomedKeys } = await s3UserWithUploads('Doomed S3');
        const { user: keptUser, keys: keptKeys } = await s3UserWithUploads('Kept S3');
        kept.push({ user: keptUser, keys: keptKeys });
        const homeDir = homeDirOf(doomed.id);

        const preRestore = `${homeDir}${PRE_RESTORE_SUFFIX}20200101-000000`;
        const failedRestore = `${homeDir}${FAILED_RESTORE_SUFFIX}20200102-000000`;
        await copyNaming(homeDir, preRestore, metadataPathOf(preRestore), 'pre-restore-only.png');
        await copyNaming(homeDir, failedRestore, metadataPathOf(failedRestore), 'failed-restore-only.png');

        // A local-key drive's keys are files in its folder: an object of the same name in the bucket is not its.
        const settingsPath = join(homeDir, 'settings.json');
        const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
        settings.mounts.side = { storageType: 'local-key', enabled: true };
        writeFileSync(settingsPath, JSON.stringify(settings));
        const sideDir = join(homeDir, 'mounts', 'side');
        await copyNaming(
            join(homeDir, 'mounts', 'default'),
            sideDir,
            join(sideDir, 'metadata.db'),
            'local-key-only.png',
        );

        // Another home's safety copy, and an object nothing in this server names.
        const keptCopy = `${homeDirOf(keptUser.id)}${PRE_RESTORE_SUFFIX}20200101-000000`;
        await copyNaming(homeDirOf(keptUser.id), keptCopy, metadataPathOf(keptCopy), 'kept-copy-only.png');
        await fake.store.write('stranger.bin', TEST_PNG_BYTES);

        const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${doomed.id}`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(200);
        expect(existsSync(homeDir)).toBe(false);
        expect(existsSync(preRestore)).toBe(false);
        expect(existsSync(failedRestore)).toBe(false);
        await deleted([...doomedKeys, 'pre-restore-only.png', 'failed-restore-only.png']);

        for (const key of [...keptKeys, 'kept-copy-only.png', 'local-key-only.png', 'stranger.bin']) {
            expect(await fake.store.exists(key)).toBe(true);
        }
        expect(existsSync(keptCopy)).toBe(true);
        rmSync(keptCopy, { recursive: true, force: true });
    });

    test('a bucket that answers no delete costs one request per thousand keys, and every object counts as failed', async () => {
        const { user, keys } = await s3UserWithUploads('Dead Bucket S3', 30);
        fake.slowDowns.set(keys[0], 100);
        const requestsBefore = fake.batchDeletes.length;
        try {
            const { buckets } = collectHomeObjects(homeDirOf(user.id));
            expect(buckets.reduce((sum, bucket) => sum + bucket.keys.size, 0)).toBe(30);
            expect((await deleteBucketObjects(buckets)).sort()).toEqual([...keys].sort());
            const keysSent = keys.reduce((sum, key) => sum + (fake.deletes.get(key) ?? 0), 0);
            expect(keysSent).toBe(0);
            expect(fake.batchDeletes.length - requestsBefore).toBeLessThanOrEqual(3);
        } finally {
            fake.slowDowns.delete(keys[0]);
            kept.push({ user, keys });
        }
    });

    test('a bucket that refuses a delete does not keep the user, and the log names the key it left', async () => {
        const { user, keys } = await s3UserWithUploads('Refused S3', 2);
        const [refused, deletable] = keys;
        fake.faults.set(refused, 'deny');
        const warn = spyOn(console, 'warn');
        try {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${user.id}`, {
                method: 'DELETE',
            });
            expect(res.status).toBe(200);
            expect(existsSync(homeDirOf(user.id))).toBe(false);
            await deleted([deletable]);
            const { line } = await eventually(
                async () => failedObjectsLine(warn.mock.calls, user.id),
                'the failed-objects log',
            );
            expect(line).toContain(refused);
            expect(line).not.toContain(deletable);
            expect(await fake.store.exists(refused)).toBe(true);
            expect(await fake.store.exists(deletable)).toBe(false);
        } finally {
            warn.mockRestore();
            fake.faults.delete(refused);
        }
    });

    test('the log of a refusing bucket names the first 50 keys left and counts the rest', async () => {
        const { user, keys } = await s3UserWithUploads('Refused Many S3', 55);
        for (const key of keys) fake.faults.set(key, 'deny');
        const warn = spyOn(console, 'warn');
        try {
            const res = await authedRequest(ctx.alice.user.sessionToken, `/settings/user/${user.id}`, {
                method: 'DELETE',
            });
            expect(res.status).toBe(200);
            const { line } = await eventually(
                async () => failedObjectsLine(warn.mock.calls, user.id),
                'the failed-objects log',
            );
            expect(line).toContain('55 bucket objects');
            expect(keys.filter((key) => line.includes(key))).toHaveLength(50);
            expect(line).toContain('5 more');
        } finally {
            warn.mockRestore();
            for (const key of keys) fake.faults.delete(key);
        }
    });

    function failedObjectsLine(calls: unknown[][], userId: string): { line: string } | undefined {
        const line = calls
            .map((args) => String(args[0]))
            .find((message) => message.includes(`of ${userId} could not be deleted`));
        return line === undefined ? undefined : { line };
    }
});
