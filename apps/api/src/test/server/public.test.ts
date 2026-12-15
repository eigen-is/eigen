import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { userColor } from '@workspace/lib/constants/colors';
import type { Contact } from '@workspace/lib/types/contact';
import type { Person } from '@workspace/lib/types/public';
import type { LandingLink } from '@workspace/lib/types/settings';
import { eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { ssoProvider } from '../../../auth-schema';
import { getAuthDrizzleDb } from '../../lib/auth/auth';
import type { getPublicConfig } from '../../lib/config/server-config';
import { getServerConfig } from '../../lib/config/server-config';
import { updateServerSettings } from '../../lib/config/server-settings';
import { deleteUserCompletely } from '../../lib/user/delete-user';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    createTestGuest,
    createTestUser,
    getTestContext,
    present,
    TEST_PNG_BYTES,
} from '../setup';
import { registerProvider } from '../sso-test-helpers';

// All /p/* routes are intentionally PUBLIC (unauthenticated) — that is what the /p/ prefix means.
// Do not gate them (see routes/public.ts).
describe('Public Routes', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    describe('/p/config', () => {
        test('returns public config without authentication', async () => {
            const response = await ctx.app.handle(new Request('http://localhost/p/config'));
            const data = await assertJson<ReturnType<typeof getPublicConfig>>(response);
            expect(data.domain).toBe('test.eigen.is');
            expect(data.orgName).toBe('Test Organization');
            expect(data.orgId).toBeString();
        });

        test('does not expose storage configuration', async () => {
            const response = await ctx.app.handle(new Request('http://localhost/p/config'));
            const data = await assertJson<Record<string, unknown>>(response);

            expect(data).not.toHaveProperty('storage');
            expect(data).not.toHaveProperty('setupCompleted');
            expect(data).not.toHaveProperty('setupCompletedAt');
        });

        test('exposes admin-configured landing links', async () => {
            const empty = await assertJson<{ landingLinks: LandingLink[] }>(
                await ctx.app.handle(new Request('http://localhost/p/config')),
            );
            expect(empty.landingLinks).toEqual([]);

            const link = { title: 'Docs', url: 'https://docs.eigen.is' };
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ landing: { links: [link] } }),
            });

            const withLink = await assertJson<{ landingLinks: LandingLink[] }>(
                await ctx.app.handle(new Request('http://localhost/p/config')),
            );
            expect(withLink.landingLinks).toEqual([link]);
        });

        test('exposes whether the landing page shows the install section', async () => {
            const off = await assertJson<{ showInstall: boolean }>(
                await ctx.app.handle(new Request('http://localhost/p/config')),
            );
            expect(off.showInstall).toBe(false);

            await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ landing: { showInstall: true } }),
            });

            const on = await assertJson<{ showInstall: boolean }>(
                await ctx.app.handle(new Request('http://localhost/p/config')),
            );
            expect(on.showInstall).toBe(true);
        });

        test('reports hosted mail as on by default and off with MAIL_ENABLED=0', async () => {
            const on = await assertJson<{ mailEnabled: boolean }>(
                await ctx.app.handle(new Request('http://localhost/p/config')),
            );
            expect(on.mailEnabled).toBe(true);

            process.env['MAIL_ENABLED'] = '0';
            try {
                const off = await assertJson<{ mailEnabled: boolean }>(
                    await ctx.app.handle(new Request('http://localhost/p/config')),
                );
                expect(off.mailEnabled).toBe(false);
            } finally {
                delete process.env['MAIL_ENABLED'];
            }
        });

        test('reports whether public links are on: the setting, and never on a demo server', async () => {
            const config = async () =>
                (
                    await assertJson<{ publicLinks: boolean }>(
                        await ctx.app.handle(new Request('http://localhost/p/config')),
                    )
                ).publicLinks;
            expect(await config()).toBe(true);

            process.env['EIGEN_DEMO'] = '1';
            try {
                expect(await config()).toBe(false);
            } finally {
                delete process.env['EIGEN_DEMO'];
            }

            await updateServerSettings({ sharing: { publicLinks: false } });
            try {
                expect(await config()).toBe(false);
            } finally {
                await updateServerSettings({ sharing: { publicLinks: true } });
            }
        });

        test('lists the domains of the sign-in providers whose domain is proven, sorted', async () => {
            const run = crypto.randomUUID();
            const [proven, alsoProven, unproven] = [`b-${run}.com`, `c-${run}.com`, `a-${run}.com`];
            const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
            await registerProvider(ctx.alice.user.sessionToken, ids[0], alsoProven);
            await registerProvider(ctx.alice.user.sessionToken, ids[1], unproven);
            await registerProvider(ctx.alice.user.sessionToken, ids[2], proven);
            const db = getAuthDrizzleDb();
            db.update(ssoProvider)
                .set({ domainVerified: true })
                .where(inArray(ssoProvider.domain, [proven, alsoProven]))
                .run();
            try {
                const { ssoDomains } = await assertJson<{ ssoDomains: string[] }>(
                    await ctx.app.handle(new Request('http://localhost/p/config')),
                );
                expect(ssoDomains.filter((domain) => domain.includes(run))).toEqual([proven, alsoProven]);
                expect(ssoDomains).toEqual(ssoDomains.toSorted());
            } finally {
                for (const id of ids) db.delete(ssoProvider).where(eq(ssoProvider.providerId, id)).run();
            }
        });

        // Reset to defaults even on failure — JsonStore is shared across the whole suite.
        afterAll(async () => {
            await authedRequest(ctx.alice.user.sessionToken, '/settings/server', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ landing: { links: [], showInstall: false } }),
            });
        });
    });

    describe('/p/users', () => {
        test('a visitor gets a member and a team by name and photo, and never an address', async () => {
            const leaver = await createTestUser(
                `p-leaver-${crypto.randomUUID()}@test.eigen.is`,
                'testpassword123',
                'P',
            );
            await deleteUserCompletely(leaver.id);
            const guest = await createTestGuest('Public Guest');
            const team = `team_${getServerConfig()?.defaultTeamId}`;
            const ids = [
                ctx.alice.user.id,
                leaver.id,
                team,
                guest.id,
                guest.email,
                ctx.alice.user.email,
                'jan@other.org',
            ];
            const response = await ctx.app.handle(
                new Request('http://localhost/p/users', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids }),
                }),
            );
            const people = await assertJson<Record<string, Person>>(response);
            expect(JSON.stringify(Object.values(people))).not.toContain('@');
            expect(people).toEqual({
                [ctx.alice.user.id]: {
                    kind: 'member',
                    name: 'Alice Test',
                    email: '',
                    avatar: `p/avatar/${ctx.alice.user.id}`,
                },
                [leaver.id]: { kind: 'nobody' },
                [team]: { kind: 'team', name: expect.any(String), avatar: `p/avatar/${team}` },
                [guest.id]: { kind: 'nobody' },
                [guest.email]: { kind: 'nobody' },
                [ctx.alice.user.email]: { kind: 'nobody' },
                'jan@other.org': { kind: 'nobody' },
            });
        });
    });

    describe('/p/avatar/:id', () => {
        test('a member without a photo has the color of their cursor, a little lighter toward the top', async () => {
            const response = await ctx.app.handle(new Request(`http://localhost/p/avatar/${ctx.alice.user.id}`));
            expect(response.status).toBe(200);
            expect(response.headers.get('Content-Type')).toBe('image/svg+xml');

            const { data, info } = await sharp(await response.arrayBuffer())
                .removeAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true });
            const top = data.subarray(0, info.channels);
            const bottom = data.subarray(-info.channels);
            expect(`#${bottom.toString('hex')}`).toBe(userColor(ctx.alice.user.id));
            expect(Math.min(...top)).toBeGreaterThan(Math.min(...bottom));
        });

        test('returns fallback SVG for unknown email', async () => {
            const response = await ctx.app.handle(new Request('http://localhost/p/avatar/unknown@test.eigen.is'));
            expect(response.status).toBe(200);
            expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
        });

        test('the fallback for an id is drawn from the id, so it gives no hash of the address away', async () => {
            const fallbackOf = async (id: string) =>
                (await ctx.app.handle(new Request(`http://localhost/p/avatar/${id}`))).text();
            const leaver = await createTestUser(
                `fallback-${crypto.randomUUID()}@test.eigen.is`,
                'testpassword123',
                'Fallback Leaver',
            );
            const whileMember = await fallbackOf(leaver.id);
            await deleteUserCompletely(leaver.id);
            expect(await fallbackOf(leaver.id)).toBe(whileMember);
        });

        // Someone with no name and no address renders src="/p/avatar/", which must serve the fallback, not a 404.
        test('returns fallback SVG for an empty id', async () => {
            const response = await ctx.app.handle(new Request('http://localhost/p/avatar/'));
            expect(response.status).toBe(200);
            expect(response.headers.get('Content-Type')).toBe('image/svg+xml');
            expect(await response.text()).toContain('<svg');
        });

        test('returns uploaded avatar as WebP after profile update', async () => {
            // Create a small test image (4x4 PNG — same bytes used in preview.test.ts)
            const file = new File([TEST_PNG_BYTES], 'test-avatar.png', { type: 'image/png' });

            // Upload avatar via contacts route
            const formData = new FormData();
            formData.append('file', file);
            const uploadRes = await authedRequest(ctx.bob.user.sessionToken, `/contacts/${ctx.bob.user.id}/avatar`, {
                method: 'POST',
                body: formData,
            });
            expect(uploadRes.status).toBe(200);
            const avatarPath = await uploadRes.text();

            // Get bob's "me" contact to update it with the avatar
            const meRes = await authedRequest(ctx.bob.user.sessionToken, `/contacts/${ctx.bob.user.id}/me`);
            const meContact = present(await assertJson<Contact | null>(meRes), "bob's own contact");

            // Update contact with avatar (triggers writeUserProfile)
            await authedRequest(ctx.bob.user.sessionToken, `/contacts/${ctx.bob.user.id}/contacts/${meContact.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...meContact,
                    avatar: avatarPath,
                    labels: [],
                }),
            });

            // Public avatar endpoint should now return WebP
            const avatarRes = await ctx.app.handle(new Request(`http://localhost/p/avatar/${ctx.bob.user.id}`));
            expect(avatarRes.status).toBe(200);
            expect(avatarRes.headers.get('Content-Type')).toBe('image/webp');

            // Asked by address, the route gives the generic picture: never the photo of who holds the address now.
            const generic = await (await ctx.app.handle(new Request('http://localhost/p/avatar/'))).text();
            const byAddress = await ctx.app.handle(new Request(`http://localhost/p/avatar/${ctx.bob.user.email}`));
            expect(byAddress.headers.get('Content-Type')).toBe('image/svg+xml');
            expect(await byAddress.text()).toBe(generic);
        });

        test('returns fallback SVG after avatar removal', async () => {
            // Get bob's "me" contact
            const meRes = await authedRequest(ctx.bob.user.sessionToken, `/contacts/${ctx.bob.user.id}/me`);
            const meContact = present(await assertJson<Contact | null>(meRes), "bob's own contact");

            // Update contact with empty avatar (triggers deletion)
            await authedRequest(ctx.bob.user.sessionToken, `/contacts/${ctx.bob.user.id}/contacts/${meContact.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...meContact,
                    avatar: '',
                    labels: [],
                }),
            });

            // Public avatar endpoint should return fallback SVG
            const avatarRes = await ctx.app.handle(new Request(`http://localhost/p/avatar/${ctx.bob.user.id}`));
            expect(avatarRes.status).toBe(200);
            expect(avatarRes.headers.get('Content-Type')).toBe('image/svg+xml');
        });
    });
});
