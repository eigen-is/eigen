import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { BRAND_NAME_MAX_LENGTH, DEFAULT_APPEARANCE } from '@workspace/lib/constants/appearance';
import { UPLOAD_CAP_MAX_MB } from '@workspace/lib/constants/mount';
import type { AdminUserRow } from '@workspace/lib/types/admin';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { S3Config } from '@workspace/lib/types/mount';
import type { Reference } from '@workspace/lib/types/owner';
import { teamOwnerId } from '@workspace/lib/types/owner';
import type { PublicConfig } from '@workspace/lib/types/public';
import type {
    HomeSizeResponse,
    MountSettings,
    MountSettingsView,
    S3CheckResult,
    S3HardenResult,
    ServerSettings,
    ServerSettingsView,
    TeamSettings,
    UserSettings,
} from '@workspace/lib/types/settings';
import { eq, inArray } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { session, ssoProvider, user } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import { ensureAuthSchemaColumns } from '../../lib/auth/auth-schema-columns';
import { getServerDataPath, getUserHomePath, SERVER_DATABASES } from '../../lib/config/paths';
import { getPublicConfig, getServerConfig } from '../../lib/config/server-config';
import { getServerSettings, updateServerSettings } from '../../lib/config/server-settings';
import { atHome, getTeamHome } from '../../lib/home/get-home';
import { sizeUserHome } from '../../lib/home/home-jobs';
import * as s3Storage from '../../lib/storage/s3-storage';
import type { TestContext, TestUser } from '../setup';
import {
    addMember,
    assertJson,
    authedRequest,
    createTeam,
    driveGet,
    driveUpload,
    freshUser,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

// A new mount answers with its id. A list or an update answers with the settings alone.
type AddedMount = { id: string } & MountSettingsView;

describe('Server Settings', () => {
    let ctx: TestContext;
    let before: Pick<ServerSettings, 'quotas' | 'defaults'>;

    beforeAll(async () => {
        ctx = await getTestContext();
        const { quotas, defaults } = getServerSettings();
        before = structuredClone({ quotas, defaults });
    });

    // The server settings are the whole worker's.
    afterAll(async () => {
        await updateServerSettings(before);
    });

    test('admin can read server settings', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
        const data = await assertJson<ServerSettingsView>(res);
        expect(data.quotas).toEqual(getServerSettings().quotas);
        expect(data.defaults.mount.storageType).toBe(getServerSettings().defaults.mount.storageType);
    });

    test('non-admin cannot read server settings', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, '/settings/server');
        expect(res.status).toBe(403);
    });

    test('admin can update quotas', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ quotas: { maxUploadSizeMB: 50 } }),
        });
        const data = await assertJson<ServerSettingsView>(res);
        expect(data.quotas).toEqual({ ...before.quotas, maxUploadSizeMB: 50 });
    });

    test('admin can update default storage type', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ defaults: { mount: { storageType: 'local-fullnames' } } }),
        });
        const data = await assertJson<ServerSettingsView>(res);
        expect(data.defaults.mount.storageType).toBe('local-fullnames');
    });

    const putQuotas = (quotas: Partial<ServerSettings['quotas']>) =>
        authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ quotas }),
        });

    // The server refuses any request body over 1 GiB, so a cap at or above it promises an upload it cannot take.
    test('the upload cap stops below the largest request the server accepts', async () => {
        expect((await putQuotas({ maxUploadSizeMB: 1024 })).status).toBe(422);
        const data = await assertJson<ServerSettingsView>(await putQuotas({ maxUploadSizeMB: UPLOAD_CAP_MAX_MB }));
        expect(data.quotas.maxUploadSizeMB).toBe(UPLOAD_CAP_MAX_MB);
    });

    // 0 is the mount's "never purge"; the route must let the owner choose it.
    test('a trash retention of 0 days is accepted', async () => {
        const data = await assertJson<ServerSettingsView>(await putQuotas({ trashRetentionDays: 0 }));
        expect(data.quotas.trashRetentionDays).toBe(0);
        expect((await putQuotas({ trashRetentionDays: 30 })).status).toBe(200);
    });

    test('non-admin cannot update server settings', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ quotas: { maxUploadSizeMB: 99 } }),
        });
        expect(res.status).toBe(403);
    });
});

describe('landing links', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // The server settings are the whole worker's.
    afterAll(async () => {
        await updateServerSettings({ landing: { links: [] } });
    });

    test('admin can set and read back landing links', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ landing: { links: [{ title: 'Docs', url: 'https://docs.eigen.is' }] } }),
        });
        expect(res.status).toBe(200);
        const settings = await assertJson<ServerSettingsView>(
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server'),
        );
        expect(settings.landing.links).toEqual([{ title: 'Docs', url: 'https://docs.eigen.is' }]);
    });

    test('rejects non-http(s) urls', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ landing: { links: [{ title: 'Evil', url: 'javascript:alert(1)' }] } }),
        });
        expect(res.status).toBe(422);
    });

    test('rejects empty title', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ landing: { links: [{ title: '', url: 'https://ok.example' }] } }),
        });
        expect(res.status).toBe(422);
    });
});

