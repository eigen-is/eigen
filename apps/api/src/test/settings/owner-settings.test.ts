import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { defaultSenderAddress } from '@workspace/lib/constants/mail';
import type { S3Config } from '@workspace/lib/types/mount';
import { EMPTY_S3 } from '@workspace/lib/types/mount';
import type { ServerSettingsSaved, ServerSettingsView } from '@workspace/lib/types/settings';
import { and, eq, inArray } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { member as memberSchema, organization as organizationSchema, team as teamSchema } from '../../../auth-schema';
import { auth, getAuthDrizzleDb } from '../../lib/auth/auth';
import { getDataRoot } from '../../lib/config/paths';
import { getMailDomain, getOrgName, getServerConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import type { ControlStatus } from '../../lib/config/server-status';
import * as mailer from '../../lib/mailer/mailer';
import { LocalStorage } from '../../lib/storage/local-storage';
import * as s3Storage from '../../lib/storage/s3-storage';
import { restoreEnvAfterEach } from '../env-test-helpers';
import { FakeS3Server } from '../fake-s3-server';
import { CLEARED_S3 } from '../fault-storage-helpers';
import { securityLogLines, securityLogLinesSince } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { assertJson, authedRequest, createTestUser, getTestContext, present } from '../setup';
import { TEST_DATA_DIR } from '../test-env';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// A config as a browser reads it: every field but the secret, which it only hears is saved.
function shown({ secretAccessKey, ...fields }: S3Config) {
    return { ...fields, secretSaved: secretAccessKey !== '' };
}

// Settings, its PUT, the waitlist and the server's own facts are the owner's; an admin keeps users, teams and team mounts.
describe('owner-only settings', () => {
    let ctx: TestContext;
    let admin: TestUser;

    function membership(userId: string) {
        const orgId = getServerConfig()?.orgId ?? '';
        return and(eq(memberSchema.userId, userId), eq(memberSchema.organizationId, orgId));
    }

    beforeAll(async () => {
        ctx = await getTestContext();
        admin = await createTestUser('ada-owner-settings@test.eigen.is', 'testpassword123', 'Ada Admin');
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'admin' }).where(membership(admin.id));
    });

    // The auth database is the whole suite's.
    afterAll(async () => {
        await getAuthDrizzleDb().update(memberSchema).set({ role: 'member' }).where(membership(admin.id));
    });

    test('an admin still reads the server settings, which a team mount needs', async () => {
        const res = await authedRequest(admin.sessionToken, '/settings/server');
        expect(res.status).toBe(200);
    });

    describe('the saved S3 configuration in the server settings', () => {
        const s3Config = {
            endpoint: 'https://s3.example.com',
            bucket: 'eigen',
            prefix: '',
            accessKeyId: 'key-id',
            secretAccessKey: 'owner-secret',
        };

        beforeAll(async () => {
            await updateServerSettings({ defaults: { mount: { s3Config } } });
        });

        afterAll(async () => {
            await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
        });

        test('reaches an admin and the owner without its secret', async () => {
            for (const token of [admin.sessionToken, ctx.alice.user.sessionToken]) {
                const settings = await assertJson<ServerSettingsView>(await authedRequest(token, '/settings/server'));
                expect(settings.defaults.mount.s3Config).toEqual(shown(s3Config));
            }
        });

        test("an admin cannot test or harden against the saved default's secret", async () => {
            for (const action of ['s3check', 's3harden']) {
                const res = await authedRequest(admin.sessionToken, `/settings/${action}`, {
                    method: 'POST',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ ...s3Config, secretAccessKey: '', saved: 'default', noncurrentDays: 30 }),
                });
                expect(res.status).toBe(403);
            }
        });

        test('a save that sends the config back as read, its secret blank, keeps the stored secret', async () => {
            const check = spyOn(s3Storage, 'checkS3Connection').mockResolvedValue({ ok: true, message: 'ok' });
            try {
                const read = await assertJson<ServerSettingsView>(
                    await authedRequest(ctx.alice.user.sessionToken, '/settings/server'),
                );
                const { secretSaved: _, ...fields } = present(read.defaults.mount.s3Config, 'the saved config');
                const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ defaults: { mount: { s3Config: { ...fields, secretAccessKey: '' } } } }),
                });
                expect(res.status).toBe(200);
                expect(check.mock.calls).toEqual([[s3Config]]);
                expect(getServerSettings().defaults.mount.s3Config).toEqual(s3Config);
            } finally {
                check.mockRestore();
            }
        });
    });

    describe('the backup settings', () => {
        const destination = {
            endpoint: 'https://backups.example.com',
            bucket: 'eigen-backups',
            prefix: 'nightly',
            accessKeyId: 'backup-key-id',
            secretAccessKey: 'backup-secret',
        };

        function putBackups(sessionToken: string, backups: unknown): Promise<Response> {
            return authedRequest(sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ backups }),
            });
        }

        afterAll(async () => {
            await updateServerSettings({
                backups: {
                    schedule: { enabled: false, hourUtc: 2, withS3: false, keep: 7 },
                    upload: { enabled: false, s3: CLEARED_S3, keep: 30 },
                },
            });
        });

        test('start with the schedule off at 02:00 UTC keeping seven, and no destination', async () => {
            const settings = await assertJson<ServerSettingsView>(
                await authedRequest(ctx.alice.user.sessionToken, '/settings/server'),
            );
            expect(settings.backups.schedule).toEqual({ enabled: false, hourUtc: 2, withS3: false, keep: 7 });
            expect(settings.backups.upload.enabled).toBe(false);
            expect(settings.backups.upload.keep).toBe(30);
        });

        test('the owner turns the schedule on, and a later save of one field keeps the rest', async () => {
            const on = await assertJson<ServerSettingsView>(
                await putBackups(ctx.alice.user.sessionToken, {
                    schedule: { enabled: true, hourUtc: 23, withS3: true, keep: 14 },
                }),
            );
            expect(on.backups.schedule).toEqual({ enabled: true, hourUtc: 23, withS3: true, keep: 14 });
            const later = await assertJson<ServerSettingsView>(
                await putBackups(ctx.alice.user.sessionToken, { schedule: { hourUtc: 0 } }),
            );
            expect(later.backups.schedule).toEqual({ enabled: true, hourUtc: 0, withS3: true, keep: 14 });
        });

        test('an hour that is not one of the day, and a keep under one, are refused', async () => {
            for (const schedule of [{ hourUtc: 24 }, { hourUtc: -1 }, { hourUtc: 1.5 }, { keep: 0 }, { keep: 2.5 }]) {
                const res = await putBackups(ctx.alice.user.sessionToken, { schedule });
                expect(res.status).toBe(422);
            }
        });

        test('a keep or hour out of range answers a message that names the field and its range', async () => {
            for (const backups of [{ schedule: { keep: 0 } }, { upload: { keep: 400 } }]) {
                const res = await putBackups(ctx.alice.user.sessionToken, backups);
                expect(res.status).toBe(422);
                expect(await res.text()).toBe('Backups to keep must be a whole number from 1 to 365');
            }
            const res = await putBackups(ctx.alice.user.sessionToken, { schedule: { hourUtc: 24 } });
            expect(res.status).toBe(422);
            expect(await res.text()).toBe('The backup hour must be a whole number from 0 to 23');
        });

        test('an admin cannot change them', async () => {
            const res = await putBackups(admin.sessionToken, { schedule: { enabled: true } });
            expect(res.status).toBe(403);
        });

        test('an admin reads neither the destination nor the schedule', async () => {
            await updateServerSettings({
                backups: { schedule: { enabled: true, hourUtc: 5 }, upload: { enabled: true, s3: destination } },
            });
            const settings = await assertJson<ServerSettingsView>(
                await authedRequest(admin.sessionToken, '/settings/server'),
            );
            expect(settings.backups).toEqual({
                schedule: { enabled: false, hourUtc: 2, withS3: false, keep: 7 },
                upload: { enabled: false, s3: shown(EMPTY_S3), keep: 30 },
            });
            await updateServerSettings({
                backups: { schedule: { enabled: false, hourUtc: 2 }, upload: { enabled: false } },
            });
        });

        test("the destination's secret reaches nobody, the owner included, nor a save's answer", async () => {
            await updateServerSettings({ backups: { upload: { s3: destination } } });
            const settings = await assertJson<ServerSettingsView>(
                await authedRequest(ctx.alice.user.sessionToken, '/settings/server'),
            );
            expect(settings.backups.upload.s3).toEqual(shown(destination));
            const saved = await assertJson<ServerSettingsSaved>(
                await putBackups(ctx.alice.user.sessionToken, { upload: { s3: destination } }),
            );
            expect(saved.backups.upload.s3).toEqual(shown(destination));
            expect(getServerSettings().backups.upload.s3).toEqual(destination);
        });

        test('a blank secret keeps the stored one while the key, endpoint, bucket and prefix stay', async () => {
            await updateServerSettings({ backups: { upload: { s3: destination } } });
            const saved = await assertJson<ServerSettingsSaved>(
                await putBackups(ctx.alice.user.sessionToken, {
                    upload: { s3: { ...destination, region: 'eu-west-1', secretAccessKey: '' }, keep: 12 },
                }),
            );
            expect(saved.backups.upload.keep).toBe(12);
            expect(getServerSettings().backups.upload.s3).toEqual({ ...destination, region: 'eu-west-1' });
        });

        test('a blank secret beside another key id, endpoint, bucket or prefix is refused, and nothing is saved', async () => {
            await updateServerSettings({ backups: { upload: { s3: { ...destination, region: undefined } } } });
            for (const changed of [
                { accessKeyId: 'another-key' },
                { endpoint: 'https://s3.elsewhere.example' },
                { bucket: 'another-bucket' },
                { prefix: 'weekly' },
            ]) {
                const res = await putBackups(ctx.alice.user.sessionToken, {
                    upload: { s3: { ...destination, ...changed, secretAccessKey: '' } },
                });
                expect(res.status).toBe(400);
            }
            expect(getServerSettings().backups.upload.s3).toEqual(destination);
        });

        test('a bucket name S3 does not allow is refused, even with uploads off', async () => {
            const res = await putBackups(ctx.alice.user.sessionToken, {
                upload: { s3: { ...destination, bucket: 'Eigen_Backups' } },
            });
            expect(res.status).toBe(400);
            expect(await res.text()).toContain('bucket name');
        });

        describe('turned on', () => {
            let fake: FakeS3Server;
            let bucket: S3Config;

            beforeAll(async () => {
                fake = new FakeS3Server(new LocalStorage(mkdtempSync(join(TEST_DATA_DIR, 'settings-bucket-'))));
                bucket = { ...(await fake.start()), bucket: 'eigen-backups', prefix: '', accessKeyId: 'backup-key-id' };
            });

            beforeEach(async () => {
                await updateServerSettings({
                    defaults: { mount: { s3Config: undefined } },
                    backups: { upload: { enabled: false, s3: CLEARED_S3, keep: 30 } },
                });
            });

            afterAll(async () => {
                await fake.stop();
            });

            test('a destination that checks out is saved, and the owner hears once that its keys belong off the box', async () => {
                const first = await assertJson<ServerSettingsSaved>(
                    await putBackups(ctx.alice.user.sessionToken, { upload: { enabled: true, s3: bucket } }),
                );
                expect(first.backups.upload).toEqual({
                    enabled: true,
                    s3: shown(bucket),
                    keep: 30,
                });
                expect(getServerSettings().backups.upload.s3).toEqual(bucket);
                expect(first.notice).toContain('keep them somewhere other than this server');
                expect(first.warning).toContain('AbortIncompleteMultipartUpload');
                const again = await assertJson<ServerSettingsSaved>(
                    await putBackups(ctx.alice.user.sessionToken, { upload: { keep: 20 } }),
                );
                expect(again.backups.upload.keep).toBe(20);
                expect(again.notice).toBeUndefined();
            });

            test('a data bucket and a public one are refused, and nothing is saved', async () => {
                await updateServerSettings({
                    defaults: { mount: { s3Config: { ...bucket, prefix: 'drives', accessKeyId: 'data-key' } } },
                });
                const dataBucket = await putBackups(ctx.alice.user.sessionToken, {
                    upload: { enabled: true, s3: { ...bucket, prefix: 'backups' } },
                });
                expect(dataBucket.status).toBe(400);
                expect(await dataBucket.text()).toContain('holds Eigen data');
                await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });

                fake.publicRead = true;
                const open = await putBackups(ctx.alice.user.sessionToken, { upload: { enabled: true, s3: bucket } });
                fake.publicRead = false;
                expect(open.status).toBe(400);
                expect(await open.text()).toContain('Anyone can read');

                const settings = await assertJson<ServerSettingsView>(
                    await authedRequest(ctx.alice.user.sessionToken, '/settings/server'),
                );
                expect(settings.backups.upload).toEqual({ enabled: false, s3: shown(EMPTY_S3), keep: 30 });
            });

            test('one save cannot make the backup bucket and the default storage share a bucket', async () => {
                const data = { ...bucket, prefix: 'drives', accessKeyId: 'data-key' };
                const both = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({
                        defaults: { mount: { s3Config: data } },
                        backups: { upload: { enabled: true, s3: { ...bucket, prefix: 'backups' } } },
                    }),
                });
                expect(both.status).toBe(400);
                expect(await both.text()).toContain('holds Eigen data');

                await assertJson<ServerSettingsSaved>(
                    await putBackups(ctx.alice.user.sessionToken, { upload: { enabled: true, s3: bucket } }),
                );
                const onto = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ defaults: { mount: { s3Config: data } } }),
                });
                expect(onto.status).toBe(400);
                expect(getServerSettings().defaults.mount.s3Config).toBeUndefined();
                await updateServerSettings({ backups: { upload: { enabled: false, s3: CLEARED_S3, keep: 30 } } });
            });

            test('a backup bucket that is down blocks no change to the default storage, but its name still does', async () => {
                const down = { ...bucket, endpoint: 'http://127.0.0.1:1' };
                await updateServerSettings({ backups: { upload: { enabled: true, s3: down, keep: 30 } } });
                const putDefault = (s3Config: S3Config) =>
                    authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                        method: 'PUT',
                        headers: JSON_HEADERS,
                        body: JSON.stringify({ defaults: { mount: { s3Config } } }),
                    });
                const data = { ...bucket, bucket: 'eigen-drives', accessKeyId: 'data-key' };
                expect((await putDefault(data)).status).toBe(200);
                expect(getServerSettings().defaults.mount.s3Config).toEqual(data);

                const onto = await putDefault({ ...data, bucket: down.bucket });
                expect(onto.status).toBe(400);
                expect(await onto.text()).toContain('holds Eigen data');
                expect(getServerSettings().defaults.mount.s3Config).toEqual(data);
            });

            test('a saved backup bucket name the rule refuses blocks no change to the default storage', async () => {
                await updateServerSettings({
                    backups: { upload: { enabled: false, s3: { ...bucket, bucket: 'Old_Bucket' }, keep: 30 } },
                });
                const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ defaults: { mount: { s3Config: { ...bucket, bucket: 'eigen-drives' } } } }),
                });
                expect(res.status).toBe(200);
            });

            test('turning it on without a destination is refused', async () => {
                const res = await putBackups(ctx.alice.user.sessionToken, { upload: { enabled: true } });
                expect(res.status).toBe(400);
            });
        });
    });

    describe('the days the security log keeps', () => {
        const putLogDays = (sessionToken: string, logDays: unknown) =>
            authedRequest(sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ security: { logDays } }),
            });

        afterAll(async () => {
            await updateServerSettings({ security: { logDays: 90 } });
        });

        test('start at 90, which an admin reads too', async () => {
            for (const token of [admin.sessionToken, ctx.alice.user.sessionToken]) {
                const settings = await assertJson<ServerSettingsView>(await authedRequest(token, '/settings/server'));
                expect(settings.security).toEqual({ logDays: 90 });
            }
        });

        test('the owner sets them, and the security log names the new value', async () => {
            const before = securityLogLines().length;
            const saved = await assertJson<ServerSettingsView>(await putLogDays(ctx.alice.user.sessionToken, 30));
            expect(saved.security.logDays).toBe(30);
            expect(getServerSettings().security.logDays).toBe(30);
            const [line] = securityLogLinesSince(before, { kind: 'admin', action: 'settings.changed' });
            expect(line?.['changed']).toEqual({ 'security.logDays': 30 });
        });

        test('a number of days that is not whole or not from 30 to 365 is refused with a message that says so', async () => {
            for (const logDays of [0, 29, 366, 30.5]) {
                const res = await putLogDays(ctx.alice.user.sessionToken, logDays);
                expect(res.status).toBe(422);
                expect(await res.text()).toBe('Days to keep the security log must be a whole number from 30 to 365');
            }
        });

        test('an admin cannot change them', async () => {
            const res = await putLogDays(admin.sessionToken, 60);
            expect(res.status).toBe(403);
            expect(getServerSettings().security.logDays).not.toBe(60);
        });
    });

    test('an admin cannot change the server settings', async () => {
        const res = await authedRequest(admin.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: JSON_HEADERS,
            body: JSON.stringify({ quotas: { maxUploadSizeMB: 99 } }),
        });
        expect(res.status).toBe(403);
    });

    test('the owner turns public links off and on, and the answer says so', async () => {
        const save = (publicLinks: boolean) =>
            authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ sharing: { publicLinks } }),
            });
        expect((await assertJson<ServerSettingsView>(await save(false))).sharing.publicLinks).toBe(false);
        const settings = await assertJson<ServerSettingsView>(
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server'),
        );
        expect(settings.sharing.publicLinks).toBe(false);
        expect((await assertJson<ServerSettingsView>(await save(true))).sharing.publicLinks).toBe(true);
    });

    test('an admin cannot turn public links off', async () => {
        const res = await authedRequest(admin.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: JSON_HEADERS,
            body: JSON.stringify({ sharing: { publicLinks: false } }),
        });
        expect(res.status).toBe(403);
        expect(getServerSettings().sharing.publicLinks).toBe(true);
    });

    test('the owner reads the server status', async () => {
        const status = await assertJson<ControlStatus>(
            await authedRequest(ctx.alice.user.sessionToken, '/settings/status'),
        );
        expect(status.version).toBeString();
        expect(status.diskTotal).toBeGreaterThan(0);
        expect(status.domain).toBeString();
    });

    describe('the certificate row', () => {
        const certs = join(getDataRoot(), 'certs');
        restoreEnvAfterEach(['COMPOSE_PROFILES']);

        afterEach(() => {
            rmSync(certs, { recursive: true, force: true });
        });

        async function statusWith(profiles: string, fixture?: string): Promise<ControlStatus> {
            process.env['COMPOSE_PROFILES'] = profiles;
            if (fixture) {
                mkdirSync(certs, { recursive: true });
                copyFileSync(join(import.meta.dir, '../fixtures/control', fixture), join(certs, 'cert.pem'));
            }
            return assertJson<ControlStatus>(await authedRequest(ctx.alice.user.sessionToken, '/settings/status'));
        }

        test('reads an issued certificate in data/certs', async () => {
            const status = await statusWith('edge,mail', 'issued-2036.crt');
            expect(String(status.certExpiresAt)).toBe('2036-12-31T23:59:59.000Z');
            expect(status.certSelfSigned).toBe(false);
        });

        test("marks the mail server's self-signed stand-in", async () => {
            const status = await statusWith('edge,mail', 'expires-2036.crt');
            expect(String(status.certExpiresAt)).toBe('2036-12-31T23:59:59.000Z');
            expect(status.certSelfSigned).toBe(true);
        });

        test('without a certificate file, the edge profile means the bundled Caddy holds it', async () => {
            const status = await statusWith('edge');
            expect(status.certExpiresAt).toBeNull();
            expect(status.bundledCaddy).toBe(true);
        });

        test('without a certificate file or the edge profile, a web server in front holds it', async () => {
            const status = await statusWith('static,mail');
            expect(status.certExpiresAt).toBeNull();
            expect(status.bundledCaddy).toBe(false);
        });
    });

    test('an admin does not read the server status', async () => {
        const res = await authedRequest(admin.sessionToken, '/settings/status');
        expect(res.status).toBe(403);
    });

    test('an admin does not read the waitlist', async () => {
        const res = await authedRequest(admin.sessionToken, '/waitlist/entries');
        expect(res.status).toBe(403);
        expect(await res.text()).toContain('server owner');
    });

    test('the org owner cannot be deleted', async () => {
        const res = await authedRequest(admin.sessionToken, `/settings/user/${ctx.alice.user.id}`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('owner');
    });

    describe('system sender', () => {
        afterAll(async () => {
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ mail: { senderName: '', senderAddress: '', relaySendsAsUsers: false } }),
            });
        });

        test('the owner sets the sender, and an empty address means the default', async () => {
            for (const senderAddress of ['hello@example.com', '']) {
                const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ mail: { senderName: 'Acme', senderAddress } }),
                });
                const settings = await assertJson<ServerSettingsView>(res);
                expect(settings.mail).toEqual({ senderName: 'Acme', senderAddress, relaySendsAsUsers: false });
            }
        });

        test('the sender name is stored trimmed', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ mail: { senderName: '  Acme  ' } }),
            });
            const settings = await assertJson<ServerSettingsView>(res);
            expect(settings.mail.senderName).toBe('Acme');
        });

        test('a sender equal to the default is stored empty, so it follows a later rename or domain', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({
                    mail: { senderName: ` ${getOrgName()} `, senderAddress: defaultSenderAddress(getMailDomain()) },
                }),
            });
            const settings = await assertJson<ServerSettingsView>(res);
            expect(settings.mail).toMatchObject({ senderName: '', senderAddress: '' });
        });

        test('an address that is none is refused', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ mail: { senderAddress: 'not-an-address' } }),
            });
            expect(res.status).toBe(400);
            expect(await res.text()).toContain('not a valid sender address');
        });

        test('a name that would break the From header is refused', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ mail: { senderName: 'Acme\r\nBcc: x@example.com' } }),
            });
            expect(res.status).toBe(422);
        });
    });

    describe('organization name', () => {
        let before: string;

        beforeAll(() => {
            before = getOrgName();
        });

        afterAll(async () => {
            await authedRequest(ctx.alice.user.sessionToken, '/settings/organization', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ name: before }),
            });
        });

        test('the owner renames the organization, and mail signs with the new name', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/organization', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ name: 'Acme Renamed' }),
            });
            expect(res.status).toBe(200);
            expect(getOrgName()).toBe('Acme Renamed');
            const org = getAuthDrizzleDb()
                .select({ name: organizationSchema.name })
                .from(organizationSchema)
                .where(eq(organizationSchema.id, getServerConfig()?.orgId ?? ''))
                .get();
            expect(org?.name).toBe('Acme Renamed');
        });

        const nameOf = (id: string) =>
            getAuthDrizzleDb().select({ name: teamSchema.name }).from(teamSchema).where(eq(teamSchema.id, id)).get()
                ?.name;

        test('the pinned default team follows the rename, and a team named like the organization by hand keeps its name', async () => {
            const config = getServerConfig();
            const orgId = config?.orgId ?? '';
            const current = getAuthDrizzleDb()
                .select({ name: organizationSchema.name })
                .from(organizationSchema)
                .where(eq(organizationSchema.id, orgId))
                .get();
            const named = await auth.api.createTeam({ body: { name: current?.name ?? '', organizationId: orgId } });
            const design = await auth.api.createTeam({ body: { name: 'Design', organizationId: orgId } });
            try {
                const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/organization', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ name: 'Acme Teams' }),
                });
                expect(res.status).toBe(200);
                expect(nameOf(config?.defaultTeamId ?? '')).toBe('Acme Teams');
                expect(nameOf(named.id)).toBe(current?.name);
                expect(nameOf(design.id)).toBe('Design');
            } finally {
                getAuthDrizzleDb()
                    .delete(teamSchema)
                    .where(inArray(teamSchema.id, [named.id, design.id]))
                    .run();
            }
        });

        test('a default team renamed by hand keeps its name', async () => {
            const defaultTeamId = getServerConfig()?.defaultTeamId ?? '';
            getAuthDrizzleDb()
                .update(teamSchema)
                .set({ name: 'Everyone' })
                .where(eq(teamSchema.id, defaultTeamId))
                .run();
            try {
                const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/organization', {
                    method: 'PUT',
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ name: 'Acme Everyone' }),
                });
                expect(res.status).toBe(200);
                expect(nameOf(defaultTeamId)).toBe('Everyone');
            } finally {
                // Named after the organization again, so the suite's closing rename takes it back too.
                getAuthDrizzleDb()
                    .update(teamSchema)
                    .set({ name: getOrgName() })
                    .where(eq(teamSchema.id, defaultTeamId))
                    .run();
            }
        });

        test('an empty name is refused', async () => {
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/organization', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ name: '' }),
            });
            expect(res.status).toBe(422);
        });

        test('an admin cannot rename the organization', async () => {
            const res = await authedRequest(admin.sessionToken, '/settings/organization', {
                method: 'PUT',
                headers: JSON_HEADERS,
                body: JSON.stringify({ name: 'Admin Renamed' }),
            });
            expect(res.status).toBe(403);
        });
    });

    describe('test mail', () => {
        restoreEnvAfterEach(['MAIL_ENABLED', 'SMTP_RELAY_HOST']);

        afterEach(() => {
            spyOn(mailer, 'createTransport').mockRestore();
        });

        test('goes to the owner through the transport', async () => {
            const transport = nodemailer.createTransport({ jsonTransport: true });
            const send = spyOn(transport, 'sendMail');
            spyOn(mailer, 'createTransport').mockReturnValue(transport);
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/mail/test', { method: 'POST' });
            const body = await assertJson<{ to: string }>(res);
            expect(body.to).toBe(ctx.alice.user.email);
            expect(send).toHaveBeenCalledTimes(1);
            expect(send.mock.calls[0]?.[0].from).toEqual({ name: ctx.alice.user.name, address: ctx.alice.user.email });
        });

        test("returns the transport's error instead of swallowing it", async () => {
            // A relay that refuses the connection: port 1 on loopback has no listener.
            spyOn(mailer, 'createTransport').mockReturnValue(
                nodemailer.createTransport({ host: '127.0.0.1', port: 1 }),
            );
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/mail/test', { method: 'POST' });
            expect(res.status).toBe(502);
            expect(await res.text()).toContain('ECONNREFUSED');
        });

        test('without a relay it says so instead of failing on a missing sendmail', async () => {
            process.env['MAIL_ENABLED'] = '0';
            delete process.env['SMTP_RELAY_HOST'];
            const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/mail/test', { method: 'POST' });
            expect(res.status).toBe(502);
            expect(await res.text()).toContain('Run ./eigen setup and name a relay');
        });

        test('an admin cannot send it', async () => {
            const res = await authedRequest(admin.sessionToken, '/settings/mail/test', { method: 'POST' });
            expect(res.status).toBe(403);
        });
    });
});
