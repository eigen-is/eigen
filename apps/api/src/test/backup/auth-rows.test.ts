import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { BackupManifest } from '@workspace/lib/types/backup';
import { eq } from 'drizzle-orm';
import {
    account as accountScheme,
    apikey as apikeyScheme,
    formerMember as formerMemberScheme,
    mailAddress as mailAddressScheme,
    member as memberScheme,
    session as sessionScheme,
    twoFactor as twoFactorScheme,
    user as userScheme,
} from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { verifyProtocolAuth } from '../../lib/auth/protocol-auth';
import { packFolder } from '../../lib/backup/archive';
import { buildHomeFolderName, freeArtifactName, getBackupsDir } from '../../lib/backup/paths';
import { restoreHome } from '../../lib/backup/restore';
import { snapshotHome } from '../../lib/backup/snapshot-home';
import { getPublicConfig } from '../../lib/config/server-config';
import { getHome } from '../../lib/home/get-home';
import { getMemberships, getUserById } from '../../lib/user';
import { refusal, rejectionOf } from '../rejection-test-helpers';
import type { TestUser } from '../setup';
import {
    addMember,
    assertJson,
    authedRequest,
    createTeam,
    createTestUser,
    getTestContext,
    sendJson,
    signsIn,
} from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';
import { TEST_DATA_DIR } from '../test-env';
import { present } from '../wait-test-helpers';

const PASSWORD = 'testpassword123';
const PLANTED_ID = 'plantedattackerrowAAAAAAAAAAAAAA';
// Each run of the file signs up its own people, so a rerun in one process finds none of the last run's addresses.
const RUN = crypto.randomUUID().slice(0, 8);
const emailOf = (name: string) => `backup-authrows-${name}-${RUN}@test.eigen.is`;

// One artifact of the home as it stands, with `auth.json` doctored the way an uploaded archive can
// be. Its manifest entry is restated so the transport stage passes and the rows themselves are what
// the restore has to judge.
async function backupWithAuthRows(
    userId: string,
    at: Date,
    patch?: (rows: Record<string, Record<string, unknown>[]>, manifest: BackupManifest) => void,
): Promise<string> {
    const staging = mkdtempSync(join(TEST_DATA_DIR, 'auth-rows-'));
    const manifest: BackupManifest = await snapshotHome(await getHome(userId), staging);
    const folder = join(staging, buildHomeFolderName(userId));
    if (patch) {
        const authPath = join(folder, 'auth.json');
        const rows = JSON.parse(readFileSync(authPath, 'utf8'));
        patch(rows, manifest);
        writeFileSync(authPath, JSON.stringify(rows, null, 2));
        const entry = present(
            manifest.entries.find((candidate) => candidate.path === 'auth.json'),
            'auth.json in the manifest',
        );
        const hasher = new Bun.CryptoHasher('sha256');
        hasher.update(new Uint8Array(await Bun.file(authPath).arrayBuffer()));
        entry.bytes = Bun.file(authPath).size;
        entry.sha256 = hasher.digest('hex');
        writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
    }
    const name = freeArtifactName(userId, at);
    await packFolder(folder, join(getBackupsDir(), name));
    rmSync(staging, { recursive: true, force: true });
    return name;
}