describe('appearance', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // The server settings are the whole worker's.
    afterEach(async () => {
        await updateServerSettings({ appearance: DEFAULT_APPEARANCE });
    });

    const putAppearance = (appearance: object, token = ctx.alice.user.sessionToken) =>
        authedRequest(token, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ appearance }),
        });
    const visit = (path: string, headers: Record<string, string> = {}) =>
        ctx.app.handle(new Request(`http://localhost${path}`, { headers }));
    const look = async (query = '') => (await visit(`/p/look.css${query}`)).text();

    test('a visitor without a login gets the look the owner saved, and null puts a size back', async () => {
        expect(await look()).toBe('');
        const css = '.app-topbar { color: red; }';
        expect((await putAppearance({ name: 'acme', css, radius: 12, phone: { gutterX: 10 } })).status).toBe(200);

        const answer = await visit('/p/look.css');
        expect(answer.headers.get('Content-Type')).toStartWith('text/css');
        const saved = await answer.text();
        for (const rule of ['--radius: 12px', '--app-gutter-x: 10px', 'content: "acme"', css]) {
            expect(saved).toContain(rule);
        }
        const config = await assertJson<PublicConfig>(await visit('/p/config'));
        expect(config.brandName).toBe('acme');

        expect((await putAppearance({ radius: null, phone: { gutterX: null } })).status).toBe(200);
        expect(await look()).not.toMatch(/--radius|--app-gutter-x/);
    });

    test("Admin's look leaves out the owner's CSS, which could hide the page that undoes it", async () => {
        const css = 'body { display: none; }';
        expect((await putAppearance({ css, radius: 12 })).status).toBe(200);
        expect(await look()).toContain(css);
        const admin = await look('?custom=off');
        expect(admin).toContain('--radius: 12px');
        expect(admin).not.toContain(css);
    });

    test('a browser that has the look gets a 304 until the owner changes it', async () => {
        const etag = (await visit('/p/look.css')).headers.get('ETag') ?? '';
        expect((await visit('/p/look.css', { 'If-None-Match': etag })).status).toBe(304);
        expect((await putAppearance({ radius: 3 })).status).toBe(200);
        expect((await visit('/p/look.css', { 'If-None-Match': etag })).status).toBe(200);
    });

    test('the logo is served as the file it was, and the script in an SVG never runs', async () => {
        const saveLogo = (type: string, bytes: Uint8Array) =>
            putAppearance({ logo: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` });
        expect((await visit('/p/logo')).status).toBe(404);

        expect((await saveLogo('image/png', TEST_PNG_BYTES)).status).toBe(200);
        const png = await visit('/p/logo');
        expect(png.headers.get('Content-Type')).toBe('image/png');
        expect(new Uint8Array(await png.arrayBuffer())).toEqual(TEST_PNG_BYTES);

        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
        expect((await saveLogo('image/svg+xml', svg)).status).toBe(200);
        expect((await visit('/p/logo')).headers.get('Content-Security-Policy')).toContain('sandbox');
    });

    test.each([
        ['a color that is more than a color', { accentColor: '#7f22fe; }' }],
        ['a logo that is no picture', { logo: 'data:text/html;base64,AAAA' }],
        ['a logo from another site', { logo: 'https://example.com/logo.png' }],
        ['a gutter wider than a phone', { phone: { gutterX: 500 } }],
        ['a name longer than the top bar', { name: 'a'.repeat(BRAND_NAME_MAX_LENGTH + 1) }],
    ])('refuses %s', async (_what, appearance) => {
        const before = getServerSettings().appearance;
        expect((await putAppearance(appearance)).status).toBe(422);
        expect(getServerSettings().appearance).toEqual(before);
    });

    test('a member cannot change the look', async () => {
        expect((await putAppearance({ name: 'bob' }, ctx.bob.user.sessionToken)).status).toBe(403);
        expect(getServerSettings().appearance.name).not.toBe('bob');
    });
});

describe('Quota Enforcement', () => {
    let ctx: TestContext;
    let aliceMountId: string;
    let aliceRootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const mountsRes = await authedRequest(ctx.alice.user.sessionToken, `/drive/${ctx.alice.user.id}/mounts`);
        const mountList = await assertJson<{ id: string }[]>(mountsRes);
        aliceMountId = mountList[0]?.id || 'default';
        const rootRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/root`,
        );
        const root = await assertJson<DrivePath>(rootRes);
        aliceRootId = root.id;
    });

    test('upload within quota succeeds', async () => {
        const file = new File(['small content'], 'quota-test.txt', { type: 'text/plain' });
        const formData = new FormData();
        formData.append('file', file);
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${aliceRootId}`,
            { method: 'POST', body: formData },
        );
        expect(res.status).toBe(200);
    });

    test('upload exceeding max upload size returns 413', async () => {
        const { maxUploadSizeMB } = getServerSettings().quotas;
        await updateServerSettings({ quotas: { maxUploadSizeMB: 1 } });
        try {
            const formData = new FormData();
            formData.append('file', new File(['x'.repeat(2 * 1024 * 1024)], 'big.txt', { type: 'text/plain' }));
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${aliceMountId}/file/${aliceRootId}`,
                { method: 'POST', body: formData },
            );
            expect(res.status).toBe(413);
        } finally {
            await updateServerSettings({ quotas: { maxUploadSizeMB } });
        }
    });
});

