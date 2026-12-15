import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import * as dns from 'node:dns';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BackupJob } from '@workspace/lib/types/backup';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { SsoDnsStep, SsoProvider } from '@workspace/lib/types/sso';
import { auth } from '../../lib/auth/auth';
import { LOGGED_PATHS } from '../../lib/auth/security-log-hooks';
import * as artifacts from '../../lib/backup/artifacts';
import * as jobs from '../../lib/backup/jobs';
import { buildServerArchiveName, freeArtifactName } from '../../lib/backup/paths';
import * as safetyCopies from '../../lib/backup/safety-copy';
import * as serverArchives from '../../lib/backup/server-archives';
import * as serverJob from '../../lib/backup/server-job';
import * as uploadJob from '../../lib/backup/upload-job';
import { getMailDomain, getOrgName, getServerConfig } from '../../lib/config/server-config';
import { getServerSettings } from '../../lib/config/server-settings';
import { getHome } from '../../lib/home';
import {
    settingChanges,
    UNKNOWN_ADDRESS_FAILURES_PER_DAY,
    writeSecurityLog,
} from '../../lib/security-log/security-log';
import * as s3Storage from '../../lib/storage/s3-storage';
import * as members from '../../lib/user/member';
import * as userModule from '../../lib/user/user';
import { betterAuth } from '../../routes/auth';
import { backupRouter } from '../../routes/backup';
import { controlRouter } from '../../routes/control';
import { serverBackupRouter } from '../../routes/server-backup';
import { settingsRouter } from '../../routes/settings';
import { setupRouter } from '../../routes/setup';
import { ssoProvidersRouter } from '../../routes/sso-providers';
import { teamRouter } from '../../routes/team';
import { waitlistRouter } from '../../routes/waitlist';
import { testRef } from '../reference-test-helpers';
import { securityLogLines, securityLogLinesSince, securityLogText } from '../security-log-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    addTeamMount,
    app,
    assertJson,
    authedRequest,
    call,
    createTeam,
    createTestGuest,
    createTestUser,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { startLoginSystem } from '../sso-test-helpers';
import { SSO_STUB_ORIGIN } from '../test-env';
import { turnOnTwoFactor } from '../two-factor-test-helpers';

type Action = { res: Response; line: Record<string, unknown> };

const S3 = {
    endpoint: 'https://s3.example.com',
    bucket: 'logged-bucket',
    accessKeyId: 'AK',
    secretAccessKey: 'SK-secret',
};
const HARDENED = { ok: true, message: 'hardened', applied: { versioning: true, lifecycle: true } };

// What the route lists hold that a person cannot reach as an action: better-auth's mount under every router.
const MOUNTED = new Set(betterAuth.routes.map((route) => `${route.method} ${route.path}`));

// The one read that is logged: a home archive's download hands one admin a whole home.
const LOGGED_READS = new Set(['GET /admin/backup/artifacts/:name']);

// Every route that changes something, or hands out a whole home, and is not logged, with why.
const NOT_LOGGED: Record<string, string> = {
    'POST /settings/mail/test': 'sends a test mail to the owner and changes nothing',
    'POST /settings/s3check': 'a check',
    'POST /team/:ownerId/mount/:mountId/s3check': 'a check',
    'POST /admin/server-backup/destination/check': 'a check',
    'POST /admin/backup/artifacts/:name/verify': 'a check',
    'POST /setup/s3check': 'a check',
    'POST /restart-notice': 'a notice to open tabs; no data or access changes',
    'DELETE /restart-notice': 'a notice to open tabs; no data or access changes',
};

// The routes logged, whose line another file pins: the setup's and ./eigen's, which need a server of their own.
const LOGGED_ELSEWHERE: Record<string, string> = {
    'POST /setup/s3harden': 'server/setup-token.test.ts',
    'POST /setup/complete': 'server/setup-token.test.ts',
    'POST /setup-link': 'cli/control.test.ts',
    'POST /reset-password': 'cli/control.test.ts',
    'POST /reset-two-factor': 'cli/control.test.ts',
    'POST /backup': 'cli/control.test.ts',
};