describe('Backup restore of the identity an archive carries', () => {
    let admin: string;
    let owner: TestUser;
    let apiKeyId: string;
    let twoFactorId: string;
    let orgId: string;

    async function reactivate(userId: string): Promise<void> {
        const res = await sendJson(admin, 'PUT', `/settings/user/${userId}/active`, { active: true });
        expect(res.status).toBe(200);
    }

    // Restores the archive of a member who is deleted first, at a date the test names.
    async function deleteAndRestore(userId: string, artifact: string, restoredAt: Date): Promise<void> {
        expect((await authedRequest(admin, `/settings/user/${userId}`, { method: 'DELETE' })).status).toBe(200);
        setSystemTime(restoredAt);
        try {
            await restoreHome(artifact, userId, `auth-rows-deactivated-${crypto.randomUUID()}`);
        } finally {
            setSystemTime();
        }
        rmSync(join(getBackupsDir(), artifact), { force: true });
    }

    async function deleteOwner(): Promise<void> {
        const res = await authedRequest(admin, `/settings/user/${owner.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, owner.id)).all()).toEqual([]);
    }

    beforeAll(async () => {
        const ctx = await getTestContext();
        admin = ctx.alice.user.sessionToken;
        orgId = getPublicConfig().orgId;
        owner = await createTestUser(emailOf('owner'), PASSWORD, 'Backup Auth Rows');
        await authedRequest(owner.sessionToken, `/drive/${owner.id}/mounts`);
        apiKeyId = (
            await auth.api.createApiKey({
                body: { name: 'auth-rows-app-password' },
                headers: { cookie: `better-auth.session_token=${owner.sessionToken}` },
            })
        ).id;
        twoFactorId = `auth-rows-2fa-${crypto.randomUUID()}`;
        getAuthDrizzleDb()
            .insert(twoFactorScheme)
            .values({ id: twoFactorId, secret: 'seeded', backupCodes: 'seeded', userId: owner.id })
            .run();
    });

    test('a planted user, account and owner membership are dropped, the owner comes back', async () => {
        const artifact = await backupWithAuthRows(owner.id, new Date(), (rows) => {
            const [ownerRow] = rows['user'];
            // A user row of somebody else entirely, with an account to sign in with.
            rows['user'].push({ ...ownerRow, id: PLANTED_ID, email: 'planted@test.eigen.is' });
            rows['account'].push({ ...rows['account'][0], id: `${PLANTED_ID}-account`, userId: PLANTED_ID });
            // The escalation: the public org, role owner — what requireAdmin reads.
            rows['member'].push({
                id: `${PLANTED_ID}-member`,
                organizationId: orgId,
                userId: PLANTED_ID,
                role: 'owner',
                createdAt: new Date().toISOString(),
            });
            // And the same for the archive's own user, from both directions.
            ownerRow['role'] = 'admin';
            ownerRow['emailVerified'] = true;
            rows['account'].push({
                ...rows['account'][0],
                id: `${owner.id}-sso`,
                providerId: 'acme',
                accountId: 'sub-1',
            });
            for (const row of rows['member']) if (row['userId'] === owner.id) row['role'] = 'owner';
        });

        await deleteOwner();
        await restoreHome(artifact, owner.id, `auth-rows-planted-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });

        const db = getAuthDrizzleDb();
        expect(db.select().from(userScheme).where(eq(userScheme.id, PLANTED_ID)).all()).toEqual([]);
        expect(db.select().from(memberScheme).where(eq(memberScheme.userId, PLANTED_ID)).all()).toEqual([]);

        // The owner is back, as a plain member of this server's own organization.
        const restored = db.select().from(userScheme).where(eq(userScheme.id, owner.id)).all();
        expect(restored.length).toBe(1);
        expect(restored[0].role).toBe('user');
        expect(restored[0].emailVerified).toBe(false);
        const logins = db.select().from(accountScheme).where(eq(accountScheme.userId, owner.id)).all();
        expect(logins.map((login) => login.providerId)).toEqual(['credential']);
        const memberships = db.select().from(memberScheme).where(eq(memberScheme.userId, owner.id)).all();
        expect(memberships.length).toBe(1);
        expect(memberships[0].organizationId).toBe(orgId);
        expect(memberships[0].role).toBe('member');
    });

    test('the owner is no longer a former member once restored', async () => {
        const formerRows = () =>
            getAuthDrizzleDb().select().from(formerMemberScheme).where(eq(formerMemberScheme.id, owner.id)).all();
        expect(formerRows()).toEqual([]);
        const artifact = await backupWithAuthRows(owner.id, new Date());
        await deleteOwner();
        expect(formerRows().length).toBe(1);
        await restoreHome(artifact, owner.id, `auth-rows-former-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });
        expect(formerRows()).toEqual([]);
    });

    test('the owner keeps their sign-in, app password and second factor once reactivated', async () => {
        await reactivate(owner.id);
        const db = getAuthDrizzleDb();
        expect(db.select().from(apikeyScheme).where(eq(apikeyScheme.id, apiKeyId)).all().length).toBe(1);
        expect(db.select().from(twoFactorScheme).where(eq(twoFactorScheme.id, twoFactorId)).all().length).toBe(1);

        const signIn = await auth.api.signInEmail({
            returnHeaders: true,
            body: { email: owner.email, password: PASSWORD },
        });
        expect(signIn.headers.get('set-cookie')).toContain('better-auth.session_token=');
    });

    test('a deleted member comes back deactivated, and Reactivate lets them in as the archive had them', async () => {
        const ctx = await getTestContext();
        const leaver = await createTestUser(emailOf('leaver'), PASSWORD, 'Auth Rows Leaver');
        await authedRequest(leaver.sessionToken, `/drive/${leaver.id}/mounts`);
        await addMember(ctx, await createTeam(ctx, orgId, 'Auth Rows Leavers'), leaver.id);
        const { teamIds } = await getMemberships(leaver.id);
        const { key } = await auth.api.createApiKey({
            body: { name: 'auth-rows-phone' },
            headers: { cookie: `better-auth.session_token=${leaver.sessionToken}` },
        });
        const artifact = await backupWithAuthRows(leaver.id, new Date());

        const restoredAt = new Date('2031-05-04T09:00:00Z');
        await deleteAndRestore(leaver.id, artifact, restoredAt);

        const rows = await assertJson<AdminUserRow[]>(await authedRequest(admin, '/settings/users'));
        expect(rows.find((row) => row.id === leaver.id)?.deactivatedAt).toEqual(restoredAt);
        const signIn = auth.api.signInEmail({ body: { email: leaver.email, password: PASSWORD } });
        expect((await rejectionOf(signIn)).message).toBe('This account is deactivated. Ask your administrator.');
        expect((await refusal(verifyProtocolAuth(leaver.email, key, 'mail'))).status).toBe(401);

        await reactivate(leaver.id);
        expect(await signsIn(leaver.email, PASSWORD)).toBe(true);
        expect((await verifyProtocolAuth(leaver.email, key, 'mail')).id).toBe(leaver.id);
        expect((await getMemberships(leaver.id)).teamIds).toEqual(teamIds);
    });

    test("the archive's own deactivated date never counts, for a member still here or a deleted one", async () => {
        const member = await createTestUser(emailOf('deactivated'), PASSWORD, 'Auth Rows Deactivated');
        await authedRequest(member.sessionToken, `/drive/${member.id}/mounts`);
        setDeactivatedAt(member.id, new Date('2026-03-01T09:00:00Z'));
        const artifact = await backupWithAuthRows(member.id, new Date());
        await reactivate(member.id);

        await restoreHome(artifact, member.id, `auth-rows-still-here-${crypto.randomUUID()}`);
        expect((await getUserById(member.id))?.deactivatedAt).toBeNull();
        expect(await signsIn(member.email, PASSWORD)).toBe(true);

        const restoredAt = new Date('2031-05-04T09:00:00Z');
        await deleteAndRestore(member.id, artifact, restoredAt);
        expect((await getUserById(member.id))?.deactivatedAt).toEqual(restoredAt);
    });

    test('a session left behind by a sign-in during the delete does not open the restored account', async () => {
        const member = await createTestUser(emailOf('session'), PASSWORD, 'Auth Rows Session');
        const readMounts = () => authedRequest(member.sessionToken, `/drive/${member.id}/mounts`);
        expect((await readMounts()).status).toBe(200);
        const artifact = await backupWithAuthRows(member.id, new Date());
        const db = getAuthDrizzleDb();
        const sessions = db.select().from(sessionScheme).where(eq(sessionScheme.userId, member.id)).all();
        expect((await authedRequest(admin, `/settings/user/${member.id}`, { method: 'DELETE' })).status).toBe(200);
        db.insert(sessionScheme).values(sessions).run();

        await restoreHome(artifact, member.id, `auth-rows-session-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect((await readMounts()).status).toBe(401);
    });

    test("another user's API key in the archive is dropped, so no key is planted for them", async () => {
        const ctx = await getTestContext();
        const plantedKey = `${PLANTED_ID}-key-${RUN}`;
        const artifact = await backupWithAuthRows(owner.id, new Date(Date.now() + 5_000), (rows) => {
            rows['apikey'].push({
                ...rows['apikey'][0],
                id: plantedKey,
                key: plantedKey,
                referenceId: ctx.bob.user.id,
            });
        });
        await deleteOwner();
        await restoreHome(artifact, owner.id, `auth-rows-foreign-key-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });
        expect(getAuthDrizzleDb().select().from(apikeyScheme).where(eq(apikeyScheme.id, plantedKey)).all()).toEqual([]);
    });

    // An older build's admin plugin wrote these columns, which this schema no longer has.
    test("an older archive's ban fields are dropped, and the person signs in once reactivated", async () => {
        const person = await createTestUser(emailOf('banned'), PASSWORD, 'Auth Rows Banned');
        await authedRequest(person.sessionToken, `/drive/${person.id}/mounts`);
        const artifact = await backupWithAuthRows(person.id, new Date(), (rows) => {
            Object.assign(rows['user'][0], {
                banned: true,
                banReason: 'spam',
                banExpires: new Date(Date.now() + 86_400_000).toISOString(),
            });
        });
        expect((await authedRequest(admin, `/settings/user/${person.id}`, { method: 'DELETE' })).status).toBe(200);
        await restoreHome(artifact, person.id, `auth-rows-banned-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });

        const restored = getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, person.id)).get();
        expect(restored?.role).toBe('user');
        await reactivate(person.id);
        expect((await auth.api.signInEmail({ body: { email: person.email, password: PASSWORD } })).user.id).toBe(
            person.id,
        );
    });

    test('an archive whose user row is not this owner is refused and inserts nothing', async () => {
        const stranger = await createTestUser(emailOf('stranger'), PASSWORD, 'Auth Rows Stranger');
        await authedRequest(stranger.sessionToken, `/drive/${stranger.id}/mounts`);
        const artifact = await backupWithAuthRows(stranger.id, new Date(), (rows) => {
            rows['user'] = [{ ...rows['user'][0], id: PLANTED_ID, email: 'planted-only@test.eigen.is' }];
        });

        const res = await authedRequest(admin, `/settings/user/${stranger.id}`, { method: 'DELETE' });
        expect(res.status).toBe(200);
        expect(await refusal(restoreHome(artifact, stranger.id, `auth-rows-stranger-${crypto.randomUUID()}`))).toEqual({
            status: 400,
            message: `auth.json does not hold exactly one ${stranger.id} row for ${stranger.email}`,
        });
        rmSync(join(getBackupsDir(), artifact), { force: true });

        const db = getAuthDrizzleDb();
        expect(db.select().from(userScheme).where(eq(userScheme.id, PLANTED_ID)).all()).toEqual([]);
        expect(db.select().from(userScheme).where(eq(userScheme.id, stranger.id)).all()).toEqual([]);
    });

    // The UNIQUE email insert comes after the swap, so a clash found there leaves a home nobody can sign in to, and
    // every retry parks another full-size copy of it.
    test('an email another account now holds is refused before the home is taken, and a retry can finish', async () => {
        const email = emailOf('taken');
        const deleted = await createTestUser(email, PASSWORD, 'Auth Rows Taken');
        await authedRequest(deleted.sessionToken, `/drive/${deleted.id}/mounts`);
        const artifact = await backupWithAuthRows(deleted.id, new Date());
        expect((await authedRequest(admin, `/settings/user/${deleted.id}`, { method: 'DELETE' })).status).toBe(200);
        const holder = await createTestUser(email, PASSWORD, 'Auth Rows Holder');

        const db = getAuthDrizzleDb();
        const homesDir = join(TEST_DATA_DIR, 'home');
        const refused = async (role: string): Promise<void> => {
            db.update(userScheme).set({ role }).where(eq(userScheme.id, holder.id)).run();
            expect(
                await refusal(restoreHome(artifact, deleted.id, `auth-rows-taken-${role}-${crypto.randomUUID()}`)),
            ).toEqual({
                status: 409,
                message: `Another account now uses ${email}, the email in this backup of ${deleted.id}`,
            });
            // Nothing in place and nothing aside: the refusal cost no home folder and no safety copy.
            expect(readdirSync(homesDir).filter((name) => name.startsWith(deleted.id))).toEqual([]);
        };
        await refused('user');
        await refused('guest');

        db.update(userScheme)
            .set({ email: emailOf('moved') })
            .where(eq(userScheme.id, holder.id))
            .run();
        await restoreHome(artifact, deleted.id, `auth-rows-taken-retry-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });
        expect(db.select().from(userScheme).where(eq(userScheme.id, deleted.id)).get()?.email).toBe(email);
    });

    test('an archive whose address a team now holds is refused before the home is taken', async () => {
        const email = 'backup-authrows-team@test.eigen.is';
        const deleted = await createTestUser(email, PASSWORD, 'Auth Rows Team');
        await authedRequest(deleted.sessionToken, `/drive/${deleted.id}/mounts`);
        const artifact = await backupWithAuthRows(deleted.id, new Date());
        expect((await authedRequest(admin, `/settings/user/${deleted.id}`, { method: 'DELETE' })).status).toBe(200);
        const teamId = await createTeam(await getTestContext(), orgId, 'Auth Rows Team');
        getAuthDrizzleDb().insert(mailAddressScheme).values({ address: email, teamId }).run();

        const failed = await refusal(restoreHome(artifact, deleted.id, `auth-rows-team-${crypto.randomUUID()}`));
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(failed).toEqual({
            status: 409,
            message: `A team now uses ${email}, the email in this backup of ${deleted.id}`,
        });
        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, deleted.id)).all()).toEqual([]);
        expect(readdirSync(join(TEST_DATA_DIR, 'home')).filter((name) => name.startsWith(deleted.id))).toEqual([]);
    });

    test("an archive whose address is now a team's alias is refused before the home is taken", async () => {
        const email = 'backup-authrows-extra@test.eigen.is';
        const deleted = await createTestUser(email, PASSWORD, 'Auth Rows Extra');
        await authedRequest(deleted.sessionToken, `/drive/${deleted.id}/mounts`);
        const artifact = await backupWithAuthRows(deleted.id, new Date());
        expect((await authedRequest(admin, `/settings/user/${deleted.id}`, { method: 'DELETE' })).status).toBe(200);
        const teamId = await createTeam(await getTestContext(), orgId, 'Auth Rows Extra Team');
        getAuthDrizzleDb()
            .insert(mailAddressScheme)
            .values([
                { address: 'backup-authrows-desk@test.eigen.is', teamId },
                { address: email, teamId, alias: true },
            ])
            .run();

        const failed = await refusal(restoreHome(artifact, deleted.id, `auth-rows-extra-${Date.now()}`));
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(failed).toEqual({
            status: 409,
            message: `A team now uses ${email}, the email in this backup of ${deleted.id}`,
        });
        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, deleted.id)).all()).toEqual([]);
    });

    test('an archive whose address is outside the member domains is refused before the home is taken', async () => {
        const stranger = await createTestUser(emailOf('outside'), PASSWORD, 'Auth Rows Outside');
        await authedRequest(stranger.sessionToken, `/drive/${stranger.id}/mounts`);
        const outside = `backup-authrows-outside-${RUN}@other.org`;
        const artifact = await backupWithAuthRows(stranger.id, new Date(), (rows, manifest) => {
            rows['user'][0]['email'] = outside;
            manifest.email = outside;
        });
        expect((await authedRequest(admin, `/settings/user/${stranger.id}`, { method: 'DELETE' })).status).toBe(200);
        const failed = await refusal(restoreHome(artifact, stranger.id, `auth-rows-outside-${crypto.randomUUID()}`));
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(failed.status).toBe(400);
        expect(failed.message).toBe(
            `${outside}, the email in this backup of ${stranger.id}, is not on this server's domain`,
        );
        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, stranger.id)).all()).toEqual([]);
        expect(readdirSync(join(TEST_DATA_DIR, 'home')).filter((name) => name.startsWith(stranger.id))).toEqual([]);
    });

    test('an auth.json that is not a set of rows is refused before the home is taken', async () => {
        const stranger = await createTestUser(emailOf('unreadable'), PASSWORD, 'Auth Rows Unreadable');
        await authedRequest(stranger.sessionToken, `/drive/${stranger.id}/mounts`);
        const artifact = await backupWithAuthRows(stranger.id, new Date(), (rows) => {
            // A table that is no list of rows, as a hand-edited or truncated file has.
            Object.assign(rows, { member: 7 });
        });
        expect((await authedRequest(admin, `/settings/user/${stranger.id}`, { method: 'DELETE' })).status).toBe(200);

        const failed = await refusal(restoreHome(artifact, stranger.id, `auth-rows-unreadable-${crypto.randomUUID()}`));
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(failed).toEqual({ status: 400, message: 'auth.json is not a set of users3.db rows' });
        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, stranger.id)).all()).toEqual([]);
        expect(readdirSync(join(TEST_DATA_DIR, 'home')).filter((name) => name.startsWith(stranger.id))).toEqual([]);
    });

    test('an archive on a role address is refused before the home is taken', async () => {
        const stranger = await createTestUser('backup-authrows-role@test.eigen.is', PASSWORD, 'Auth Rows Role');
        await authedRequest(stranger.sessionToken, `/drive/${stranger.id}/mounts`);
        const role = 'postmaster@test.eigen.is';
        const artifact = await backupWithAuthRows(stranger.id, new Date(), (rows, manifest) => {
            rows['user'][0]['email'] = role;
            manifest.email = role;
        });
        expect((await authedRequest(admin, `/settings/user/${stranger.id}`, { method: 'DELETE' })).status).toBe(200);
        const failed = await refusal(restoreHome(artifact, stranger.id, `auth-rows-role-${crypto.randomUUID()}`));
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(failed).toEqual({
            status: 400,
            message: `${role}, the email in this backup of ${stranger.id}, is reserved for mail`,
        });
        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, stranger.id)).all()).toEqual([]);
        expect(readdirSync(join(TEST_DATA_DIR, 'home')).filter((name) => name.startsWith(stranger.id))).toEqual([]);
    });

    // The same person's own old address, from before a person could no longer take the name.
    test('an archive on a name reserved for people, such as info@, restores', async () => {
        const holder = await createTestUser('backup-authrows-info@test.eigen.is', PASSWORD, 'Auth Rows Info');
        await authedRequest(holder.sessionToken, `/drive/${holder.id}/mounts`);
        const reserved = 'info@test.eigen.is';
        const artifact = await backupWithAuthRows(holder.id, new Date(), (rows, manifest) => {
            rows['user'][0]['email'] = reserved;
            manifest.email = reserved;
        });
        expect((await authedRequest(admin, `/settings/user/${holder.id}`, { method: 'DELETE' })).status).toBe(200);
        await restoreHome(artifact, holder.id, `auth-rows-info-${crypto.randomUUID()}`);
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(getAuthDrizzleDb().select().from(userScheme).where(eq(userScheme.id, holder.id)).get()?.email).toBe(
            reserved,
        );
    });

    test('an identity row with no email is refused before the home is taken', async () => {
        const stranger = await createTestUser(emailOf('noemail'), PASSWORD, 'Auth Rows No Email');
        await authedRequest(stranger.sessionToken, `/drive/${stranger.id}/mounts`);
        // With no email in the manifest either, so only the row itself can say.
        const artifact = await backupWithAuthRows(stranger.id, new Date(), (rows, manifest) => {
            delete rows['user'][0]['email'];
            delete manifest.email;
        });
        expect((await authedRequest(admin, `/settings/user/${stranger.id}`, { method: 'DELETE' })).status).toBe(200);
        const failed = await refusal(restoreHome(artifact, stranger.id, `auth-rows-noemail-${crypto.randomUUID()}`));
        rmSync(join(getBackupsDir(), artifact), { force: true });

        expect(failed).toEqual({
            status: 400,
            message: `auth.json does not hold exactly one ${stranger.id} row for this home`,
        });
        expect(readdirSync(join(TEST_DATA_DIR, 'home')).filter((name) => name.startsWith(stranger.id))).toEqual([]);
    });
});