describe('Team Mount Management', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // An S3 config a local mount keeps beside its own storage, so no connection check stands in the way.
    const s3Config = {
        endpoint: 'https://s3.example.com',
        bucket: 'eigen-test',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'secret-example',
    };
    const s3View = {
        endpoint: s3Config.endpoint,
        bucket: s3Config.bucket,
        prefix: '',
        accessKeyId: s3Config.accessKeyId,
        secretSaved: true,
    };

    // A team of this test's own.
    async function newTeam(): Promise<{ teamId: string; owner: Reference }> {
        const teamId = await createTeam(ctx, getPublicConfig().orgId, `Settings ${crypto.randomUUID()}`);
        return { teamId, owner: teamOwnerId(teamId) };
    }

    function teamCall(
        owner: Reference,
        path: string,
        method = 'GET',
        body?: object,
        token = ctx.alice.user.sessionToken,
    ) {
        return authedRequest(token, `/team/${owner}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: body && JSON.stringify(body),
        });
    }

    async function addMount(owner: Reference, body: object): Promise<AddedMount> {
        return assertJson<AddedMount>(await teamCall(owner, '/mount', 'POST', body));
    }

    async function listMounts(owner: Reference): Promise<Record<string, MountSettingsView>> {
        return assertJson<Record<string, MountSettingsView>>(await teamCall(owner, '/mounts'));
    }

    async function storedMount(owner: Reference, id: string): Promise<MountSettings | undefined> {
        return (await getTeamHome(owner)).settings.get().mounts?.[id];
    }

    // The two mounts the tests of several mounts start from.
    async function twoMounts(owner: Reference): Promise<{ shared: AddedMount; archives: AddedMount }> {
        const shared = await addMount(owner, { name: 'Shared Files', maxSizeMB: 200 });
        const archives = await addMount(owner, { name: 'Archives', storageType: 'local-key', maxSizeMB: 100 });
        return { shared, archives };
    }

    test('team starts with no mounts', async () => {
        expect(await listMounts((await newTeam()).owner)).toEqual({});
    });

    test('admin can add a mount', async () => {
        const { owner } = await newTeam();
        const mount = await addMount(owner, { name: 'Shared Files', maxSizeMB: 200 });
        expect(mount.name).toBe('Shared Files');
        expect(mount.maxSizeMB).toBe(200);
        expect(mount.enabled).toBe(true);
        expect(Object.keys(await listMounts(owner))).toEqual([mount.id]);
    });

    test('admin can disable a mount', async () => {
        const { owner } = await newTeam();
        const mount = await addMount(owner, { name: 'Shared Files', maxSizeMB: 200 });
        const updated = await assertJson<MountSettings>(
            await teamCall(owner, `/mount/${mount.id}`, 'PUT', { enabled: false }),
        );
        expect(updated.enabled).toBe(false);
    });

    test('admin can update memberOverrides', async () => {
        const { owner } = await newTeam();
        expect((await teamCall(owner, '/settings', 'PUT', { memberOverrides: { homeDataMaxMB: 200 } })).status).toBe(
            200,
        );
        const settings = await assertJson<TeamSettings>(await teamCall(owner, '/settings'));
        expect(settings.memberOverrides?.homeDataMaxMB).toBe(200);
    });

    test('clearing memberOverride sets to null', async () => {
        const { owner } = await newTeam();
        await teamCall(owner, '/settings', 'PUT', { memberOverrides: { homeDataMaxMB: 200 } });
        expect((await teamCall(owner, '/settings', 'PUT', { memberOverrides: { homeDataMaxMB: null } })).status).toBe(
            200,
        );
        const settings = await assertJson<TeamSettings>(await teamCall(owner, '/settings'));
        expect(settings.memberOverrides?.homeDataMaxMB).toBeUndefined();
    });

    test('admin can add a second mount', async () => {
        const { archives } = await twoMounts((await newTeam()).owner);
        expect(archives.name).toBe('Archives');
        expect(archives.storageType).toBe('local-key');
        expect(archives.maxSizeMB).toBe(100);
    });

    test('mounts list shows both mounts', async () => {
        const { owner } = await newTeam();
        await twoMounts(owner);
        const names = Object.values(await listMounts(owner)).map((m) => m.name);
        expect(names.toSorted()).toEqual(['Archives', 'Shared Files']);
    });

    test('disabling one mount does not affect the other', async () => {
        const { owner } = await newTeam();
        const { shared, archives } = await twoMounts(owner);
        expect((await teamCall(owner, `/mount/${archives.id}`, 'PUT', { enabled: false })).status).toBe(200);

        const after = await listMounts(owner);
        expect(after[archives.id]?.enabled).toBe(false);
        expect(after[shared.id]?.enabled).toBe(true);
    });

    test('admin can update specific mount among multiple', async () => {
        const { owner } = await newTeam();
        const { shared, archives } = await twoMounts(owner);
        const updated = await assertJson<MountSettings>(
            await teamCall(owner, `/mount/${archives.id}`, 'PUT', { maxSizeMB: 250, name: 'Archives (Expanded)' }),
        );
        expect(updated.maxSizeMB).toBe(250);
        expect(updated.name).toBe('Archives (Expanded)');
        expect(updated.storageType).toBe('local-key');
        expect((await listMounts(owner))[shared.id]).toMatchObject({ name: 'Shared Files', maxSizeMB: 200 });
    });

    test('a team S3 mount refuses a prefix holding a control character', async () => {
        const { owner } = await newTeam();
        const withPrefix = { ...s3Config, prefix: 'data\u0000' };
        const add = await teamCall(owner, '/mount', 'POST', {
            name: 'S3 Files',
            storageType: 's3',
            s3Config: withPrefix,
        });
        expect(add.status).toBe(422);

        const update = await teamCall(owner, '/mount/any', 'PUT', { s3Config: withPrefix });
        expect(update.status).toBe(422);
    });

    test('a team S3 mount takes the S3 config every S3 route takes: no blank field, the prefix optional', async () => {
        const { owner } = await newTeam();
        for (const blank of ['endpoint', 'bucket', 'accessKeyId']) {
            const body = {
                name: 'S3 Files',
                storageType: 's3',
                s3Config: { ...s3Config, prefix: 'data', [blank]: '' },
            };
            expect((await teamCall(owner, '/mount', 'POST', body)).status).toBe(422);
            expect((await teamCall(owner, '/mount/any', 'PUT', body)).status).toBe(422);
        }

        // Past validation, so the missing mount answers.
        expect((await teamCall(owner, '/mount/any', 'PUT', { s3Config })).status).toBe(404);
    });

    test('a new team S3 mount needs its secret: there is no saved one to keep', async () => {
        const add = await teamCall((await newTeam()).owner, '/mount', 'POST', {
            name: 'S3 Files',
            storageType: 's3',
            s3Config: { endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'id', secretAccessKey: '' },
        });
        expect(add.status).toBe(400);
    });

    test('a mount update without an S3 config keeps the saved one', async () => {
        const { owner } = await newTeam();
        const added = await addMount(owner, { name: 'Keeps S3', storageType: 'local-key', s3Config });
        expect(added.s3Config).toEqual(s3View);

        const update = await teamCall(owner, `/mount/${added.id}`, 'PUT', { enabled: false });
        expect((await assertJson<MountSettingsView>(update)).s3Config).toEqual(s3View);
        expect((await storedMount(owner, added.id))?.s3Config?.secretAccessKey).toBe('secret-example');
    });

    test('a blank secret keeps the stored one for the same key, endpoint, bucket and prefix, and is refused for another', async () => {
        const { owner } = await newTeam();
        const { id } = await addMount(owner, { name: 'Keeps S3', storageType: 'local-key', s3Config });
        const put = (config: S3Config) => teamCall(owner, `/mount/${id}`, 'PUT', { s3Config: config });
        const same = { ...s3Config, prefix: '', secretAccessKey: '', region: 'eu-west-1' };

        expect((await put(same)).status).toBe(200);
        expect((await storedMount(owner, id))?.s3Config).toEqual({ ...same, secretAccessKey: 'secret-example' });
        for (const moved of [{ bucket: 'elsewhere' }, { prefix: 'moved' }]) {
            expect((await put({ ...same, ...moved })).status).toBe(400);
        }
        expect((await storedMount(owner, id))?.s3Config).toEqual({ ...same, secretAccessKey: 'secret-example' });
    });

    test('a mount added without a storage type takes the server default', async () => {
        const { owner } = await newTeam();
        const before = getServerSettings().defaults.mount.storageType;
        await updateServerSettings({ defaults: { mount: { storageType: 'local-id' } } });
        try {
            expect((await addMount(owner, { name: 'Server default' })).storageType).toBe('local-key');
        } finally {
            await updateServerSettings({ defaults: { mount: { storageType: before } } });
        }
    });

    describe("a saved team mount's test and harden", () => {
        const post = (owner: Reference, mountId: string, action: 's3check' | 's3harden', body: object) =>
            teamCall(owner, `/mount/${mountId}/${action}`, 'POST', { ...body, noncurrentDays: 30 });
        let check: ReturnType<typeof spyOn<typeof s3Storage, 'checkS3Connection'>>;
        let harden: ReturnType<typeof spyOn<typeof s3Storage, 'hardenS3Bucket'>>;

        beforeAll(() => {
            check = spyOn(s3Storage, 'checkS3Connection').mockResolvedValue({ ok: true, message: 'ok' });
            harden = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValue({
                ok: true,
                message: 'ok',
                applied: { versioning: true, lifecycle: true },
            });
        });

        afterAll(() => {
            check.mockRestore();
            harden.mockRestore();
        });

        test("take the mount's secret from the server", async () => {
            const { owner } = await newTeam();
            const { id } = await addMount(owner, { name: 'Keeps S3', storageType: 'local-key', s3Config });
            const stored = present((await storedMount(owner, id))?.s3Config, 'the stored config');
            const blank = { ...stored, secretAccessKey: '' };

            expect((await post(owner, id, 's3check', blank)).status).toBe(200);
            expect(check.mock.calls.at(-1)?.[0]).toEqual(stored);
            expect((await post(owner, id, 's3harden', blank)).status).toBe(200);
            expect(harden.mock.calls.at(-1)).toEqual([stored, 30]);
        });

        test('refuse a blank secret for another bucket or prefix, and an unknown mount', async () => {
            const { owner } = await newTeam();
            const { id } = await addMount(owner, { name: 'Keeps S3', storageType: 'local-key', s3Config });
            const stored = { ...(await storedMount(owner, id))?.s3Config, secretAccessKey: '' };
            const elsewhere = { ...stored, bucket: 'elsewhere' };
            check.mockClear();
            harden.mockClear();

            for (const action of ['s3check', 's3harden'] as const) {
                expect((await post(owner, id, action, elsewhere)).status).toBe(400);
                expect((await post(owner, id, action, { ...stored, prefix: 'moved' })).status).toBe(400);
                const typed = { ...elsewhere, secretAccessKey: 'typed' };
                expect((await post(owner, 'nonexistent', action, typed)).status).toBe(404);
            }
            expect(check).not.toHaveBeenCalled();
            expect(harden).not.toHaveBeenCalled();
        });
    });

    test('only a team admin lists the mounts, each S3 config without its secret', async () => {
        const { teamId, owner } = await newTeam();
        await addMount(owner, { name: 'Keeps S3', storageType: 'local-key', s3Config });
        await addMember(ctx, teamId, ctx.bob.user.id);
        const members = await teamCall(owner, '/members', 'GET', undefined, ctx.bob.user.sessionToken);
        expect(members.status).toBe(200);
        const denied = await teamCall(owner, '/mounts', 'GET', undefined, ctx.bob.user.sessionToken);
        expect(denied.status).toBe(403);

        const keeps = Object.values(await listMounts(owner)).find((m) => m.name === 'Keeps S3');
        expect(keeps?.s3Config).toEqual(s3View);
    });

    test("a plain member cannot test or harden the team's mount", async () => {
        const { teamId, owner } = await newTeam();
        const { id } = await addMount(owner, { name: 'Keeps S3', storageType: 'local-key', s3Config });
        await addMember(ctx, teamId, ctx.bob.user.id);
        for (const action of ['s3check', 's3harden']) {
            const body = { ...s3Config, noncurrentDays: 30 };
            const res = await teamCall(owner, `/mount/${id}/${action}`, 'POST', body, ctx.bob.user.sessionToken);
            expect(res.status).toBe(403);
        }
    });

    test('updating nonexistent mount returns 404', async () => {
        const res = await teamCall((await newTeam()).owner, '/mount/nonexistent', 'PUT', { enabled: false });
        expect(res.status).toBe(404);
    });
});

describe('Quota Resolution with Team Overrides', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // A member of teams of this test's own, one per override, so no other test's team counts.
    async function memberWithOverrides(...overrides: number[]): Promise<{ member: TestUser; teamIds: string[] }> {
        const member = await freshUser('Quota Member');
        const teamIds: string[] = [];
        for (const defaultMountMaxSizeMB of overrides) {
            const teamId = await createTeam(ctx, getPublicConfig().orgId, `Quota ${crypto.randomUUID()}`);
            await addMember(ctx, teamId, member.id);
            await setOverride(teamId, defaultMountMaxSizeMB);
            teamIds.push(teamId);
        }
        return { member, teamIds };
    }

    async function setOverride(teamId: string, defaultMountMaxSizeMB: number | null): Promise<void> {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ memberOverrides: { defaultMountMaxSizeMB } }),
        });
        expect(res.status).toBe(200);
    }

    async function driveMax(member: TestUser): Promise<number> {
        const size = await assertJson<HomeSizeResponse>(
            await authedRequest(member.sessionToken, `/home/${member.id}/size`),
        );
        return size.drive.default.max;
    }

    const serverDefault = () => getServerSettings().quotas.defaultMountMaxSizeMB * 1024 * 1024;

    test('team override elevates user quota via home/size', async () => {
        expect(await driveMax((await memberWithOverrides(1000)).member)).toBe(1000 * 1024 * 1024);
    });

    test('server default applies when team override is cleared', async () => {
        const { member, teamIds } = await memberWithOverrides(1000);
        await setOverride(teamIds[0] ?? '', null);
        expect(await driveMax(member)).toBe(serverDefault());
    });

    test('most permissive team override wins', async () => {
        expect(await driveMax((await memberWithOverrides(200, 800)).member)).toBe(800 * 1024 * 1024);
    });

    test('team override below server default still uses server default (most permissive)', async () => {
        expect(await driveMax((await memberWithOverrides(50)).member)).toBe(serverDefault());
    });
});

describe('Setup Flow', () => {
    test('setup generates auth secret in config', async () => {
        await getTestContext();
        const { secret } = present(getServerConfig(), 'the server config');
        expect(secret.length).toBeGreaterThan(20);
    });

    test('server settings have sensible defaults', async () => {
        const ctx = await getTestContext();
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
        const data = await assertJson<ServerSettingsView>(res);
        expect(data.quotas.homeDataMaxMB).toBe(100);
        expect(data.quotas.defaultMountMaxSizeMB).toBe(500);
        expect(data.quotas.maxUploadSizeMB).toBe(35);
    });
});

describe('Email notification toggles', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('GET exposes notifications.email with defaults', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
        const data = await assertJson<ServerSettingsView>(res);
        expect(data.notifications.email.guestOnAclAdd).toBe(true);
        expect(data.notifications.email.userOnAclAdd).toBe(false);
        expect(data.notifications.email.userOnCalendarInvite).toBe(true);
        expect(data.notifications.email.ownerOnAccessRequest).toBe(true);
        expect(data.notifications.email.guestOnAssign).toBe(true);
        expect(data.notifications.email.userOnAssign).toBe(false);
    });

    test('PUT round-trips notifications.email', async () => {
        const email = structuredClone(getServerSettings().notifications.email);
        try {
            const putRes = await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    notifications: { email: { userOnAclAdd: true, userOnCalendarInvite: false } },
                }),
            });
            expect(putRes.status).toBe(200);

            const getRes = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
            const data = await assertJson<ServerSettingsView>(getRes);
            expect(data.notifications.email.userOnAclAdd).toBe(true);
            expect(data.notifications.email.userOnCalendarInvite).toBe(false);
            expect(data.notifications.email.guestOnAclAdd).toBe(true); // deep-merge preserves untouched fields
        } finally {
            // The server settings are the whole worker's.
            await updateServerSettings({ notifications: { email } });
        }
    });
});

describe('User Settings', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    test('PUT and GET round-trips email signatures', async () => {
        const sig = { id: 'sig-roundtrip', name: 'Default', html: '<p>Cheers, Alice</p>' };
        const putRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { signatures: [sig] } }),
        });
        expect(putRes.status).toBe(200);

        const getRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`);
        const data = await assertJson<UserSettings>(getRes);
        expect(data.email?.signatures).toEqual([sig]);
    });

    test('updating theme does not clobber email.signatures (cross-namespace deep merge)', async () => {
        const sig = { id: 'sig-merge', name: 'Default', html: '<p>Hi</p>' };
        await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { signatures: [sig] } }),
        });

        await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: 'dark' }),
        });

        const getRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`);
        const data = await assertJson<UserSettings>(getRes);
        expect(data.theme).toBe('dark');
        expect(data.email?.signatures).toEqual([sig]);
    });

    test('PUT and GET round-trips driveView', async () => {
        const driveView = { mode: 'grid', sortKey: 'modified', sortDir: 'desc' } as const;
        const putRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ driveView }),
        });
        expect(putRes.status).toBe(200);
        const getRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`);
        const data = await assertJson<UserSettings>(getRes);
        expect(data.driveView).toEqual(driveView);
    });

    test('updating driveView does not clobber theme', async () => {
        await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: 'dark' }),
        });
        await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ driveView: { mode: 'grid', sortKey: 'name', sortDir: 'asc' } }),
        });
        const getRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`);
        const data = await assertJson<UserSettings>(getRes);
        expect(data.theme).toBe('dark');
        expect(data.driveView?.mode).toBe('grid');
    });

    test('PUT with invalid driveView.mode returns 422', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ driveView: { mode: 'tiles' } }),
        });
        expect(res.status).toBe(422);
    });

    test('PUT with malformed signature returns 422', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { signatures: [{ id: 'x', name: 'y' }] } }),
        });
        expect(res.status).toBe(422);
    });

    test('PUT and GET round-trips email keyboardShortcuts and autoAdvance', async () => {
        const putRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { keyboardShortcuts: true, autoAdvance: 'newer' } }),
        });
        expect(putRes.status).toBe(200);

        const getRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`);
        const data = await assertJson<UserSettings>(getRes);
        expect(data.email?.keyboardShortcuts).toBe(true);
        expect(data.email?.autoAdvance).toBe('newer');
    });

    test('PUT with invalid autoAdvance returns 422', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { autoAdvance: 'bogus' } }),
        });
        expect(res.status).toBe(422);
    });

    test('updating autoAdvance does not clobber email.signatures (deep merge)', async () => {
        const sig = { id: 'sig-autoadvance', name: 'Default', html: '<p>Regards</p>' };
        await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { signatures: [sig] } }),
        });

        await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: { autoAdvance: 'list' } }),
        });

        const getRes = await authedRequest(ctx.alice.user.sessionToken, `/space/${ctx.alice.user.id}/settings`);
        const data = await assertJson<UserSettings>(getRes);
        expect(data.email?.autoAdvance).toBe('list');
        expect(data.email?.signatures).toEqual([sig]);
    });
});

