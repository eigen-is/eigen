import { beforeAll, describe, expect, test } from 'bun:test';
import { getHome } from '../../lib/home';
import { restoreEnvAfterEach } from '../env-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, drivePost, getTestContext } from '../setup';
import { getDefaultMountId, webdavRequest } from './setup';

describe('WebDAV resource PROPFIND', () => {
    let ctx: TestContext;
    let mountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await getDefaultMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    });

    test('Depth 1 lists every lock on the row of its own child, with many locks on the drive', async () => {
        const { email, id, sessionToken } = ctx.alice.user;
        const folderName = `locked-${crypto.randomUUID()}`;
        const root = await driveGet(sessionToken, id, mountId, 'root');
        const folder = await drivePost(sessionToken, id, mountId, `folder/${root.id}`, { folderName });
        const children = [];
        for (let i = 0; i < 6; i++) {
            children.push(
                await drivePost(sessionToken, id, mountId, `folder/${folder.id}`, { folderName: `child-${i}` }),
            );
        }
        const lockManager = (await getHome(id)).drive.lockManager;
        const tokensOf = new Map<string, string[]>();
        for (const [i, child] of children.entries()) {
            for (let n = 0; n < i % 3; n++) {
                const lock = lockManager.acquire({
                    pathId: child.id,
                    depth: 0,
                    scope: 'shared',
                    userId: id,
                    ttlMs: 60_000,
                    ifHeader: null,
                    ancestorPathIds: [],
                    descendantPathIds: [],
                });
                tokensOf.set(child.name, [...(tokensOf.get(child.name) ?? []), lock.token]);
            }
        }

        const res = await webdavRequest(email, 'PROPFIND', `/webdav/${id}/${mountId}/${folderName}/`, {
            headers: { Depth: '1' },
        });
        expect(res.status).toBe(207);
        const rows = (await res.text()).split('<D:response>').slice(1);
        expect(rows).toHaveLength(children.length + 1);
        for (const child of children) {
            const row = rows.find((r) => r.includes(`/${folderName}/${child.name}/</D:href>`)) ?? '';
            const tokens = [...row.matchAll(/<D:locktoken><D:href>([^<]+)<\/D:href><\/D:locktoken>/g)].map((m) => m[1]);
            expect(tokens.sort()).toEqual((tokensOf.get(child.name) ?? []).sort());
        }
    });

    test('Depth 0 on the root collection returns the collection only', async () => {
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', `/webdav/${ctx.alice.user.id}/${mountId}/`, {
            headers: { Depth: '0' },
        });
        expect(res.status).toBe(207);
        const body = await res.text();
        expect(body).toContain('<D:collection/>');
        const hrefs = [...body.matchAll(/<D:href>/g)];
        expect(hrefs.length).toBe(1);
    });

    test('Depth infinity → 403 with finite-depth precondition', async () => {
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', `/webdav/${ctx.alice.user.id}/${mountId}/`, {
            headers: { Depth: 'infinity' },
        });
        expect(res.status).toBe(403);
        const body = await res.text();
        expect(body).toContain('propfind-finite-depth');
    });

    test('PROPFIND on a missing path → 404', async () => {
        const res = await webdavRequest(
            ctx.alice.user.email,
            'PROPFIND',
            `/webdav/${ctx.alice.user.id}/${mountId}/does-not-exist`,
            { headers: { Depth: '0' } },
        );
        expect(res.status).toBe(404);
    });

    test('a PROPFIND body that is malformed or has another root → 400', async () => {
        for (const body of [
            '<D:propfind xmlns:D="DAV:"><D:prop><D:getetag/></D:prop>',
            '<propfind><prop><getetag/></prop></propfind>',
            '<F:propfind xmlns:F="urn:foreign"><F:prop/></F:propfind>',
        ]) {
            const res = await webdavRequest(
                ctx.alice.user.email,
                'PROPFIND',
                `/webdav/${ctx.alice.user.id}/${mountId}/`,
                {
                    headers: { Depth: '0' },
                    body,
                },
            );
            expect(res.status).toBe(400);
        }
    });

    test('Last-Modified is RFC 1123 UTC', async () => {
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', `/webdav/${ctx.alice.user.id}/${mountId}/`, {
            headers: { Depth: '0' },
        });
        const body = await res.text();
        expect(body.match(/<D:getlastmodified>(.+?)<\/D:getlastmodified>/)?.[1]).toMatch(
            /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
        );
    });

    test('quota-* properties present on collections', async () => {
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', `/webdav/${ctx.alice.user.id}/${mountId}/`, {
            headers: { Depth: '0' },
        });
        const body = await res.text();
        expect(body).toContain('<D:quota-used-bytes>');
        expect(body).toContain('<D:quota-available-bytes>');
    });

    test('Depth 1 lists children', async () => {
        const folderName = `PropfindFixture-${crypto.randomUUID()}`;
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `folder/${root.id}`, { folderName });

        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', `/webdav/${ctx.alice.user.id}/${mountId}/`, {
            headers: { Depth: '1' },
        });
        expect(res.status).toBe(207);
        const body = await res.text();
        expect(body).toContain(`<D:href>/webdav/${ctx.alice.user.id}/${mountId}/${folderName}/</D:href>`);
    });

    // Behind the bundled Caddy the API lives under /eigen, so an href without it names a path the client can't reach.
    describe('under an API base path', () => {
        restoreEnvAfterEach(['VITE_API_HOST']);

        test('every href names the path under the API base path', async () => {
            process.env['VITE_API_HOST'] = 'https://demo.example/eigen';
            const res = await webdavRequest(
                ctx.alice.user.email,
                'PROPFIND',
                `/webdav/${ctx.alice.user.id}/${mountId}/`,
                { headers: { Depth: '1' } },
            );
            const hrefs = [...(await res.text()).matchAll(/<D:href>([^<]*)<\/D:href>/g)].map((m) => m[1]);
            expect(hrefs.length).toBeGreaterThan(1);
            for (const href of hrefs) expect(href).toStartWith(`/eigen/webdav/${ctx.alice.user.id}/${mountId}/`);
        });
    });
});
