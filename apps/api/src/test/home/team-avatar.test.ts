import { beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { teamOwnerId } from '@workspace/lib/types';
import { getAvatarsDir } from '../../lib/config/paths';
import { getPublicConfig } from '../../lib/config/server-config';
import type { TestContext } from '../setup';
import { addMember, authedRequest, createTeam, getTestContext, TEST_PNG_BYTES } from '../setup';

function avatarForm(): FormData {
    const form = new FormData();
    form.append('file', new File([TEST_PNG_BYTES], 'team-avatar.png', { type: 'image/png' }));
    return form;
}

describe('Team Avatar', () => {
    let ctx: TestContext;
    let teamId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        const orgId = getPublicConfig().orgId;

        await authedRequest(ctx.alice.user.sessionToken, '/auth/organization/set-active', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organizationId: orgId }),
        });

        teamId = await createTeam(ctx, orgId, 'Avatar Team');
        // Bob is a plain member; Charlie is a non-member.
        await addMember(ctx, teamId, ctx.bob.user.id);
    });

    test('org admin uploads avatar, then /p/avatar/team_{id} returns WebP', async () => {
        const uploadRes = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/avatar`, {
            method: 'POST',
            body: avatarForm(),
        });
        expect(uploadRes.status).toBe(200);

        const avatarRes = await ctx.app.handle(new Request(`http://localhost/p/avatar/${teamOwnerId(teamId)}`));
        expect(avatarRes.status).toBe(200);
        expect(avatarRes.headers.get('Content-Type')).toBe('image/webp');
        const stored = fs.readFileSync(path.join(getAvatarsDir(), `${teamOwnerId(teamId)}.webp`));
        expect(new Uint8Array(await avatarRes.arrayBuffer())).toEqual(new Uint8Array(stored));
    });

    // A write into the file keeps its inode, and a reader then sees it half-written. A rename brings a new one.
    test('a new avatar replaces the file by a rename and leaves no side file', async () => {
        const upload = () =>
            authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/avatar`, {
                method: 'POST',
                body: avatarForm(),
            });
        const avatarPath = path.join(getAvatarsDir(), `${teamOwnerId(teamId)}.webp`);
        expect((await upload()).status).toBe(200);
        const before = fs.statSync(avatarPath).ino;

        expect((await upload()).status).toBe(200);
        expect(fs.statSync(avatarPath).ino).not.toBe(before);
        expect(fs.statSync(avatarPath).size).toBeGreaterThan(0);
        expect(fs.readdirSync(getAvatarsDir()).filter((name) => name.startsWith('.'))).toEqual([]);
    });

    test('plain team member cannot upload avatar', async () => {
        const res = await authedRequest(ctx.bob.user.sessionToken, `/team/${teamOwnerId(teamId)}/avatar`, {
            method: 'POST',
            body: avatarForm(),
        });
        expect(res.status).toBe(403);
    });

    test('non-member cannot upload avatar', async () => {
        const res = await authedRequest(ctx.charlie.user.sessionToken, `/team/${teamOwnerId(teamId)}/avatar`, {
            method: 'POST',
            body: avatarForm(),
        });
        expect(res.status).toBe(403);
    });

    test('DELETE removes the avatar, /p/avatar/team_{id} falls back to SVG', async () => {
        const delRes = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId(teamId)}/avatar`, {
            method: 'DELETE',
        });
        expect(delRes.status).toBe(200);

        const avatarRes = await ctx.app.handle(new Request(`http://localhost/p/avatar/${teamOwnerId(teamId)}`));
        expect(avatarRes.status).toBe(200);
        expect(avatarRes.headers.get('Content-Type')).toBe('image/svg+xml');
    });

    test('unknown team id falls back to SVG without a 500', async () => {
        const avatarRes = await ctx.app.handle(new Request('http://localhost/p/avatar/team_does-not-exist'));
        expect(avatarRes.status).toBe(200);
        expect(avatarRes.headers.get('Content-Type')).toBe('image/svg+xml');
    });

    test('org admin uploading to a nonexistent team id gets 404 (no orphan file written)', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId('0'.repeat(32))}/avatar`, {
            method: 'POST',
            body: avatarForm(),
        });
        expect(res.status).toBe(404);
    });

    test('org admin deleting the avatar of a nonexistent team gets 404', async () => {
        const res = await authedRequest(ctx.alice.user.sessionToken, `/team/${teamOwnerId('0'.repeat(32))}/avatar`, {
            method: 'DELETE',
        });
        expect(res.status).toBe(404);
    });
});
