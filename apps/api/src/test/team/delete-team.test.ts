import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DrivePath } from '@workspace/lib/types/drive';
import { teamOwnerId } from '@workspace/lib/types/owner';
import { PRE_RESTORE_SUFFIX } from '@workspace/lib/validation';
import { eq } from 'drizzle-orm';
import { mailAddress } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { waitForHomeSlot } from '../../lib/backup/jobs';
import { getTeamHomePath } from '../../lib/config/paths';
import { getPublicConfig, getServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { evictHome, getTeamHome } from '../../lib/home/get-home';
import { getEigenDb } from '../../lib/share/db';
import { addRegistryEntry, getEntriesForTarget } from '../../lib/share/registry';
import { shareRegistry } from '../../lib/share/schema';
import { LocalStorage } from '../../lib/storage/local-storage';
import { getTeamExists } from '../../lib/team';
import { teardownTeamData } from '../../lib/team/delete-team';
import { addressOwner } from '../../lib/user/address-owner';
import { FakeS3Server } from '../fake-s3-server';
import { testRef } from '../reference-test-helpers';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import {
    addMember,
    assertJson,
    authedRequest,
    createTeam,
    driveUpload,
    eventually,
    getTestContext,
    openMountMetadata,
    TEST_DATA_DIR,
    TEST_PNG_BYTES,
} from '../setup';

describe('Delete team', () => {
    const backing = join(TEST_DATA_DIR, 'delete-team-s3-backing');
    let ctx: TestContext;
    let orgId: string;
    let fake: FakeS3Server;

    beforeAll(async () => {
        ctx = await getTestContext();
        orgId = getPublicConfig().orgId;
        const active = await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        expect(active.status).toBe(200);
        fake = new FakeS3Server(new LocalStorage(backing));
        await updateServerSettings({ defaults: { mount: { s3Config: await fake.start() } } });
    });

    afterAll(async () => {
        await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
        await fake.stop();
        rmSync(backing, { recursive: true, force: true });
    });

    function removeTeam(teamId: string): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, '/auth/organization/remove-team', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId, organizationId: orgId }),
        });
    }

    // A team with a local drive and a bucket drive, one photo on each; answers the bucket's object keys.
    async function teamWithFiles(name: string): Promise<{ teamId: string; keys: string[] }> {
        const teamId = await createTeam(ctx, orgId, `${name} ${crypto.randomUUID()}`);
        await addMember(ctx, teamId, ctx.alice.user.id);
        const ownerId = teamOwnerId(teamId);
        const home = await getTeamHome(ownerId);
        const local = await home.addMount({ name: 'Local', storageType: 'local' });
        const bucket = await home.addMount({ name: 'Bucket', storageType: 's3' });
        for (const mountId of [local.id, bucket.id]) {
            const root = await assertJson<DrivePath>(
                await authedRequest(ctx.alice.user.sessionToken, `/drive/${ownerId}/${mountId}/root`),
            );
            const file = new File([TEST_PNG_BYTES], 'photo.png', { type: 'image/png' });
            await driveUpload(ctx.alice.user.sessionToken, ownerId, mountId, root.id, file);
        }
        await evictHome(ownerId);
        const db = openMountMetadata(join(getTeamHomePath(teamId), 'mounts', bucket.id, 'metadata.db'));
        try {
            const keys = db
                .query<{ file: string }, []>("SELECT file FROM paths WHERE type = 'file'")
                .all()
                .map((row) => row.file);
            expect(keys).toHaveLength(1);
            for (const key of keys) expect(await fake.store.exists(key)).toBe(true);
            return { teamId, keys };
        } finally {
            db.close();
        }
    }

    test("deleting a team removes its folder, its safety copies, its bucket objects and its share rows, and leaves another team's", async () => {
        const doomed = await teamWithFiles('Doomed Team');
        const kept = await teamWithFiles('Kept Team');
        const teamDir = getTeamHomePath(doomed.teamId);
        const preRestore = `${teamDir}${PRE_RESTORE_SUFFIX}20200101-000000`;
        cpSync(teamDir, preRestore, { recursive: true });
        const ownerId = teamOwnerId(doomed.teamId);
        await addRegistryEntry(ownerId, testRef('someone@example.com'));
        await addRegistryEntry(ctx.alice.user.id, testRef(ownerId));

        const res = await removeTeam(doomed.teamId);
        expect(res.status).toBe(200);
        expect(await getTeamExists(doomed.teamId)).toBe(false);
        expect(existsSync(teamDir)).toBe(false);
        expect(existsSync(preRestore)).toBe(false);
        await eventually(
            async () => ((await fake.store.exists(doomed.keys[0])) ? undefined : true),
            'the bucket delete',
        );
        const eigenDb = await getEigenDb();
        expect(eigenDb.select().from(shareRegistry).where(eq(shareRegistry.fromUserId, ownerId)).all()).toHaveLength(0);
        expect(await getEntriesForTarget(ownerId)).toHaveLength(0);

        expect(existsSync(getTeamHomePath(kept.teamId))).toBe(true);
        expect(await fake.store.exists(kept.keys[0])).toBe(true);
        expect((await removeTeam(kept.teamId)).status).toBe(200);
    });

    test("the organization's default team can't be deleted: 403, and its files stay", async () => {
        const defaultTeamId = getServerConfig()?.defaultTeamId;
        if (!defaultTeamId) throw new Error('setup pins a default team');
        // A second team, so better-auth's own last-team guard (a 400) isn't what refuses.
        const sibling = await createTeam(ctx, orgId, `Sibling Team ${crypto.randomUUID()}`);
        const ownerId = teamOwnerId(defaultTeamId);
        const home = await getTeamHome(ownerId);
        const mount = await home.addMount({ name: 'Org Drive', storageType: 'local' });
        await evictHome(ownerId);
        const teamDir = getTeamHomePath(defaultTeamId);
        expect(existsSync(join(teamDir, 'mounts', mount.id))).toBe(true);

        const res = await removeTeam(defaultTeamId);
        expect(res.status).toBe(403);
        expect(await res.text()).toContain("The organization's default team can't be deleted");
        expect(await getTeamExists(defaultTeamId)).toBe(true);
        expect(existsSync(join(teamDir, 'mounts', mount.id))).toBe(true);
        expect((await removeTeam(sibling)).status).toBe(200);
    });

    test("a deletion while the team's home slot is held answers 409 and keeps the team and its files", async () => {
        const { teamId, keys } = await teamWithFiles('Busy Team');
        const release = await waitForHomeSlot(teamOwnerId(teamId), 'restore');
        try {
            expect((await removeTeam(teamId)).status).toBe(409);
            expect(await getTeamExists(teamId)).toBe(true);
            expect(existsSync(getTeamHomePath(teamId))).toBe(true);
            expect(await fake.store.exists(keys[0])).toBe(true);
        } finally {
            release();
        }
        expect((await removeTeam(teamId)).status).toBe(200);
        expect(existsSync(getTeamHomePath(teamId))).toBe(false);
    });

    test('deleting a team frees its address, and a deletion its busy home refuses keeps it', async () => {
        const teamId = await createTeam(ctx, orgId, `Addressed Team ${crypto.randomUUID()}`);
        const kept = await createTeam(ctx, orgId, `Other Addressed Team ${crypto.randomUUID()}`);
        const address = `team-${crypto.randomUUID()}@test.eigen.is`;
        const other = `team-${crypto.randomUUID()}@test.eigen.is`;
        const db = getAuthDrizzleDb();
        db.insert(mailAddress)
            .values([
                { address, teamId },
                { address: other, teamId: kept },
            ])
            .run();
        const rowsOf = (id: string) => db.select().from(mailAddress).where(eq(mailAddress.teamId, id)).all();

        const release = await waitForHomeSlot(teamOwnerId(teamId), 'restore');
        try {
            expect((await removeTeam(teamId)).status).toBe(409);
            expect(rowsOf(teamId)).toHaveLength(1);
        } finally {
            release();
        }
        expect((await removeTeam(teamId)).status).toBe(200);
        expect(rowsOf(teamId)).toEqual([]);
        expect(rowsOf(kept)).toHaveLength(1);
        expect((await removeTeam(kept)).status).toBe(200);
    });

    test('deleting a team frees its aliases too', async () => {
        const teamId = await createTeam(ctx, orgId, `Team With Aliases ${crypto.randomUUID()}`);
        const extra = `press-${crypto.randomUUID()}@test.eigen.is`;
        getAuthDrizzleDb()
            .insert(mailAddress)
            .values([
                { address: `desk-${crypto.randomUUID()}@test.eigen.is`, teamId },
                { address: extra, teamId, alias: true },
            ])
            .run();
        expect((await addressOwner(extra)).kind).toBe('team');
        expect((await removeTeam(teamId)).status).toBe(200);
        expect(await addressOwner(extra)).toEqual({ kind: 'free' });
    });

    test("a member's request after the teardown but before better-auth deletes the row doesn't rebuild the folder", async () => {
        const { teamId } = await teamWithFiles('Reopened Team');
        const ownerId = teamOwnerId(teamId);
        // The hook's work without the row delete after it: the team row and alice's session still exist.
        await teardownTeamData(teamId);
        expect(await getTeamExists(teamId)).toBe(true);

        expect((await authedRequest(ctx.alice.user.sessionToken, `/drive/${ownerId}/mounts`)).status).toBe(404);
        expect((await rejectionOf(getTeamHome(ownerId))).message).toContain('Home is being deleted');
        expect(existsSync(getTeamHomePath(teamId))).toBe(false);
        expect((await removeTeam(teamId)).status).toBe(200);
    });
});