describe('the security log of admin actions', () => {
    let ctx: TestContext;
    let owner: TestUser;
    let orgId: string;
    let teamId: string;
    let stub: ReturnType<typeof Bun.serve>;

    const as = (method: string, path: string, body?: object) => call(owner, method, path, body);

    function job(kind: BackupJob['kind'], ownerId: string): BackupJob {
        return {
            id: crypto.randomUUID(),
            kind,
            ownerId,
            state: 'running',
            progress: { step: '', done: 0, total: 0 },
            startedAt: new Date(),
        };
    }

    async function freshMember(): Promise<TestUser> {
        return createTestUser(`admin-log-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Logged Member');
    }

    async function freshProvider(): Promise<SsoProvider> {
        const domain = `logged-${crypto.randomUUID()}.com`;
        const body = { domain, issuer: SSO_STUB_ORIGIN, clientId: 'client', clientSecret: 'client-secret' };
        return assertJson<SsoProvider>(await as('POST', '/settings/sso/providers', body));
    }

    async function freshMount(): Promise<string> {
        const res = await as('POST', `/team/${teamOwnerId(teamId)}/mount`, { name: 'Logged', storageType: 'local' });
        return (await assertJson<{ id: string }>(res)).id;
    }

    async function waitlistEntry(): Promise<{ id: string; email: string }> {
        const email = `logged-${crypto.randomUUID()}@example.com`;
        await app.handle(
            new Request('http://localhost/p/waitlist', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, notes: '' }),
            }),
        );
        const entries = await assertJson<{ id: string; email: string }[]>(await as('GET', '/waitlist/entries'));
        const entry = entries.find((row) => row.email === email);
        if (!entry) throw new Error('the waitlist entry is missing');
        return entry;
    }

    // An archive of a home on disk, as a backup leaves it, by default the owner's.
    function homeArchive(ownerId = owner.id): string {
        const name = freeArtifactName(ownerId, new Date());
        const { artifactPath } = artifacts.resolveArtifact(name);
        mkdirSync(dirname(artifactPath), { recursive: true });
        writeFileSync(artifactPath, 'archive');
        return name;
    }

    async function safetyCopy(): Promise<string> {
        const name = `${owner.id}.pre-restore-20260101-000000`;
        mkdirSync((await safetyCopies.resolveSafetyCopy(owner.id, name)).folder, { recursive: true });
        return name;
    }

    // Spies the slow or outside part of an action for its run, so the route's own line is what is under test.
    async function spied<T>(spy: { mockRestore(): void }, run: () => Promise<T>): Promise<T> {
        try {
            return await run();
        } finally {
            spy.mockRestore();
        }
    }

    const LOGGED: Record<string, () => Promise<Action>> = {
        'PUT /settings/server': async () => {
            const res = await as('PUT', '/settings/server', { guests: { inactivityDays: 77 } });
            return { res, line: { action: 'settings.changed', changed: { 'guests.inactivityDays': 77 } } };
        },
        'PUT /settings/organization': async () => {
            const from = getOrgName();
            const res = await as('PUT', '/settings/organization', { name: `${from} Logged` });
            await as('PUT', '/settings/organization', { name: from });
            return { res, line: { action: 'org.renamed', from, to: `${from} Logged` } };
        },
        'POST /settings/users': async () => {
            const email = `created-${crypto.randomUUID()}@test.eigen.is`;
            const res = await as('POST', '/settings/users', {
                name: 'Made',
                email,
                password: 'testpassword123',
                role: 'member',
            });
            const { id } = await res.clone().json();
            return { res, line: { action: 'user.created', target: id, role: 'member', ssoOnly: false } };
        },
        'PUT /settings/users/sso-mark': async () => {
            const target = await freshMember();
            const allowed = spyOn(members, 'allowSso').mockImplementation(() => {});
            const res = await spied(allowed, () => as('PUT', '/settings/users/sso-mark', { userIds: [target.id] }));
            return { res, line: { action: 'user.sso-allowed', target: target.id } };
        },
        'DELETE /settings/user/:userId': async () => {
            const target = await freshMember();
            const res = await as('DELETE', `/settings/user/${target.id}`);
            return { res, line: { action: 'user.deleted', target: target.id } };
        },
        'PUT /settings/user/:userId/password': async () => {
            const target = await freshMember();
            const res = await as('PUT', `/settings/user/${target.id}/password`, { password: 'reset-password-1' });
            return { res, line: { action: 'user.password-reset', target: target.id } };
        },
        'DELETE /settings/user/:userId/two-factor': async () => {
            const target = await freshMember();
            turnOnTwoFactor(target.id);
            const res = await as('DELETE', `/settings/user/${target.id}/two-factor`);
            return { res, line: { action: 'user.two-factor-removed', target: target.id } };
        },
        'DELETE /settings/user/:userId/sign-ins': async () => {
            const target = await freshMember();
            const res = await as('DELETE', `/settings/user/${target.id}/sign-ins`);
            return { res, line: { action: 'user.signed-out', target: target.id } };
        },
        'PUT /settings/user/:userId/active': async () => {
            const target = await freshMember();
            const res = await as('PUT', `/settings/user/${target.id}/active`, { active: false });
            return { res, line: { action: 'user.deactivated', target: target.id } };
        },
        'PUT /settings/user/:userId/role': async () => {
            const target = await freshMember();
            const res = await as('PUT', `/settings/user/${target.id}/role`, {
                role: 'admin',
                password: 'admin-password-1',
            });
            return {
                res,
                line: {
                    action: 'user.role-changed',
                    target: target.id,
                    from: 'member',
                    to: 'admin',
                    passwordSet: true,
                },
            };
        },
        'POST /settings/s3harden': async () => {
            const harden = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValue(HARDENED);
            const res = await spied(harden, () => as('POST', '/settings/s3harden', { ...S3, noncurrentDays: 30 }));
            return { res, line: { action: 'storage.s3-hardened', bucket: S3.bucket, endpoint: S3.endpoint } };
        },
        'POST /settings/sso/providers': async () => {
            const domain = `added-${crypto.randomUUID()}.com`;
            const body = { domain, issuer: SSO_STUB_ORIGIN, clientId: 'client', clientSecret: 'client-secret' };
            const res = await as('POST', '/settings/sso/providers', body);
            const { providerId } = await res.clone().json();
            return { res, line: { action: 'sso.provider-added', providerId, domain, issuer: SSO_STUB_ORIGIN } };
        },
        'PUT /settings/sso/providers/:providerId/client-secret': async () => {
            const { providerId, domain } = await freshProvider();
            const res = await as('PUT', `/settings/sso/providers/${providerId}/client-secret`, {
                clientSecret: 'new-secret',
            });
            return { res, line: { action: 'sso.client-secret-changed', providerId, domain } };
        },
        'DELETE /settings/sso/providers/:providerId': async () => {
            const { providerId, domain } = await freshProvider();
            const res = await as('DELETE', `/settings/sso/providers/${providerId}`);
            return { res, line: { action: 'sso.provider-removed', providerId, domain } };
        },
        'POST /settings/sso/providers/:providerId/dns-record/check': async () => {
            const { providerId, domain } = await freshProvider();
            const step = await assertJson<SsoDnsStep>(
                await as('GET', `/settings/sso/providers/${providerId}/dns-record`),
            );
            const lookup = spyOn(dns.promises.Resolver.prototype, 'resolveTxt').mockResolvedValue([
                [step.record?.value ?? ''],
            ]);
            const res = await spied(lookup, () => as('POST', `/settings/sso/providers/${providerId}/dns-record/check`));
            return { res, line: { action: 'sso.domain-proven', providerId, domain } };
        },
        'PUT /team/:ownerId/settings': async () => {
            const res = await as('PUT', `/team/${teamOwnerId(teamId)}/settings`, { notifyMembers: false });
            await as('PUT', `/team/${teamOwnerId(teamId)}/settings`, { notifyMembers: true });
            return {
                res,
                line: {
                    action: 'team.settings-changed',
                    target: teamOwnerId(teamId),
                    changed: { notifyMembers: false },
                },
            };
        },
        'PUT /team/:ownerId/address': async () => {
            const address = `logged-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
            const res = await as('PUT', `/team/${teamOwnerId(teamId)}/address`, {
                address,
                mailbox: false,
                internalOnly: true,
            });
            await as('PUT', `/team/${teamOwnerId(teamId)}/address`, {
                address: null,
                mailbox: false,
                internalOnly: false,
            });
            return {
                res,
                line: {
                    action: 'team.address-changed',
                    target: teamOwnerId(teamId),
                    from: null,
                    to: address,
                    mailbox: false,
                    internalOnly: true,
                },
            };
        },
        'POST /team/:ownerId/mount': async () => {
            const res = await as('POST', `/team/${teamOwnerId(teamId)}/mount`, { name: 'Added', storageType: 'local' });
            const { id } = await res.clone().json();
            return {
                res,
                line: {
                    action: 'team.mount-added',
                    target: teamOwnerId(teamId),
                    mountId: id,
                    name: 'Added',
                    storageType: 'local',
                },
            };
        },
        'PUT /team/:ownerId/mount/:mountId': async () => {
            const mountId = await freshMount();
            const res = await as('PUT', `/team/${teamOwnerId(teamId)}/mount/${mountId}`, {
                name: 'Renamed',
                maxSizeMB: 700,
            });
            return {
                res,
                line: {
                    action: 'team.mount-changed',
                    target: teamOwnerId(teamId),
                    mountId,
                    changed: { name: 'changed', maxSizeMB: 700 },
                },
            };
        },
        'POST /team/:ownerId/mount/:mountId/s3harden': async () => {
            const mountId = await freshMount();
            const harden = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValue(HARDENED);
            const path = `/team/${teamOwnerId(teamId)}/mount/${mountId}/s3harden`;
            const res = await spied(harden, () => as('POST', path, { ...S3, noncurrentDays: 30 }));
            return {
                res,
                line: {
                    action: 'storage.s3-hardened',
                    bucket: S3.bucket,
                    endpoint: S3.endpoint,
                    target: teamOwnerId(teamId),
                    mountId,
                },
            };
        },
        'POST /team/:ownerId/avatar': async () => {
            const form = new FormData();
            form.append('file', new File([TEST_PNG_BYTES], 'team.png', { type: 'image/png' }));
            const res = await authedRequest(owner.sessionToken, `/team/${teamOwnerId(teamId)}/avatar`, {
                method: 'POST',
                body: form,
            });
            return { res, line: { action: 'team.avatar-changed', target: teamOwnerId(teamId), removed: false } };
        },
        'DELETE /team/:ownerId/avatar': async () => {
            const res = await as('DELETE', `/team/${teamOwnerId(teamId)}/avatar`);
            return { res, line: { action: 'team.avatar-changed', target: teamOwnerId(teamId), removed: true } };
        },
        'POST /admin/server-backup': async () => {
            const started = job('server-backup', 'server');
            const spy = spyOn(serverJob, 'startServerBackup').mockResolvedValue(started);
            const res = await spied(spy, () => as('POST', '/admin/server-backup', { level: 'full' }));
            return {
                res,
                line: { action: 'server.backup-started', level: 'full', reason: 'manual', jobId: started.id },
            };
        },
        'DELETE /admin/server-backup/archives/:name': async () => {
            const archive = buildServerArchiveName('manual', 'full', new Date());
            const spy = spyOn(serverArchives, 'deleteServerArchive').mockResolvedValue();
            const res = await spied(spy, () => as('DELETE', `/admin/server-backup/archives/${archive}`));
            return { res, line: { action: 'server.archive-deleted', archive } };
        },
        'POST /admin/server-backup/archives/:name/upload': async () => {
            const archive = buildServerArchiveName('manual', 'full', new Date());
            const spy = spyOn(uploadJob, 'startArchiveUpload').mockResolvedValue(job('upload', 'server'));
            const res = await spied(spy, () => as('POST', `/admin/server-backup/archives/${archive}/upload`));
            return { res, line: { action: 'server.archive-upload-started', archive } };
        },
        'POST /admin/backup/home/:ownerId': async () => {
            const started = job('backup', owner.id);
            const spy = spyOn(jobs, 'startBackupJob').mockReturnValue(started);
            const res = await spied(spy, () => as('POST', `/admin/backup/home/${owner.id}`));
            return { res, line: { action: 'home.backup-started', target: owner.id, jobId: started.id } };
        },
        'POST /admin/backup/artifacts': async () => {
            const archive = freeArtifactName(owner.id, new Date());
            const spy = spyOn(artifacts, 'landUpload').mockResolvedValue();
            const res = await spied(spy, () =>
                authedRequest(owner.sessionToken, `/admin/backup/artifacts?name=${archive}`, {
                    method: 'POST',
                    headers: { 'Content-Length': '7' },
                    body: 'archive',
                }),
            );
            return { res, line: { action: 'home.archive-uploaded', target: owner.id, archive } };
        },
        'GET /admin/backup/artifacts/:name': async () => {
            const archive = homeArchive();
            const res = await as('GET', `/admin/backup/artifacts/${archive}`);
            return { res, line: { action: 'home.archive-downloaded', target: owner.id, archive } };
        },
        'DELETE /admin/backup/artifacts/:name': async () => {
            const archive = homeArchive();
            const res = await as('DELETE', `/admin/backup/artifacts/${archive}`);
            return { res, line: { action: 'home.archive-deleted', target: owner.id, archive } };
        },
        'POST /admin/backup/artifacts/:name/restore': async () => {
            const archive = homeArchive();
            const started = job('restore', owner.id);
            const spy = spyOn(jobs, 'startBackupJob').mockReturnValue(started);
            const res = await spied(spy, () =>
                as('POST', `/admin/backup/artifacts/${archive}/restore`, { ownerId: owner.id }),
            );
            return {
                res,
                line: { action: 'home.restore-started', target: owner.id, from: archive, jobId: started.id },
            };
        },
        'DELETE /admin/backup/safety/:ownerId/:name': async () => {
            const copy = await safetyCopy();
            const spy = spyOn(safetyCopies, 'deleteSafetyCopy').mockResolvedValue();
            const res = await spied(spy, () => as('DELETE', `/admin/backup/safety/${owner.id}/${copy}`));
            return { res, line: { action: 'home.safety-copy-deleted', target: owner.id, copy } };
        },
        'POST /admin/backup/safety/:ownerId/:name/restore': async () => {
            const copy = await safetyCopy();
            const started = job('restore', owner.id);
            const spy = spyOn(jobs, 'startBackupJob').mockReturnValue(started);
            const res = await spied(spy, () => as('POST', `/admin/backup/safety/${owner.id}/${copy}/restore`));
            return { res, line: { action: 'home.restore-started', target: owner.id, from: copy, jobId: started.id } };
        },
        'PUT /waitlist/entries/:id/accept': async () => {
            const entry = await waitlistEntry();
            const res = await as('PUT', `/waitlist/entries/${entry.id}/accept`);
            return { res, line: { action: 'waitlist.accepted', entryId: entry.id, address: entry.email } };
        },
        'PUT /waitlist/entries/:id/reject': async () => {
            const entry = await waitlistEntry();
            const res = await as('PUT', `/waitlist/entries/${entry.id}/reject`);
            return { res, line: { action: 'waitlist.rejected', entryId: entry.id } };
        },
        'PUT /waitlist/entries/:id/resend': async () => {
            const entry = await waitlistEntry();
            await as('PUT', `/waitlist/entries/${entry.id}/accept`);
            const res = await as('PUT', `/waitlist/entries/${entry.id}/resend`);
            return { res, line: { action: 'waitlist.invite-resent', entryId: entry.id, address: entry.email } };
        },
        'DELETE /waitlist/entries/:id': async () => {
            const entry = await waitlistEntry();
            const res = await as('DELETE', `/waitlist/entries/${entry.id}`);
            return { res, line: { action: 'waitlist.removed', entryId: entry.id } };
        },
    };

    beforeAll(async () => {
        ctx = await getTestContext();
        owner = ctx.alice.user;
        stub = startLoginSystem();
        orgId = getServerConfig()?.orgId ?? '';
        await getHome(owner.id);
        await as('POST', '/auth/organization/set-active', { organizationId: orgId });
        teamId = await createTeam(ctx, orgId, 'Logged Team');
        await addTeamMount(ctx, teamId, 'First');
        await as('PUT', '/settings/server', { onboarding: { waitlist: { enabled: true } } });
    });

    afterAll(() => stub.stop(true));

    test('every state-changing route is either logged or not logged with a reason', () => {
        // Every router that calls requireAdmin, requireOwner or requireTeamAdmin belongs in this list, beside the
        // setup's and the control socket's.
        const routers = [
            settingsRouter,
            ssoProvidersRouter,
            teamRouter,
            serverBackupRouter,
            backupRouter,
            waitlistRouter,
            setupRouter,
            controlRouter,
        ];
        const changing = routers
            .flatMap((router) => router.routes.map((route) => `${route.method} ${route.path}`))
            .filter((key) => !MOUNTED.has(key) && (!key.startsWith('GET ') || LOGGED_READS.has(key)));
        const unsorted = changing.filter(
            (key) => !(key in LOGGED) && !(key in LOGGED_ELSEWHERE) && !(key in NOT_LOGGED),
        );
        expect(unsorted).toEqual([]);
        expect(
            Object.keys({ ...LOGGED, ...LOGGED_ELSEWHERE, ...NOT_LOGGED }).filter((key) => !changing.includes(key)),
        ).toEqual([]);
    });

    test.each(Object.keys(LOGGED))('%s writes one line with its actor, target and change', async (key) => {
        const before = securityLogLines().length;
        const { res, line } = await (LOGGED[key] ?? (() => Promise.reject(new Error(key))))();
        expect(res.status).toBeLessThan(300);
        const written = securityLogLinesSince(before, { kind: 'admin', action: line['action'] });
        expect(written[0]).toEqual({ at: expect.any(String), kind: 'admin', by: owner.id, ...line });
    });

    test("a refused call, such as a member's or a 403, writes nothing", async () => {
        const target = await freshMember();
        const before = securityLogLines().length;
        expect((await call(ctx.bob.user, 'DELETE', `/settings/user/${target.id}`)).status).toBe(403);
        expect((await call(ctx.bob.user, 'PUT', '/settings/server', { guests: { inactivityDays: 9 } })).status).toBe(
            403,
        );
        expect(
            (await as('PUT', `/settings/user/${target.id}/role`, { role: 'member', password: 'not-allowed-1' })).status,
        ).toBe(400);
        expect(securityLogLinesSince(before, { kind: 'admin' })).toEqual([]);
    });

    test('an SSO mark whose member cannot be read fails before it marks anyone', async () => {
        const target = await freshMember();
        const read = userModule.getUserById;
        const failing = spyOn(userModule, 'getUserById').mockImplementation(async (id) => {
            if (id === target.id) throw new Error('read failed');
            return read(id);
        });
        const allowed = spyOn(members, 'allowSso').mockImplementation(() => {});
        try {
            const res = await as('PUT', '/settings/users/sso-mark', { userIds: [target.id] });
            expect({ status: res.status, marked: allowed.mock.calls.length }).toEqual({ status: 500, marked: 0 });
        } finally {
            failing.mockRestore();
            allowed.mockRestore();
        }
    });

    test("a settings save lists only what changed and never a secret's value", async () => {
        const check = spyOn(s3Storage, 'checkS3Connection').mockResolvedValue({ ok: true, message: 'ok' });
        const openSignup = !getServerSettings().guests.openSignup;
        const before = securityLogLines().length;
        const res = await spied(check, () =>
            as('PUT', '/settings/server', {
                guests: { openSignup },
                defaults: { mount: { s3Config: { ...S3, secretAccessKey: 'saved-secret-value' } } },
                onboarding: { welcomeMail: { subject: 'Private subject line' } },
            }),
        );
        expect(res.status).toBe(200);
        const [line] = securityLogLinesSince(before, { action: 'settings.changed' });
        expect(line?.['changed']).toMatchObject({
            'guests.openSignup': openSignup,
            'defaults.mount.s3Config.secretAccessKey': 'changed',
            'onboarding.welcomeMail.subject': 'changed',
        });
        expect(Object.keys(Object(line?.['changed']))).not.toContain('guests.inactivityDays');
        expect(securityLogText()).not.toContain('saved-secret-value');
        expect(securityLogText()).not.toContain('Private subject line');
        await as('PUT', '/settings/server', { guests: { openSignup: !openSignup } });
    });

    test('an archive whose owner id is no reference is uploaded, downloaded and deleted, logged without a target', async () => {
        const archive = 'home-legacy-20260101-000000.tar.zst';
        const { artifactPath } = artifacts.resolveArtifact(archive);
        mkdirSync(dirname(artifactPath), { recursive: true });
        writeFileSync(artifactPath, 'archive');
        const before = securityLogLines().length;
        const landed = spyOn(artifacts, 'landUpload').mockResolvedValue();
        const uploaded = await spied(landed, () =>
            authedRequest(owner.sessionToken, `/admin/backup/artifacts?name=${archive}`, {
                method: 'POST',
                headers: { 'Content-Length': '7' },
                body: 'archive',
            }),
        );
        expect(uploaded.status).toBe(200);
        expect((await as('GET', `/admin/backup/artifacts/${archive}`)).status).toBe(200);
        expect((await as('DELETE', `/admin/backup/artifacts/${archive}`)).status).toBe(200);
        expect(existsSync(artifactPath)).toBe(false);
        const by = owner.id;
        expect(securityLogLinesSince(before, { archive })).toEqual([
            { at: expect.any(String), kind: 'admin', by, action: 'home.archive-uploaded', archive },
            { at: expect.any(String), kind: 'admin', by, action: 'home.archive-downloaded', archive },
            { at: expect.any(String), kind: 'admin', by, action: 'home.archive-deleted', archive },
        ]);
    });

    test('reactivating an account writes user.reactivated', async () => {
        const target = await freshMember();
        await as('PUT', `/settings/user/${target.id}/active`, { active: false });
        const before = securityLogLines().length;
        expect((await as('PUT', `/settings/user/${target.id}/active`, { active: true })).status).toBe(200);
        expect(securityLogLinesSince(before, { kind: 'admin', target: target.id })).toEqual([
            { at: expect.any(String), kind: 'admin', by: owner.id, action: 'user.reactivated', target: target.id },
        ]);
    });

    test("a deleted user's line keeps their reference", async () => {
        const guest = await createTestGuest('Deleted Guest');
        const before = securityLogLines().length;
        expect((await as('DELETE', `/settings/user/${guest.id}`)).status).toBe(200);
        expect(securityLogLinesSince(before, { target: guest.email })).toEqual([
            expect.objectContaining({ action: 'user.deleted' }),
        ]);
    });

    test("setting, changing and clearing a team's address writes team.address-changed with from and to, and saving the same address writes nothing", async () => {
        const path = `/team/${teamOwnerId(teamId)}/address`;
        const first = `first-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        const second = `second-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        const before = securityLogLines().length;
        await as('PUT', path, { address: first, mailbox: false, internalOnly: false });
        await as('PUT', path, { address: second, mailbox: false, internalOnly: false });
        await as('PUT', path, { address: second, mailbox: false, internalOnly: false });
        await as('PUT', path, { address: null, mailbox: false, internalOnly: false });
        const lines = securityLogLinesSince(before, { action: 'team.address-changed', target: teamOwnerId(teamId) });
        expect(lines.map((row) => [row['from'], row['to']])).toEqual([
            [null, first],
            [first, second],
            [second, null],
        ]);
    });

    test("turning a team's mailbox on and off is logged each time, with its address as it was", async () => {
        const path = `/team/${teamOwnerId(teamId)}/address`;
        const address = `mailbox-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        await as('PUT', path, { address, mailbox: false, internalOnly: false });
        const before = securityLogLines().length;
        await as('PUT', path, { address, mailbox: true, internalOnly: false });
        await as('PUT', path, { address, mailbox: true, internalOnly: false });
        await as('PUT', path, { address, mailbox: false, internalOnly: false });
        const lines = securityLogLinesSince(before, { action: 'team.address-changed', target: teamOwnerId(teamId) });
        expect(lines.map((row) => [row['from'], row['to'], row['mailbox']])).toEqual([
            [address, address, true],
            [address, address, false],
        ]);
        await as('PUT', path, { address: null, mailbox: false, internalOnly: false });
    });

    test("a save of a team's extra addresses names what it added and removed, and a save of nothing writes nothing", async () => {
        const path = `/team/${teamOwnerId(teamId)}/address`;
        const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        const [main, press, contact] = [fresh('main'), fresh('press'), fresh('contact')];
        const save = (address: string | null, aliases?: { add?: string[]; remove?: string[] }) =>
            as('PUT', path, { address, mailbox: false, internalOnly: false, aliases });
        await save(main, { add: [contact] });
        const before = securityLogLines().length;
        await save(main, { add: [press, contact], remove: [contact] });
        await save(main, { add: [press], remove: [contact] });
        await save(null);
        const lines = securityLogLinesSince(before, { action: 'team.address-changed', target: teamOwnerId(teamId) });
        expect(lines.map((row) => [row['from'], row['to'], row['added'], row['removed']])).toEqual([
            [main, main, [press], [contact]],
            [main, null, undefined, [press]],
        ]);
    });

    test("setting a team's address with extra addresses names them, and a change of the address alone names none", async () => {
        const path = `/team/${teamOwnerId(teamId)}/address`;
        const fresh = (name: string) => `${name}-${crypto.randomUUID().slice(0, 8)}@${getMailDomain()}`;
        const [first, second, extra] = [fresh('first'), fresh('second'), fresh('extra')];
        const before = securityLogLines().length;
        await as('PUT', path, { address: first, mailbox: false, internalOnly: false, aliases: { add: [extra] } });
        await as('PUT', path, { address: second, mailbox: false, internalOnly: false });
        await as('PUT', path, { address: null, mailbox: false, internalOnly: false });
        const lines = securityLogLinesSince(before, { action: 'team.address-changed', target: teamOwnerId(teamId) });
        expect(lines).toEqual([
            expect.objectContaining({ from: null, to: first, added: [extra] }),
            expect.not.objectContaining({ added: expect.anything() }),
            expect.objectContaining({ from: second, to: null, removed: [extra] }),
        ]);
        expect(lines[1]).not.toHaveProperty('removed');
    });

    test('a harden that changed nothing on the bucket writes nothing', async () => {
        const mountId = await freshMount();
        const harden = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValue({
            ok: false,
            message: 'denied',
            applied: { versioning: false, lifecycle: false },
            reason: 'access-denied',
        });
        const before = securityLogLines().length;
        await spied(harden, () =>
            as('POST', `/team/${teamOwnerId(teamId)}/mount/${mountId}/s3harden`, { ...S3, noncurrentDays: 30 }),
        );
        expect(securityLogLinesSince(before, { kind: 'admin' })).toEqual([]);
    });

    test('settingChanges gives booleans, numbers and null as values and a string only as changed', () => {
        const before = { a: { on: false, size: 1, name: 'old', gone: 5, list: [1] }, same: 'x' };
        const after = { a: { on: true, size: 2, name: 'new', gone: undefined, list: [1, 2] }, same: 'x' };
        expect(settingChanges(before, after)).toEqual({
            'a.on': true,
            'a.size': 2,
            'a.name': 'changed',
            'a.gone': null,
            'a.list': 'changed',
        });
        expect(settingChanges(before, before)).toEqual({});
    });

    test('settingChanges lists a group set whole or cleared whole leaf by leaf', () => {
        const s3 = { bucket: 'b', secretAccessKey: 'k', forcePathStyle: true };
        expect(settingChanges({}, { s3 })).toEqual({
            's3.bucket': 'changed',
            's3.secretAccessKey': 'changed',
            's3.forcePathStyle': true,
        });
        expect(settingChanges({ s3 }, {})).toEqual({
            's3.bucket': null,
            's3.secretAccessKey': null,
            's3.forcePathStyle': null,
        });
    });

    test('never caps an admin line', () => {
        const day = '2031-02-02';
        setSystemTime(new Date(`${day}T12:00:00Z`));
        try {
            for (let i = 0; i < UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10; i++) {
                writeSecurityLog({
                    kind: 'admin',
                    by: testRef(owner.id),
                    action: 'waitlist.removed',
                    entryId: String(i),
                });
            }
        } finally {
            setSystemTime();
        }
        expect(securityLogLines(day)).toHaveLength(UNKNOWN_ADDRESS_FAILURES_PER_DAY + 10);
    });

    describe('better-auth', () => {
        // Every better-auth path a browser reaches that is not logged, with why. disabledPaths are closed already.
        const NOT_LOGGED_PATHS: Record<string, string> = {
            '/two-factor/enable': 'stores an unverified secret; 2FA turns on at verify-totp',
            '/two-factor/get-totp-uri': 'a read',
            '/two-factor/send-otp': 'codes by mail are not configured',
            '/two-factor/verify-otp': 'codes by mail are not configured',
            '/sign-out': "the session's own housekeeping",
            '/get-session': 'a read',
            '/list-sessions': 'a read',
            '/list-accounts': 'a read',
            '/account-info': 'a read',
            '/update-session': "the session's own housekeeping",
            '/refresh-token': "the session's own housekeeping",
            '/get-access-token': "the session's own housekeeping",
            '/ok': 'a read',
            '/error': 'a page',
            '/revoke-session': 'own session sign-outs: a later candidate',
            '/revoke-sessions': 'own session sign-outs: a later candidate',
            '/revoke-other-sessions': 'own session sign-outs: a later candidate',
            '/update-user': 'a name or a photo, not in the rulings',
            '/verify-password': 'a check that changes nothing',
            '/change-email': 'refused: an address cannot change',
            '/delete-user': 'not configured, so refused',
            '/delete-user/callback': 'not configured, so refused',
            '/request-password-reset': 'not configured, so refused',
            '/reset-password': 'not configured, so refused',
            '/reset-password/:token': 'not configured, so refused',
            '/send-verification-email': 'not configured, so refused',
            '/verify-email': 'not configured, so refused',
            '/sign-in/social': 'no social provider is configured',
            '/link-social': 'no social provider is configured',
            '/callback/:id': 'no social provider is configured',
            '/sign-in/sso': 'only the start; the callback carries the outcome',
            '/sign-up/email': 'closed over HTTP',
            '/api-key/list': 'a read',
            '/api-key/get': 'a read',
            '/organization/set-active': "the session's active org",
            '/organization/get-active-member-role': 'a read',
            '/organization/list-members': 'a read',
            '/organization/list-teams': 'a read',
            '/sso/callback': 'closed over HTTP: only the per-provider callback is open',
            '/sso/delete-provider': 'closed over HTTP: the owner routes log it',
            '/sso/get-provider': 'closed over HTTP',
            '/sso/providers': 'closed over HTTP',
            '/sso/register': 'closed over HTTP: the owner routes log it',
            '/sso/request-domain-verification': 'closed over HTTP',
            '/sso/saml2/logout/:providerId': 'closed over HTTP',
            '/sso/saml2/sp/acs/:providerId': 'closed over HTTP',
            '/sso/saml2/sp/metadata': 'closed over HTTP',
            '/sso/saml2/sp/slo/:providerId': 'closed over HTTP',
            '/sso/update-provider': 'closed over HTTP: the owner routes log it',
            '/sso/verify-domain': 'closed over HTTP: the owner routes log it',
        };

        const teamPath = (path: string, body: object) => as('POST', `/auth/organization/${path}`, body);

        test('every path a browser reaches is either logged or not logged with a reason', () => {
            const disabled = new Set(auth.options.disabledPaths);
            const reached = Object.values(auth.api)
                .flatMap((endpoint) => ('path' in endpoint && typeof endpoint.path === 'string' ? [endpoint.path] : []))
                .filter((path) => !disabled.has(path));
            expect(reached.filter((path) => !LOGGED_PATHS.has(path) && !(path in NOT_LOGGED_PATHS))).toEqual([]);
            expect(Object.keys(NOT_LOGGED_PATHS).filter((path) => !reached.includes(path))).toEqual([]);
        });

        test('a team created, renamed, removed and its members changed through better-auth write team lines', async () => {
            const member = await freshMember();
            const before = securityLogLines().length;
            const created = await assertJson<{ id: string }>(await teamPath('create-team', { name: 'Audited' }));
            const target = teamOwnerId(created.id);
            await teamPath('update-team', { teamId: created.id, data: { name: 'Audited Too' } });
            await teamPath('add-team-member', { teamId: created.id, userId: member.id });
            await teamPath('remove-team-member', { teamId: created.id, userId: member.id });
            expect((await teamPath('remove-team', { teamId: created.id })).status).toBe(200);
            const by = owner.id;
            expect(securityLogLinesSince(before, { kind: 'admin', target })).toEqual([
                { at: expect.any(String), kind: 'admin', by, action: 'team.created', target, name: 'Audited' },
                { at: expect.any(String), kind: 'admin', by, action: 'team.renamed', target, name: 'Audited Too' },
                { at: expect.any(String), kind: 'admin', by, action: 'team.member-added', target, member: member.id },
                { at: expect.any(String), kind: 'admin', by, action: 'team.member-removed', target, member: member.id },
                { at: expect.any(String), kind: 'admin', by, action: 'team.removed', target },
            ]);
        });

        test('an update that sets no name writes no team.renamed line', async () => {
            const created = await assertJson<{ id: string }>(await teamPath('create-team', { name: 'Unrenamed' }));
            const target = teamOwnerId(created.id);
            const before = securityLogLines().length;
            expect((await teamPath('update-team', { teamId: created.id, data: {} })).status).toBe(200);
            expect(securityLogLinesSince(before, { target })).toEqual([]);
            await teamPath('remove-team', { teamId: created.id });
        });

        test('a team change through auth.api on the server writes no line', async () => {
            const before = securityLogLines().length;
            const headers = new Headers({ cookie: `better-auth.session_token=${owner.sessionToken}` });
            const created = await auth.api.createTeam({ body: { name: 'Quiet' }, headers });
            await auth.api.removeTeam({ body: { teamId: created.id }, headers });
            expect(securityLogLinesSince(before, { kind: 'admin' })).toEqual([]);
        });
    });
});