describe('lastLoginAt', () => {
    test('is stamped on sign-in', async () => {
        const ctx = await getTestContext();
        const row = await getAuthDrizzleDb()
            .select({ lastLoginAt: user.lastLoginAt })
            .from(user)
            .where(eq(user.id, ctx.alice.user.id))
            .get();
        expect(row?.lastLoginAt).toBeInstanceOf(Date);
    });

    test('ensureAuthSchemaColumns adds the column to a pre-migration db', () => {
        const db = new Database(':memory:');
        db.run(`CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db); // idempotent
        const cols = db.query<{ name: string }, []>(`PRAGMA table_info(user)`).all();
        expect(cols.some((c) => c.name === 'last_login_at')).toBe(true);
    });

    test('ensureAuthSchemaColumns adds deactivated_at to an older user table, every account active', () => {
        const db = new Database(':memory:');
        db.run(`CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
        db.run(`INSERT INTO "user" ("id", "name") VALUES ('u1', 'Ada')`);
        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db); // idempotent
        const cols = db.query<{ name: string; notnull: number }, []>(`PRAGMA table_info(user)`).all();
        expect(cols.find((c) => c.name === 'deactivated_at')?.notnull).toBe(0);
        expect(db.query(`SELECT "deactivated_at" FROM "user"`).all()).toEqual([{ deactivated_at: null }]);
    });

    test('a fresh setup and ensureAuthSchemaColumns on an older db both index the membership rows by user', () => {
        const older = new Database(':memory:');
        older.run(`CREATE TABLE "member" ("id" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL)`);
        older.run(`CREATE TABLE "team_member" ("id" text PRIMARY KEY NOT NULL, "user_id" text NOT NULL)`);
        ensureAuthSchemaColumns(older);
        ensureAuthSchemaColumns(older); // idempotent

        // A connection of its own, because a statement left on the server's handle would lock out its writers.
        const fresh = new Database(getServerDataPath(SERVER_DATABASES.users), { readonly: true });
        for (const db of [older, fresh]) {
            for (const table of ['member', 'team_member']) {
                const plan = db
                    .query<{ detail: string }, []>(`EXPLAIN QUERY PLAN SELECT * FROM "${table}" WHERE "user_id" = 'u1'`)
                    .all();
                expect(plan.map((step) => step.detail).join()).toContain(`USING INDEX ${table}_user_id_idx`);
            }
        }
        fresh.close();
    });

    test('ensureAuthSchemaColumns skips the indexes of tables setup has not made yet', () => {
        const empty = new Database(':memory:');
        ensureAuthSchemaColumns(empty);
        expect(empty.query(`SELECT name FROM sqlite_master`).all()).toEqual([]);
    });

    test('ensureAuthSchemaColumns gives an older db the sign-in provider table with every schema column', () => {
        const db = new Database(':memory:');
        db.run(`CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db); // idempotent
        const columns = db
            .query<{ name: string; notnull: number }, []>(`PRAGMA table_info("sso_provider")`)
            .all()
            .map((c) => ({ name: c.name, notNull: c.notnull === 1 }));
        const expected = getTableConfig(ssoProvider).columns.map((c) => ({ name: c.name, notNull: c.notNull }));
        expect(columns).toEqual(expected);
        expect(getTableConfig(ssoProvider).columns.find((c) => c.name === 'domain')?.isUnique).toBe(true);
        const row = `INSERT INTO "sso_provider" ("id", "issuer", "provider_id", "domain") VALUES (?, 'i', ?, 'acme.com')`;
        db.run(row, ['a', 'a']);
        expect(() => db.run(row, ['b', 'b'])).toThrow('UNIQUE');
    });

    test('ensureAuthSchemaColumns adds the better-auth 1.7 columns and seeds member_count', () => {
        const db = new Database(':memory:');
        db.run(`CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
        db.run(`CREATE TABLE "team" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL)`);
        db.run(
            `CREATE TABLE "team_member" ("id" text PRIMARY KEY NOT NULL, "team_id" text NOT NULL, "user_id" text NOT NULL)`,
        );
        db.run(`CREATE TABLE "two_factor" ("id" text PRIMARY KEY NOT NULL, "secret" text NOT NULL)`);
        db.run(`CREATE TABLE "invitation" ("id" text PRIMARY KEY NOT NULL, "email" text NOT NULL)`);
        db.run(`INSERT INTO "team" VALUES ('t1', 'one'), ('t2', 'two')`);
        db.run(`INSERT INTO "team_member" VALUES ('m1', 't1', 'u1'), ('m2', 't1', 'u2'), ('m3', 't2', 'u1')`);
        ensureAuthSchemaColumns(db);
        ensureAuthSchemaColumns(db); // idempotent
        const columns = (table: string) =>
            db
                .query<{ name: string }, []>(`PRAGMA table_info("${table}")`)
                .all()
                .map((c) => c.name);
        expect(columns('team')).toContain('member_count');
        expect(columns('team_member')).toContain('membership_key');
        expect(columns('two_factor')).toEqual(
            expect.arrayContaining(['verified', 'failed_verification_count', 'locked_until']),
        );
        expect(columns('invitation')).toEqual(expect.arrayContaining(['team_id', 'created_at']));
        const counts = db
            .query<{ id: string; member_count: number }, []>(`SELECT id, member_count FROM "team" ORDER BY id`)
            .all();
        expect(counts).toEqual([
            { id: 't1', member_count: 2 },
            { id: 't2', member_count: 1 },
        ]);
        db.run(
            `INSERT INTO "team_member" ("id", "team_id", "user_id", "membership_key") VALUES ('m4', 't2', 'u2', 'k')`,
        );
        expect(() =>
            db.run(
                `INSERT INTO "team_member" ("id", "team_id", "user_id", "membership_key") VALUES ('m5', 't2', 'u3', 'k')`,
            ),
        ).toThrow();
    });
});

describe('S3 Config Persistence', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // The server settings are the whole suite's.
    afterAll(async () => {
        await updateServerSettings({ defaults: { mount: { s3Config: undefined } } });
    });

    // The default storage's config is saved with the rest of the server settings.
    const putDefault = (s3Config: object, token = ctx.alice.user.sessionToken) =>
        authedRequest(token, '/settings/server', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ defaults: { mount: { s3Config } } }),
        });

    test('a save of the server settings stores the default S3 config, and shows it without its secret', async () => {
        const spy = spyOn(s3Storage, 'checkS3Connection').mockResolvedValueOnce({
            ok: true,
            message: 'Connection successful',
            versioning: 'enabled',
        });

        const config: S3Config = {
            endpoint: 'https://s3.example.com',
            bucket: 'eigen-test',
            prefix: 'data',
            accessKeyId: 'AKIAEXAMPLE',
            secretAccessKey: 'secret-example',
            region: 'eu-west-1',
        };

        try {
            const storageType = getServerSettings().defaults.mount.storageType;
            const saved = await assertJson<ServerSettingsView>(await putDefault(config));
            expect(getServerSettings().defaults.mount).toEqual({ storageType, s3Config: config });
            expect(spy).toHaveBeenCalledTimes(1);

            const serverRes = await authedRequest(ctx.alice.user.sessionToken, '/settings/server');
            const server = await assertJson<ServerSettingsView>(serverRes);
            const { secretAccessKey: _, ...shown } = config;
            expect(server.defaults.mount.s3Config).toEqual({ ...shown, secretSaved: true });
            expect(saved.defaults.mount.s3Config).toEqual({ ...shown, secretSaved: true });
        } finally {
            spy.mockRestore();
        }
    });

    test('a blank secret keeps the stored one for the same key, endpoint, bucket and prefix, and is refused for another', async () => {
        const spy = spyOn(s3Storage, 'checkS3Connection').mockResolvedValue({ ok: true, message: 'ok' });
        const put = (body: S3Config) => putDefault(body);
        const stored: S3Config = {
            endpoint: 'https://s3.example.com',
            bucket: 'eigen-test',
            prefix: 'data',
            accessKeyId: 'AKIAEXAMPLE',
            secretAccessKey: 'secret-example',
        };

        try {
            await updateServerSettings({ defaults: { mount: { s3Config: stored } } });
            expect((await put({ ...stored, region: 'eu-west-1', secretAccessKey: '' })).status).toBe(200);
            const kept = { ...stored, region: 'eu-west-1' };
            expect(getServerSettings().defaults.mount.s3Config).toEqual(kept);
            for (const moved of [{ bucket: 'elsewhere' }, { prefix: 'moved' }]) {
                expect((await put({ ...stored, ...moved, secretAccessKey: '' })).status).toBe(400);
            }
            expect(getServerSettings().defaults.mount.s3Config).toEqual(kept);
        } finally {
            spy.mockRestore();
        }
    });

    test('a test or harden of the saved default takes its secret from the server, and without it a blank is refused', async () => {
        const check = spyOn(s3Storage, 'checkS3Connection').mockResolvedValue({ ok: true, message: 'ok' });
        const harden = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValue({
            ok: true,
            message: 'ok',
            applied: { versioning: true, lifecycle: true },
        });
        const stored: S3Config = {
            endpoint: 'https://s3.example.com',
            bucket: 'eigen-test',
            prefix: '',
            accessKeyId: 'AKIAEXAMPLE',
            secretAccessKey: 'secret-example',
        };
        const post = (token: string, path: string, body: object) =>
            authedRequest(token, path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });

        try {
            await updateServerSettings({ defaults: { mount: { s3Config: stored } } });
            const blank = { ...stored, secretAccessKey: '', saved: 'default' };
            expect((await post(ctx.alice.user.sessionToken, '/settings/s3check', blank)).status).toBe(200);
            expect(check.mock.calls.at(-1)?.[0]).toEqual(stored);
            const hardened = await post(ctx.alice.user.sessionToken, '/settings/s3harden', {
                ...blank,
                noncurrentDays: 30,
            });
            expect(hardened.status).toBe(200);
            expect(harden.mock.calls.at(-1)?.[0]).toEqual(stored);

            check.mockClear();
            harden.mockClear();
            expect(
                (await post(ctx.alice.user.sessionToken, '/settings/s3check', { ...blank, saved: undefined })).status,
            ).toBe(400);
            const elsewhere = { ...blank, bucket: 'elsewhere' };
            expect((await post(ctx.alice.user.sessionToken, '/settings/s3check', elsewhere)).status).toBe(400);
            const hardenElsewhere = { ...elsewhere, noncurrentDays: 30 };
            expect((await post(ctx.alice.user.sessionToken, '/settings/s3harden', hardenElsewhere)).status).toBe(400);
            expect(check).not.toHaveBeenCalled();
            expect(harden).not.toHaveBeenCalled();
        } finally {
            check.mockRestore();
            harden.mockRestore();
        }
    });

    test('a default S3 config that does not connect is refused with 400 and not stored', async () => {
        const s3Storage = await import('../../lib/storage/s3-storage');
        const spy = spyOn(s3Storage, 'checkS3Connection').mockResolvedValueOnce({
            ok: false,
            message: 'invalid credentials',
        });

        const before = getServerSettings().defaults.mount.s3Config;

        try {
            const putRes = await putDefault({
                endpoint: 'https://bad.example',
                bucket: 'bad',
                prefix: '',
                accessKeyId: 'bad',
                secretAccessKey: 'bad',
            });
            expect(putRes.status).toBe(400);
        } finally {
            spy.mockRestore();
        }

        expect(getServerSettings().defaults.mount.s3Config).toEqual(before);
    });

    test('a default S3 prefix holding a control character is refused before reaching S3', async () => {
        const s3Storage = await import('../../lib/storage/s3-storage');
        const spy = spyOn(s3Storage, 'checkS3Connection');

        try {
            const putRes = await putDefault({
                endpoint: 'https://s3.example.com',
                bucket: 'eigen-test',
                prefix: 'data\u0000',
                accessKeyId: 'AKIAEXAMPLE',
                secretAccessKey: 'secret-example',
            });
            expect(putRes.status).toBe(422);
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    test('non-admin cannot update S3 config', async () => {
        const putRes = await putDefault(
            { endpoint: 'https://x', bucket: 'x', prefix: '', accessKeyId: 'x', secretAccessKey: 'x' },
            ctx.bob.user.sessionToken,
        );
        expect(putRes.status).toBe(403);
    });
});

describe('S3 Bucket Hardening', () => {
    let ctx: TestContext;
    // Every test here spies on the same function; restoring it centrally keeps the bucket untouched
    // even when an assertion throws.
    let spy: ReturnType<typeof spyOn<typeof s3Storage, 'hardenS3Bucket'>>;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    afterEach(() => spy.mockRestore());

    const hardenBody = {
        endpoint: 'https://s3.example.com',
        bucket: 'eigen-test',
        prefix: 'data',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'secret-example',
        region: 'eu-west-1',
        noncurrentDays: 30,
    };

    function harden(token: string, body: Record<string, unknown> = hardenBody): Promise<Response> {
        return authedRequest(token, '/settings/s3harden', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    test('POST /settings/s3harden returns the harden result and threads the retention days', async () => {
        spy = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValueOnce({
            ok: true,
            message: 'Versioning enabled. Old-version cleanup rule applied.',
            versioning: 'enabled',
            lifecycle: { noncurrentDays: 30 },
            applied: { versioning: true, lifecycle: true },
        });

        const data = await assertJson<S3HardenResult>(await harden(ctx.alice.user.sessionToken));
        expect(data.applied).toEqual({ versioning: true, lifecycle: true });
        expect(data.versioning).toBe('enabled');
        expect(data.lifecycle).toEqual({ noncurrentDays: 30 });

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]?.[0].bucket).toBe('eigen-test');
        expect(spy.mock.calls[0]?.[0].prefix).toBe('data');
        expect(spy.mock.calls[0]?.[1]).toBe(30);
    });

    test('POST /settings/s3harden reports a partial application without failing the request', async () => {
        spy = spyOn(s3Storage, 'hardenS3Bucket').mockResolvedValueOnce({
            ok: false,
            message: 'Versioning enabled. An existing lifecycle configuration was found.',
            versioning: 'enabled',
            lifecycle: 'foreign',
            applied: { versioning: true, lifecycle: false },
            reason: 'foreign-lifecycle',
        });

        const data = await assertJson<S3HardenResult>(await harden(ctx.alice.user.sessionToken));
        expect(data.reason).toBe('foreign-lifecycle');
        expect(data.applied).toEqual({ versioning: true, lifecycle: false });
    });

    test('non-admin cannot harden a bucket and the bucket is never touched', async () => {
        spy = spyOn(s3Storage, 'hardenS3Bucket');

        const res = await harden(ctx.bob.user.sessionToken);
        expect(res.status).toBe(403);
        expect(spy).not.toHaveBeenCalled();
    });

    test('POST /settings/s3harden rejects a retention that is not a whole day in range', async () => {
        spy = spyOn(s3Storage, 'hardenS3Bucket');

        for (const noncurrentDays of [0, 1.5, 4000]) {
            const res = await harden(ctx.alice.user.sessionToken, { ...hardenBody, noncurrentDays });
            expect(res.status).toBe(422);
        }
        expect(spy).not.toHaveBeenCalled();
    });

    test('POST /settings/s3harden rejects a prefix holding a control character', async () => {
        spy = spyOn(s3Storage, 'hardenS3Bucket');

        const res = await harden(ctx.alice.user.sessionToken, { ...hardenBody, prefix: 'data\nother' });
        expect(res.status).toBe(422);
        expect(spy).not.toHaveBeenCalled();
    });

    test('POST /setup/s3harden is refused once setup is completed', async () => {
        spy = spyOn(s3Storage, 'hardenS3Bucket');

        const res = await ctx.app.handle(
            new Request('http://localhost/setup/s3harden', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(hardenBody),
            }),
        );
        expect(res.status).toBe(403);
        expect(spy).not.toHaveBeenCalled();
    });
});

