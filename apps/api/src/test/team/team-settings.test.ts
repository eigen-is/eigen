import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import type { TeamAddress, TeamSettings, TeamSettingsRead } from '@workspace/lib/types/settings';
import { getTeamHomePath, PATHS } from '../../lib/config/paths';
import { getServerConfig, updateServerConfig } from '../../lib/config/server-config';
import { getTeamHome } from '../../lib/home/get-home';
import type { TestContext } from '../setup';
import { addMember, assertJson, authedRequest, createTeam, createTestUser, getTestContext } from '../setup';
import { setDeactivatedAt } from '../sso-test-helpers';

describe('Team settings', () => {
    let ctx: TestContext;
    let teamId: string;
    let ownerId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const orgId = getServerConfig()?.orgId ?? '';
        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });
        teamId = await createTeam(ctx, orgId, `Settings Team ${crypto.randomUUID()}`);
        ownerId = teamOwnerId(teamId);
        await addMember(ctx, teamId, ctx.bob.user.id);
    });

    // The overrides reach every member's quota, so they go before another file meters Bob's home.
    afterAll(async () => {
        expect((await putSettings(ctx.alice.user.sessionToken, { memberOverrides: {} })).status).toBe(200);
    });

    function putSettings(token: string, body: TeamSettings): Promise<Response> {
        return authedRequest(token, `/team/${ownerId}/settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    test('notifyMembers round-trips', async () => {
        expect((await putSettings(ctx.alice.user.sessionToken, { notifyMembers: false })).status).toBe(200);
        const settings = await assertJson<TeamSettings>(
            await authedRequest(ctx.bob.user.sessionToken, `/team/${ownerId}/settings`),
        );
        expect(settings.notifyMembers).toBe(false);
    });

    test('a PUT without memberOverrides keeps the saved ones', async () => {
        const overrides = { homeDataMaxMB: 50, defaultMountMaxSizeMB: 20 };
        expect((await putSettings(ctx.alice.user.sessionToken, { memberOverrides: overrides })).status).toBe(200);
        expect((await putSettings(ctx.alice.user.sessionToken, { notifyMembers: true })).status).toBe(200);
        const settings = await assertJson<TeamSettings>(
            await authedRequest(ctx.alice.user.sessionToken, `/team/${ownerId}/settings`),
        );
        expect(settings.memberOverrides).toEqual(overrides);
    });

    test('a member reads them without the mounts and their storage secret', async () => {
        const home = await getTeamHome(ownerId);
        const s3Config = {
            endpoint: 'https://s3.test',
            bucket: 'b',
            prefix: '',
            accessKeyId: 'id',
            secretAccessKey: 'secret',
        };
        await home.settings.set({ mounts: { leak: { storageType: 's3', enabled: false, s3Config } } });
        const read = await authedRequest(ctx.bob.user.sessionToken, `/team/${ownerId}/settings`);
        expect(read.status).toBe(200);
        expect(await read.text()).not.toContain('secret');
        const saved = await putSettings(ctx.alice.user.sessionToken, { notifyMembers: true });
        expect(saved.status).toBe(200);
        expect(await saved.text()).not.toContain('secret');
        await home.settings.set({ mounts: { leak: undefined } });
    });

    function putAddress(body: TeamAddress): Promise<Response> {
        return authedRequest(ctx.alice.user.sessionToken, `/team/${ownerId}/address`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    }

    test("a member reads the team's mail address and whether it is internal only", async () => {
        const address = `desk-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
        const read = () =>
            authedRequest(ctx.bob.user.sessionToken, `/team/${ownerId}/settings`).then(assertJson<TeamSettingsRead>);
        expect(await read()).toMatchObject({ address: null, mailbox: false, internalOnly: false });
        await assertJson<TeamAddress>(await putAddress({ address, mailbox: false, internalOnly: true }));
        expect(await read()).toMatchObject({ address, mailbox: false, internalOnly: true });
        await assertJson<TeamAddress>(await putAddress({ address: null, mailbox: false, internalOnly: false }));
    });

    test('a member reads whether any active member has a mailbox here', async () => {
        const read = async (id: string) =>
            (
                await assertJson<TeamSettingsRead>(
                    await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(id)}/settings`),
                )
            ).noMemberMailbox;
        expect(await read(teamId)).toBe(false);
        const outsiders = await createTeam(
            ctx,
            getServerConfig()?.orgId ?? '',
            `Outsiders Team ${crypto.randomUUID()}`,
        );
        expect(await read(outsiders)).toBe(true);
        const domain = `sso-${crypto.randomUUID()}.com`;
        await updateServerConfig({ memberDomains: { [domain]: true } });
        await addMember(ctx, outsiders, (await createTestUser(`ines@${domain}`, 'testpassword123', 'Ines')).id);
        expect(await read(outsiders)).toBe(true);
        const local = await createTestUser(`local-${crypto.randomUUID()}@test.eigen.is`, 'testpassword123', 'Local');
        await addMember(ctx, outsiders, local.id);
        expect(await read(outsiders)).toBe(false);
        setDeactivatedAt(local.id, new Date());
        expect(await read(outsiders)).toBe(true);
    });

    test('saving the settings as read never writes the address to the file', async () => {
        const address = `files-${crypto.randomUUID().slice(0, 8)}@test.eigen.is`;
        await assertJson<TeamAddress>(await putAddress({ address, mailbox: false, internalOnly: true }));
        const read = await assertJson<TeamSettingsRead>(
            await authedRequest(ctx.alice.user.sessionToken, `/team/${ownerId}/settings`),
        );
        const saved = await putSettings(ctx.alice.user.sessionToken, read);
        expect(saved.status).toBe(200);
        expect(await saved.json()).not.toHaveProperty('address');
        const file = readFileSync(join(getTeamHomePath(teamId), PATHS.SETTINGS), 'utf8');
        expect(file).not.toContain('address');
        expect(file).not.toContain('internalOnly');
        await assertJson<TeamAddress>(await putAddress({ address: null, mailbox: false, internalOnly: false }));
    });

    test('a member who is not an org admin cannot change them', async () => {
        expect((await putSettings(ctx.alice.user.sessionToken, { notifyMembers: true })).status).toBe(200);
        expect((await putSettings(ctx.bob.user.sessionToken, { notifyMembers: false })).status).toBe(403);
        const settings = await assertJson<TeamSettings>(
            await authedRequest(ctx.alice.user.sessionToken, `/team/${ownerId}/settings`),
        );
        expect(settings.notifyMembers).toBe(true);
    });
});
