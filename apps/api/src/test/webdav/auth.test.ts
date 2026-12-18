import { beforeAll, describe, expect, test } from 'bun:test';
import { basicAuth, davAuth } from '../dav-test-helpers';
import type { TestContext } from '../setup';
import { app, getTestContext } from '../setup';
import { getDefaultMountId } from './setup';

describe('WebDAV auth', () => {
    let ctx: TestContext;
    let mountUrl: string;
    beforeAll(async () => {
        ctx = await getTestContext();
        const mountId = await getDefaultMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        mountUrl = `http://localhost/webdav/${ctx.alice.user.id}/${mountId}/`;
    });

    test('missing Authorization → 401 with WWW-Authenticate Basic', async () => {
        const res = await app.handle(new Request(mountUrl, { method: 'PROPFIND' }));
        expect(res.status).toBe(401);
        expect(res.headers.get('WWW-Authenticate')).toBe('Basic realm="Eigen Drive"');
    });

    test('the account password → 401', async () => {
        const res = await app.handle(
            new Request(mountUrl, {
                method: 'PROPFIND',
                headers: { Authorization: basicAuth(ctx.alice.user.email, 'testpassword123') },
            }),
        );
        expect(res.status).toBe(401);
    });

    test('an app password → 207', async () => {
        const res = await app.handle(
            new Request(mountUrl, {
                method: 'PROPFIND',
                headers: { Authorization: await davAuth(ctx.alice.user.email), Depth: '0' },
            }),
        );
        expect(res.status).toBe(207);
    });
});