describe('POST /settings/s3check', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    const config: S3Config = {
        endpoint: 'https://s3.example.com',
        bucket: 'eigen-test',
        prefix: 'data',
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'secret-example',
        region: 'eu-west-1',
    };

    const check = (token: string) =>
        authedRequest(token, '/settings/s3check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config),
        });

    test('answers with the check of the config it was given', async () => {
        const result = { ok: false, message: 'invalid credentials' };
        const spy = spyOn(s3Storage, 'checkS3Connection').mockResolvedValue(result);
        try {
            expect(await assertJson<S3CheckResult>(await check(ctx.alice.user.sessionToken))).toEqual(result);
            expect(spy.mock.calls).toEqual([[config]]);
        } finally {
            spy.mockRestore();
        }
    });

    test('a non-admin cannot test a connection, and S3 is never asked', async () => {
        const spy = spyOn(s3Storage, 'checkS3Connection');
        try {
            expect((await check(ctx.bob.user.sessionToken)).status).toBe(403);
            expect(spy).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });
});

describe('GET /settings/users', () => {
    test('403 for non-admin', async () => {
        const ctx = await getTestContext();
        const res = await authedRequest(ctx.bob.user.sessionToken, '/settings/users');
        expect(res.status).toBe(403);
    });

    test('lists members and orphans, excludes guests', async () => {
        const ctx = await getTestContext();
        const db = getAuthDrizzleDb();
        const now = new Date();
        const [orphanId, guestId] = [crypto.randomUUID(), crypto.randomUUID()];
        await db.insert(user).values({
            id: orphanId,
            name: 'Orphan',
            email: `orphan-${orphanId}@test.eigen.is`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
        });
        const seenAt = new Date('2026-01-05T10:00:00Z');
        await db.insert(session).values({
            id: crypto.randomUUID(),
            token: crypto.randomUUID(),
            userId: orphanId,
            createdAt: seenAt,
            updatedAt: seenAt,
            expiresAt: new Date(seenAt.getTime() + 86_400_000),
        });
        await db.insert(user).values({
            id: guestId,
            name: 'Guest',
            email: `guest-${guestId}@test.eigen.is`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
            role: 'guest',
        });
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users');
        const rows = await assertJson<AdminUserRow[]>(res);
        const orphan = rows.find((r) => r.id === orphanId);
        expect(orphan?.role).toBeNull();
        expect(orphan?.lastActiveAt).toEqual(seenAt);
        expect(rows.find((r) => r.id === guestId)).toBeUndefined();
        for (const row of rows) expect(row).not.toHaveProperty('memberId');
        const aliceRow = rows.find((r) => r.email === 'alice@test.eigen.is');
        expect(aliceRow?.role).toBe('owner');
        expect(aliceRow?.lastActiveAt).toBeInstanceOf(Date);
        expect(Array.isArray(aliceRow?.teams)).toBe(true);
        // cleanup so other tests' user counts stay stable
        await db.delete(user).where(inArray(user.id, [orphanId, guestId]));
    });

    // The user detail takes a member out of a team by its id, so a row names each team by id and name.
    test('names each team a user is in by id and name', async () => {
        const ctx = await getTestContext();
        const teamId = await createTeam(ctx, getPublicConfig().orgId, 'Users Row Team');
        await addMember(ctx, teamId, ctx.bob.user.id);
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users');
        const rows = await assertJson<AdminUserRow[]>(res);
        expect(rows.find((r) => r.id === ctx.bob.user.id)?.teams).toContainEqual({
            id: teamId,
            name: 'Users Row Team',
        });
    });

    // The list carries no usage, and must not size anything to answer: usage is its own query, so
    // the page renders its rows before a single home has been looked at.
    test('lists a user without touching their home', async () => {
        const ctx = await getTestContext();
        const db = getAuthDrizzleDb();
        const now = new Date();
        const id = crypto.randomUUID();
        await db.insert(user).values({
            id,
            name: 'No Home',
            email: `no-home-${id}@test.eigen.is`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
        });
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users');
        const rows = await assertJson<AdminUserRow[]>(res);
        expect(findOrFail(rows, (r) => r.id === id).name).toBe('No Home');
        expect(atHome(id)).toBe(false);
        expect(fs.existsSync(getUserHomePath(id))).toBe(false);
        await db.delete(user).where(eq(user.id, id));
    });
});

