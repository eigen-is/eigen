import { beforeAll, describe, expect, test } from 'bun:test';
import { getHome } from '../../lib/home';
import type { TestContext } from '../setup';
import { drivePost, getTestContext } from '../setup';
import { getDefaultMountId, runFolder, webdavRequest } from './setup';

describe('WebDAV MKCOL/DELETE', () => {
    let ctx: TestContext;
    let mountId: string;
    let run: { href: string; path: string };

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await getDefaultMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        run = await runFolder(ctx.alice.user.email, ctx.alice.user.id, mountId);
    });

    async function runFolderId(): Promise<string> {
        const folder = await (await getHome(ctx.alice.user.id)).drive.resolvePath(mountId, run.path);
        if (!folder) throw new Error('expected the run folder');
        return folder.id;
    }

    test('MKCOL creates a folder', async () => {
        const url = `${run.href}/Reports/`;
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
        await drivePost(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `folder/${await runFolderId()}`, {
            folderName: 'My Documents',
        });
        const url = `${run.href}/My%20Documents/`;
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, {
            headers: { Depth: '0' },
        });
        expect(res.status).toBe(207);
        expect(await res.text()).toContain('<D:collection/>');
    });

    test('MKCOL with body → 415', async () => {
        const url = `${run.href}/BodyMkcol/`;
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', url, {
            body: '<x/>',
            headers: { 'Content-Length': '4' },
        });
        expect(res.status).toBe(415);
    });

    test('MKCOL on existing collection → 405', async () => {
        const url = `${run.href}/Existing/`;
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', url)).status).toBe(201);
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', url)).status).toBe(405);
    });

    test('MKCOL with no parent → 409', async () => {
        const url = `${run.href}/Missing/Sub/`;
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', url);
        expect(res.status).toBe(409);
    });

    test('MKCOL at depth 256 creates the folder, and at 257 → 400', async () => {
        const home = await getHome(ctx.alice.user.id);
        // The run folder is level 1.
        let parentId = await runFolderId();
        const { mount } = await home.drive.resolveFile(mountId, parentId);
        const names: string[] = [];
        for (let depth = 2; depth <= 255; depth++) {
            names.push(`d${depth}`);
            parentId = await mount.createFolder(parentId, `d${depth}`);
        }
        const base = `${run.href}/${names.join('/')}`;
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', `${base}/d256/`)).status).toBe(201);
        const res = await webdavRequest(ctx.alice.user.email, 'MKCOL', `${base}/d256/d257/`);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Folders can be nested at most 256 levels deep');
    });

    test('DELETE soft-deletes (subsequent GET → 404)', async () => {
        const url = `${run.href}/to-delete.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'bye' });
        const del = await webdavRequest(ctx.alice.user.email, 'DELETE', url);
        expect(del.status).toBe(204);
        const get = await webdavRequest(ctx.alice.user.email, 'GET', url);
        expect(get.status).toBe(404);
    });

    test('DELETE on a folder cascades children', async () => {
        const folder = `${run.href}/Cascade/`;
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', folder)).status).toBe(201);
        expect((await webdavRequest(ctx.alice.user.email, 'PUT', `${folder}child.txt`, { body: 'x' })).status).toBe(
            201,
        );
        const del = await webdavRequest(ctx.alice.user.email, 'DELETE', folder);
        expect(del.status).toBe(204);
        const child = await webdavRequest(ctx.alice.user.email, 'GET', `${folder}child.txt`);
        expect(child.status).toBe(404);
    });

    test('DELETE on missing path → 404', async () => {
        const url = `${run.href}/no-such-thing.txt`;
        const res = await webdavRequest(ctx.alice.user.email, 'DELETE', url);
        expect(res.status).toBe(404);
    });
});
