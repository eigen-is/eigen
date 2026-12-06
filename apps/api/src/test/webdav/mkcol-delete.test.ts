import { beforeAll, describe, expect, test } from 'bun:test';
import { getHome } from '../../lib/home';
import type { TestContext } from '../setup';
import { driveGet, drivePost, getTestContext } from '../setup';
import { getDefaultMountId, webdavRequest } from './setup';

describe('WebDAV MKCOL/DELETE', () => {
    let ctx: TestContext;
    let mountId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await getDefaultMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
    });

    test('MKCOL creates a folder', async () => {
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/Reports/`;
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', url);
        expect(res.status).toBe(201);
        const propfind = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, {
            headers: { Depth: '0' },
        });
        expect(propfind.status).toBe(207);
        expect(await propfind.text()).toContain('<D:collection/>');
    });

    test('PROPFIND on a name with a space (URL-encoded as %20) finds it', async () => {
        // Reproduce the Cyberduck symptom: drive contains a folder with a real space
        // in its name (created via the web UI's createFolder), and the client
        // sends %20 in the WebDAV URL. Lookup must URL-decode before matching.
        const ctx = await getTestContext();
        const root = await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `folder/${root.id}`, {
            folderName: 'My Documents',
        });
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/My%20Documents/`;
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, {
            headers: { Depth: '0' },
        });
        expect(res.status).toBe(207);
        expect(await res.text()).toContain('<D:collection/>');
    });

    test('MKCOL with body → 415', async () => {
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/BodyMkcol/`;
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', url, {
            body: '<x/>',
            headers: { 'Content-Length': '4' },
        });
        expect(res.status).toBe(415);
    });

    test('MKCOL on existing collection → 405', async () => {
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/Reports/`;
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', url);
        expect(res.status).toBe(405);
    });

    test('MKCOL with no parent → 409', async () => {
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/Missing/Sub/`;
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', url);
        expect(res.status).toBe(409);
    });

    test('MKCOL at depth 256 creates the folder, and at 257 → 400', async () => {
        const home = await getHome(ctx.alice.user.id);
        let parentId = (await driveGet(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root')).id;
        const names: string[] = [];
        for (let depth = 1; depth <= 255; depth++) {
            const name = depth === 1 ? 'Deep' : `d${depth}`;
            names.push(name);
            parentId = (await home.drive.createFolder(mountId, parentId, name, home.user)).id;
        }
        const base = `/webdav/${ctx.alice.user.id}/${mountId}/${names.join('/')}`;
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', `${base}/d256/`)).status).toBe(201);
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', `${base}/d256/d257/`);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Folders can be nested at most 256 levels deep');
    });

    test('DELETE soft-deletes (subsequent GET → 404)', async () => {
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/to-delete.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'bye' });
        const del = await webdavRequest(ctx.alice.user.email, 'DELETE', url);
        expect(del.status).toBe(204);
        const get = await webdavRequest(ctx.alice.user.email, 'GET', url);
        expect(get.status).toBe(404);
    });

    test('DELETE on a folder cascades children', async () => {
        const folder = `/webdav/${ctx.alice.user.id}/${mountId}/Cascade/`;
        await webdavRequest(ctx.alice.user.email, 'MKCOL', folder);
        await webdavRequest(ctx.alice.user.email, 'PUT', `${folder}child.txt`, { body: 'x' });
        const del = await webdavRequest(ctx.alice.user.email, 'DELETE', folder);
        expect(del.status).toBe(204);
        const child = await webdavRequest(ctx.alice.user.email, 'GET', `${folder}child.txt`);
        expect(child.status).toBe(404);
    });

    test('DELETE on missing path → 404', async () => {
        const url = `/webdav/${ctx.alice.user.id}/${mountId}/no-such-thing.txt`;
        const res = await webdavRequest(ctx.alice.user.email, 'DELETE', url);
        expect(res.status).toBe(404);
    });
});