describe('GET /settings/users/guests', () => {
    test('403 for non-admin', async () => {
        const ctx = await getTestContext();
        const res = await authedRequest(ctx.bob.user.sessionToken, '/settings/users/guests');
        expect(res.status).toBe(403);
    });

    // The Users list's row shape, so the guests page draws the same table: no role, membership or teams.
    test('lists guests as user rows with when they were last active, and only guests', async () => {
        const ctx = await getTestContext();
        const db = getAuthDrizzleDb();
        const now = new Date();
        const id = crypto.randomUUID();
        await db.insert(user).values({
            id,
            name: 'Guest Row',
            email: `guest-list-${id}@test.eigen.is`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
            lastLoginAt: now,
            role: 'guest',
        });
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users/guests');
        const rows = await assertJson<AdminUserRow[]>(res);
        const guest = rows.find((r) => r.id === id);
        expect(guest).toMatchObject({ name: 'Guest Row', role: null, teams: [] });
        expect(guest?.lastActiveAt).toBeInstanceOf(Date);
        expect(rows.find((r) => r.email === 'alice@test.eigen.is')).toBeUndefined();
        await db.delete(user).where(eq(user.id, id));
    });
});

describe('GET /settings/users/usage', () => {
    test('403 for non-admin', async () => {
        const ctx = await getTestContext();
        const res = await authedRequest(ctx.bob.user.sessionToken, '/settings/users/usage');
        expect(res.status).toBe(403);
    });

    test('returns HomeSizeResponse per user', async () => {
        const ctx = await getTestContext();
        // A user of this test's own: a team of another test's would raise Alice's maximum.
        const member = await freshUser('Usage Shape');
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users/usage');
        const usage = await assertJson<Record<string, HomeSizeResponse>>(res);
        const { homeDataMaxMB, defaultMountMaxSizeMB } = getServerSettings().quotas;
        expect(usage[member.id]).toMatchObject({
            homeData: { max: homeDataMaxMB * 1024 * 1024 },
            drive: { default: { used: 0, max: defaultMountMaxSizeMB * 1024 * 1024 } },
        });
        expect(usage[member.id]?.total.max).toBeGreaterThan(0);
    });

    test('sizes a home without booting it', async () => {
        const ctx = await getTestContext();
        const db = getAuthDrizzleDb();
        const now = new Date();
        const id = `Unsized${crypto.randomUUID().replaceAll('-', '').slice(0, 25)}`;
        await db.insert(user).values({
            id,
            name: 'No Home',
            email: `no-home-usage-${id}@test.eigen.is`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
        });
        const res = await authedRequest(ctx.alice.user.sessionToken, '/settings/users/usage');
        const usage = await assertJson<Record<string, HomeSizeResponse>>(res);
        expect(usage[id]?.total.used).toBe(0);
        expect(usage[id]?.total.max).toBeGreaterThan(0);
        expect(atHome(id)).toBe(false);
        expect(fs.existsSync(getUserHomePath(id))).toBe(false);
        await db.delete(user).where(eq(user.id, id));
    });

    test('a second load counts what changed since the first', async () => {
        const ctx = await getTestContext();
        const owner = await freshUser('Usage Fresh');
        const load = async () =>
            (
                await assertJson<Record<string, HomeSizeResponse>>(
                    await authedRequest(ctx.alice.user.sessionToken, '/settings/users/usage'),
                )
            )[owner.id]?.drive.default.used;
        const before = await load();
        const root = await driveGet(owner.sessionToken, owner.id, 'default', 'root');
        await driveUpload(owner.sessionToken, owner.id, 'default', root.id, new File(['fresh bytes'], 'fresh.txt'));
        expect(await load()).toBeGreaterThan(before ?? 0);
    });

    // The admin view sizes from the home's own files, the user's own storage page from their booted
    // home: same paths table, same emails index, same cards and avatars, same quota resolution.
    test('reads the same totals the home itself reports', async () => {
        // A home of its own: Alice's carries documents earlier files left open, whose 30 s syncs re-stat
        // sizes between the two reads below. One file and one card give both halves something to add up.
        await getTestContext();
        const owner = await freshUser('Usage Totals');
        const root = await driveGet(owner.sessionToken, owner.id, 'default', 'root');
        await driveUpload(owner.sessionToken, owner.id, 'default', root.id, new File(['some bytes'], 'sized.txt'));
        const cardRes = await authedRequest(owner.sessionToken, `/contacts/${owner.id}/contacts`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ firstName: 'Sized', lastName: 'Card', email: [], phone: [] }),
        });
        expect(cardRes.status).toBe(200);
        const sizeRes = await authedRequest(owner.sessionToken, `/home/${owner.id}/size`);
        const live = await assertJson<HomeSizeResponse>(sizeRes);
        const sized = await sizeUserHome(owner.id);
        expect(sized).toEqual(live);
        // Both halves have to be reading something, or an always-zero reader would pass the above.
        expect(sized.drive.default.used).toBeGreaterThan(0);
        expect(sized.homeData.used).toBeGreaterThan(0);
    });
});
