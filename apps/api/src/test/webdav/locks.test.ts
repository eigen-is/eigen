import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { parseXml, xmlChild } from '../../lib/core/xml';
import { getHome } from '../../lib/home';
import type { TestContext } from '../setup';
import { driveMove, drivePut, driveTrash, firstMountId, getTestContext } from '../setup';
import { runFolder, webdavRequest, whenAllFindMissing } from './setup';

describe('WebDAV LOCK/UNLOCK', () => {
    let ctx: TestContext;
    let mountId: string;
    let baseHref: string;
    let runPath: string;
    let runFolderId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        ({
            href: baseHref,
            path: runPath,
            id: runFolderId,
        } = await runFolder(ctx.alice.user.email, ctx.alice.user.id, mountId));
    });

    // A LOCK on `url` in `scope` by Alice unless `email` names another user, naming `owner` if given.
    function lockRequest(
        url: string,
        {
            scope = 'exclusive',
            owner,
            timeout,
            email = ctx.alice.user.email,
            headers = {},
        }: {
            scope?: 'exclusive' | 'shared';
            owner?: string;
            timeout?: string;
            email?: string;
            headers?: Record<string, string>;
        } = {},
    ): Promise<Response> {
        const ownerXml = owner ? `<D:owner><D:href>mailto:${owner}@example.com</D:href></D:owner>` : '';
        return webdavRequest(email, 'LOCK', url, {
            body: `<?xml version="1.0" encoding="utf-8" ?>
<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:${scope}/></D:lockscope><D:locktype><D:write/></D:locktype>${ownerXml}</D:lockinfo>`,
            headers: {
                'Content-Type': 'application/xml; charset=utf-8',
                ...(timeout && { Timeout: timeout }),
                ...headers,
            },
        });
    }

    function lockTokenOf(res: Response): string {
        expect(res.status).toBeLessThan(300);
        return (res.headers.get('Lock-Token') ?? '').replace(/^</, '').replace(/>$/, '');
    }

    async function lockFile(name: string, ownerName = 'Alice'): Promise<{ token: string; url: string; body: string }> {
        const url = `${baseHref}/${name}`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'lockable' });
        const lock = await lockRequest(url, { owner: ownerName, timeout: 'Second-60' });
        expect(lock.status).toBe(200);
        return { token: lockTokenOf(lock), url, body: await lock.text() };
    }

    test('LOCK returns 200 + activelock body + Lock-Token header', async () => {
        const { token, body } = await lockFile('lock-basic.txt');
        expect(token).toMatch(/^urn:uuid:/);
        expect(body).toContain(`<D:activelock>`);
        expect(body).toContain(`<D:locktoken><D:href>${token}</D:href></D:locktoken>`);
    });

    test('PUT without If: <token> on locked file → 423', async () => {
        const { url } = await lockFile('lock-put-blocked.txt');
        const res = await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'change' });
        expect(res.status).toBe(423);
    });

    test('PUT with matching If: <token> succeeds', async () => {
        const { token, url } = await lockFile('lock-put-allowed.txt');
        const res = await webdavRequest(ctx.alice.user.email, 'PUT', url, {
            body: 'change',
            headers: { If: `(<${token}>)` },
        });
        expect(res.status).toBe(204);
    });

    test('LOCK refresh takes the lifetime it asks for', async () => {
        const { token, url } = await lockFile('lock-refresh.txt');
        const refresh = await webdavRequest(ctx.alice.user.email, 'LOCK', url, {
            headers: { If: `(<${token}>)`, Timeout: 'Second-120' },
        });
        expect(refresh.status).toBe(200);
        const body = await refresh.text();
        expect(body).toContain(token);
        // The lock was taken for 60 seconds.
        expect(Number(body.match(/Second-(\d+)/)?.[1])).toBeGreaterThan(60);
    });

    test('the owner comes back as the XML the client sent, in the LOCK answer and in lockdiscovery', async () => {
        const url = `${baseHref}/lock-owner-xml.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        const lock = await lockRequest(url, { owner: 'Alice' });
        expect(lock.status).toBe(200);
        const find = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, { headers: { Depth: '0' } });
        for (const body of [await lock.text(), await find.text()]) {
            expect(body).toMatch(/<D:owner><D:href[^>]*>mailto:Alice@example\.com<\/D:href><\/D:owner>/);
        }
    });

    test('a LOCK body that is not well-formed → 400, and no lock is taken', async () => {
        const url = `${baseHref}/lock-malformed.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        const res = await webdavRequest(ctx.alice.user.email, 'LOCK', url, {
            body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope>',
        });
        expect(res.status).toBe(400);
        expect((await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'y' })).status).toBe(204);
    });

    test('a LOCK whose root is not DAV:lockinfo → 400, and no lock is taken', async () => {
        const url = `${baseHref}/lock-root.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        for (const body of [
            '<lockinfo><lockscope><exclusive/></lockscope><locktype><write/></locktype></lockinfo>',
            '<F:lockinfo xmlns:F="urn:foreign" xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></F:lockinfo>',
        ]) {
            expect((await webdavRequest(ctx.alice.user.email, 'LOCK', url, { body })).status).toBe(400);
        }
        expect((await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'y' })).status).toBe(204);
    });

    test('a text-only owner comes back as text, character references decoded', async () => {
        const url = `${baseHref}/lock-owner-text.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        const res = await webdavRequest(ctx.alice.user.email, 'LOCK', url, {
            body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner>Alice &#65536; &lt;a&gt;</D:owner></D:lockinfo>',
        });
        expect(res.status).toBe(200);
        const prop = parseXml(await res.text());
        const lockdiscovery = prop && xmlChild(prop, 'DAV:', 'lockdiscovery');
        const activelock = lockdiscovery && xmlChild(lockdiscovery, 'DAV:', 'activelock');
        const owner = activelock && xmlChild(activelock, 'DAV:', 'owner');
        expect(owner?.children).toEqual(['Alice \u{10000} <a>']);
    });

    test('a shared lockscope under another prefix for DAV: is shared', async () => {
        const url = `${baseHref}/lock-shared-prefix.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        const body =
            '<x:lockinfo xmlns:x="DAV:"><x:lockscope><x:shared/></x:lockscope><x:locktype><x:write/></x:locktype></x:lockinfo>';
        const first = await webdavRequest(ctx.alice.user.email, 'LOCK', url, { body });
        expect(first.status).toBe(200);
        expect(await first.text()).toContain('<D:lockscope><D:shared/></D:lockscope>');
        expect((await webdavRequest(ctx.alice.user.email, 'LOCK', url, { body })).status).toBe(200);
    });

    // Every child re-declares the long URI it uses, so a body under the cap serializes to an owner many times its size.
    test('an owner that serializes past the body cap → 400, and no lock is taken', async () => {
        const url = `${baseHref}/lock-owner-big.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        const uri = `urn:${'a'.repeat(30_000)}`;
        const body = `<D:lockinfo xmlns:D="DAV:" xmlns:a="${uri}"><D:lockscope><D:shared/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner>${'<a:x/>'.repeat(34)}</D:owner></D:lockinfo>`;
        expect(body.length).toBeLessThan(65_536);
        expect((await webdavRequest(ctx.alice.user.email, 'LOCK', url, { body })).status).toBe(400);
        expect((await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'y' })).status).toBe(204);
    });

    test('UNLOCK with mismatched token → 409', async () => {
        const { url } = await lockFile('lock-unlock-mismatch.txt');
        const res = await webdavRequest(ctx.alice.user.email, 'UNLOCK', url, {
            headers: { 'Lock-Token': '<urn:uuid:nonexistent>' },
        });
        expect(res.status).toBe(409);
    });

    test('PROPFIND on locked resource shows active lock', async () => {
        const { token, url } = await lockFile('lock-propfind.txt');
        const res = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, {
            headers: { Depth: '0' },
        });
        const body = await res.text();
        expect(body).toContain('<D:lockdiscovery>');
        expect(body).toContain(token);
    });

    test('UNLOCK with matching token → 204', async () => {
        const { token, url } = await lockFile('lock-unlock-ok.txt');
        const res = await webdavRequest(ctx.alice.user.email, 'UNLOCK', url, {
            headers: { 'Lock-Token': `<${token}>` },
        });
        expect(res.status).toBe(204);
    });

    test('DELETE releases the source lock from LockManager', async () => {
        const { token, url } = await lockFile('lock-delete-release.txt');
        const home = await getHome(ctx.alice.user.id);
        const path = await home.drive.resolvePath(mountId, `${runPath}/lock-delete-release.txt`);
        if (!path) throw new Error('expected the file');
        const pathId = path.id;
        expect(home.drive.lockManager.listForPath(pathId)).toHaveLength(1);
        const del = await webdavRequest(ctx.alice.user.email, 'DELETE', url, {
            headers: { If: `(<${token}>)` },
        });
        expect(del.status).toBe(204);
        expect(home.drive.lockManager.listForPath(pathId)).toHaveLength(0);
    });

    // The bytes go into the file at the destination, and the source is deleted for good, rows and all.
    test('a MOVE over a file releases the lock on the source', async () => {
        const { token, url } = await lockFile('lock-move-over-source.txt');
        await webdavRequest(ctx.alice.user.email, 'PUT', `${baseHref}/lock-move-over-dest.txt`, { body: 'kept' });
        const drive = (await getHome(ctx.alice.user.id)).drive;
        const source = await drive.resolvePath(mountId, `${runPath}/lock-move-over-source.txt`);
        if (!source) throw new Error('expected the source');

        const move = await webdavRequest(ctx.alice.user.email, 'MOVE', url, {
            headers: {
                Destination: `http://localhost${baseHref}/lock-move-over-dest.txt`,
                Overwrite: 'T',
                If: `(<${token}>)`,
            },
        });
        expect(move.status).toBe(204);
        expect(await drive.getPath(mountId, source.id)).toBeNull();
        expect(drive.lockManager.listForPath(source.id)).toEqual([]);
    });

    // Office saves a new file by locking its name before the first PUT (RFC 4918 §7.3).
    test('LOCK on a new name creates an empty file it locks → 201, and a PUT with the token writes it', async () => {
        const url = `${baseHref}/lock-new-name.docx`;
        const lock = await lockRequest(url);
        expect(lock.status).toBe(201);
        const token = lockTokenOf(lock);
        expect(token).toMatch(/^urn:uuid:/);
        const get = await webdavRequest(ctx.alice.user.email, 'GET', url);
        expect(`${get.status} ${await get.text()}`).toBe('200 ');
        expect((await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'saved' })).status).toBe(423);
        const put = await webdavRequest(ctx.alice.user.email, 'PUT', url, {
            body: 'saved',
            headers: { If: `(<${token}>)` },
        });
        expect(put.status).toBe(204);
        expect(await (await webdavRequest(ctx.alice.user.email, 'GET', url)).text()).toBe('saved');
    });

    test('LOCK on a new name under a missing folder → 409, and nothing is created', async () => {
        expect((await lockRequest(`${baseHref}/lock-no-such-dir/new.txt`)).status).toBe(409);
        expect((await webdavRequest(ctx.alice.user.email, 'GET', `${baseHref}/lock-no-such-dir`)).status).toBe(404);
    });

    test('a lock refresh on a missing name → 404, and nothing is created', async () => {
        const url = `${baseHref}/lock-refresh-missing.txt`;
        const res = await webdavRequest(ctx.alice.user.email, 'LOCK', url, { headers: { If: '(<urn:uuid:none>)' } });
        expect(res.status).toBe(404);
        expect((await webdavRequest(ctx.alice.user.email, 'GET', url)).status).toBe(404);
    });

    test('LOCK on a new name in a folder Bob may only read → 403, and nothing is created', async () => {
        const folderHref = `${baseHref}/lock-read-only-for-bob`;
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', folderHref)).status).toBe(201);
        const folder = await (await getHome(ctx.alice.user.id)).drive.resolvePath(
            mountId,
            `${runPath}/lock-read-only-for-bob`,
        );
        if (!folder) throw new Error('expected the folder');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${folder.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        expect((await lockRequest(`${folderHref}/bob.txt`, { email: ctx.bob.user.email })).status).toBe(403);
        expect((await webdavRequest(ctx.alice.user.email, 'GET', `${folderHref}/bob.txt`)).status).toBe(404);
    });

    test("a reader's refresh of a lock → 403", async () => {
        const folderHref = `${baseHref}/lock-refresh-reader`;
        expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', folderHref)).status).toBe(201);
        const folder = await (await getHome(ctx.alice.user.id)).drive.resolvePath(
            mountId,
            `${runPath}/lock-refresh-reader`,
        );
        if (!folder) throw new Error('expected the folder');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${folder.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const { token, url } = await lockFile('lock-refresh-reader/alice.txt');
        const refresh = await webdavRequest(ctx.bob.user.email, 'LOCK', url, { headers: { If: `(<${token}>)` } });
        expect(refresh.status).toBe(403);
    });

    describe('in a folder Alice shares with Bob to write', () => {
        let folderHref: string;

        beforeAll(async () => {
            folderHref = `${baseHref}/lock-shared-with-bob`;
            expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', folderHref)).status).toBe(201);
            const folder = await (await getHome(ctx.alice.user.id)).drive.resolvePath(
                mountId,
                `${runPath}/lock-shared-with-bob`,
            );
            if (!folder) throw new Error('expected the folder');
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${folder.id}/acl`, {
                add: [{ id: ctx.bob.user.email, read: true, write: true }],
            });
        });

        test("Bob with Alice's token can neither lock nor write under her exclusive lock", async () => {
            const url = `${folderHref}/alice-exclusive.txt`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            const token = lockTokenOf(await lockRequest(url));
            const headers = { If: `(<${token}>)` };
            expect((await lockRequest(url, { email: ctx.bob.user.email, headers })).status).toBe(423);
            const put = await webdavRequest(ctx.bob.user.email, 'PUT', url, { body: 'bob', headers });
            expect(put.status).toBe(423);
            expect(await (await webdavRequest(ctx.alice.user.email, 'GET', url)).text()).toBe('alice');
        });

        test("Bob's UNLOCK of Alice's lock, with her token, is a 403 and her lock stays", async () => {
            const url = `${folderHref}/alice-unlock.txt`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            const token = lockTokenOf(await lockRequest(url));
            const unlock = await webdavRequest(ctx.bob.user.email, 'UNLOCK', url, {
                headers: { 'Lock-Token': `<${token}>` },
            });
            expect(unlock.status).toBe(403);
            expect((await webdavRequest(ctx.bob.user.email, 'PUT', url, { body: 'bob' })).status).toBe(423);
            expect(await (await webdavRequest(ctx.alice.user.email, 'GET', url)).text()).toBe('alice');
        });

        test("Bob's PROPPATCH of a file Alice locked is a 423, and stores nothing", async () => {
            const url = `${folderHref}/alice-props.txt`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            lockTokenOf(await lockRequest(url));
            const proppatch = await webdavRequest(ctx.bob.user.email, 'PROPPATCH', url, {
                body: '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:z"><D:set><D:prop><Z:tag>bob</Z:tag></D:prop></D:set></D:propertyupdate>',
            });
            expect(proppatch.status).toBe(423);
            const find = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, { headers: { Depth: '0' } });
            expect(await find.text()).not.toContain('urn:z');
        });

        async function namesStarting(prefix: string): Promise<string[]> {
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const folder = await drive.resolvePath(mountId, `${runPath}/lock-shared-with-bob`);
            if (!folder) throw new Error('expected the folder');
            const names = (await drive.getFolderContents(mountId, folder.id)).map((path) => path.name);
            return names.filter((name) => name.startsWith(prefix));
        }

        test('of two LOCKs on one new name at once, one creates and locks the file and the other is a 409', async () => {
            const pathStr = `${runPath}/lock-shared-with-bob/race-new.docx`;
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const answers = await whenAllFindMissing(
                drive,
                pathStr,
                [ctx.alice.user, ctx.bob.user].map((user) => async () => ({
                    userId: user.id,
                    status: (
                        await lockRequest(`/webdav/${ctx.alice.user.id}/${mountId}${pathStr}`, { email: user.email })
                    ).status,
                })),
            );

            expect(answers.map((answer) => answer.status).toSorted()).toEqual([201, 409]);
            expect(await namesStarting('race-new')).toEqual(['race-new.docx']);
            const file = await drive.resolvePath(mountId, pathStr);
            if (!file) throw new Error('expected the file');
            const winner = answers.find((answer) => answer.status === 201);
            expect(drive.lockManager.listForPath(file.id).map((lock) => lock.userId)).toEqual([winner?.userId ?? '']);
        });

        test('of a LOCK and a PUT on one new name at once, one creates the file and the other is a 409', async () => {
            const pathStr = `${runPath}/lock-shared-with-bob/race-lock-put.docx`;
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const statuses = await whenAllFindMissing(drive, pathStr, [
                async () => (await lockRequest(`/webdav/${ctx.alice.user.id}/${mountId}${pathStr}`)).status,
                async () =>
                    (
                        await webdavRequest(
                            ctx.bob.user.email,
                            'PUT',
                            `/webdav/${ctx.alice.user.id}/${mountId}${pathStr}`,
                            { body: 'bob' },
                        )
                    ).status,
            ]);

            expect(statuses.toSorted()).toEqual([201, 409]);
            expect(await namesStarting('race-lock-put')).toEqual(['race-lock-put.docx']);
        });

        test('a LOCK on a name another LOCK just created locks that file or is a 423, and creates nothing', async () => {
            const url = `${folderHref}/locked-twice.docx`;
            expect((await lockRequest(url, { scope: 'shared' })).status).toBe(201);
            expect((await lockRequest(url, { scope: 'shared', email: ctx.bob.user.email })).status).toBe(200);
            expect((await lockRequest(url, { email: ctx.bob.user.email })).status).toBe(423);
            expect(await namesStarting('locked-twice')).toEqual(['locked-twice.docx']);
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const file = await drive.resolvePath(mountId, `${runPath}/lock-shared-with-bob/locked-twice.docx`);
            if (!file) throw new Error('expected the file');
            expect(drive.lockManager.listForPath(file.id)).toHaveLength(2);
        });

        test('of two shared locks, each holder writes with their own token, and nobody without one', async () => {
            const url = `${folderHref}/both-shared.txt`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'start' });
            expect((await lockRequest(url, { scope: 'shared' })).status).toBe(200);
            const bobToken = lockTokenOf(await lockRequest(url, { scope: 'shared', email: ctx.bob.user.email }));
            expect((await webdavRequest(ctx.bob.user.email, 'PUT', url, { body: 'bob' })).status).toBe(423);
            const put = await webdavRequest(ctx.bob.user.email, 'PUT', url, {
                body: 'bob',
                headers: { If: `(<${bobToken}>)` },
            });
            expect(put.status).toBe(204);
        });

        test("Alice's own token does not pass Bob's shared lock for an exclusive one, and his lock stays", async () => {
            const url = `${folderHref}/shared-then-exclusive.txt`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'start' });
            const aliceToken = lockTokenOf(await lockRequest(url, { scope: 'shared' }));
            const bobToken = lockTokenOf(await lockRequest(url, { scope: 'shared', email: ctx.bob.user.email }));
            expect((await lockRequest(url, { headers: { If: `(<${aliceToken}>)` } })).status).toBe(423);
            const put = await webdavRequest(ctx.bob.user.email, 'PUT', url, {
                body: 'bob',
                headers: { If: `(<${bobToken}>)` },
            });
            expect(put.status).toBe(204);
        });

        test("a LOCK on a folder is refused over another user's lock on a file inside it", async () => {
            const inner = `${folderHref}/locked-inside`;
            expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', inner)).status).toBe(201);
            const url = `${inner}/report.docx`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            const token = lockTokenOf(await lockRequest(url));
            expect((await lockRequest(inner, { email: ctx.bob.user.email })).status).toBe(423);
            expect((await lockRequest(inner, { email: ctx.bob.user.email, headers: { Depth: '0' } })).status).toBe(200);
            const put = await webdavRequest(ctx.alice.user.email, 'PUT', url, {
                body: 'saved',
                headers: { If: `(<${token}>)` },
            });
            expect(put.status).toBe(204);
        });

        // RFC 4918 §9.6.1 and §9.9.2: a folder can't go while a member of it can't.
        test("a DELETE, a MOVE or an overwrite of a folder is a 423 over another user's lock inside it", async () => {
            const inner = `${folderHref}/locked-member`;
            const other = `${folderHref}/locked-member-other`;
            for (const href of [inner, other]) {
                expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', href)).status).toBe(201);
            }
            const url = `${inner}/report.docx`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            const token = lockTokenOf(await lockRequest(url));
            const over = { Destination: `http://localhost${inner}`, Overwrite: 'T' };
            const writes: [string, string, Record<string, string>][] = [
                ['DELETE', inner, {}],
                ['DELETE', inner, { If: `(<${token}>)` }],
                ['MOVE', inner, { Destination: `http://localhost${folderHref}/locked-member-moved` }],
                ['MOVE', other, over],
                ['COPY', other, over],
            ];
            for (const [method, href, headers] of writes) {
                const res = await webdavRequest(ctx.bob.user.email, method, href, { headers });
                expect(`${method} ${res.status}`).toBe(`${method} 423`);
            }
            expect((await webdavRequest(ctx.alice.user.email, 'DELETE', inner)).status).toBe(423);
            const put = await webdavRequest(ctx.alice.user.email, 'PUT', url, {
                body: 'saved',
                headers: { If: `(<${token}>)` },
            });
            expect(put.status).toBe(204);
            expect((await webdavRequest(ctx.alice.user.email, 'GET', other)).status).toBe(405);
        });

        test("a DELETE of a folder is a 423 over another user's lock taken inside it while the check reads", async () => {
            const inner = `${folderHref}/locked-during-check`;
            expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', inner)).status).toBe(201);
            await webdavRequest(ctx.alice.user.email, 'PUT', `${inner}/a.docx`, { body: 'alice' });
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const file = await drive.resolvePath(mountId, `${runPath}/lock-shared-with-bob/locked-during-check/a.docx`);
            if (!file) throw new Error('expected the file');
            const ancestorIds = drive.ancestorIds.bind(drive);
            const spy = spyOn(drive, 'ancestorIds').mockImplementationOnce(async (...args) => {
                lockTokenOf(await lockRequest(`${inner}/a.docx`, { email: ctx.bob.user.email }));
                return ancestorIds(...args);
            });
            try {
                expect((await webdavRequest(ctx.alice.user.email, 'DELETE', inner)).status).toBe(423);
            } finally {
                spy.mockRestore();
            }
            expect(drive.lockManager.listForPath(file.id)).toHaveLength(1);
        });

        test('a DELETE of a folder passes the locks inside it with the token of each', async () => {
            const inner = `${folderHref}/locked-twice-inside`;
            expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', inner)).status).toBe(201);
            const tokens: string[] = [];
            for (const name of ['a.docx', 'b.docx']) {
                await webdavRequest(ctx.alice.user.email, 'PUT', `${inner}/${name}`, { body: 'alice' });
                tokens.push(lockTokenOf(await lockRequest(`${inner}/${name}`)));
            }
            const remove = (ifHeader: string) =>
                webdavRequest(ctx.alice.user.email, 'DELETE', inner, { headers: { If: ifHeader } });
            expect((await remove(`(<${tokens[0]}>)`)).status).toBe(423);
            expect((await remove(`(<${tokens[0]}>) (<${tokens[1]}>)`)).status).toBe(204);
        });

        test('a trash or a move of a folder releases the locks at and under it, and none beside it', async () => {
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const lockedIn = async (folder: string): Promise<string[]> => {
                const href = `${folderHref}/${folder}`;
                expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', href)).status).toBe(201);
                expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', `${href}/deep`)).status).toBe(201);
                await webdavRequest(ctx.alice.user.email, 'PUT', `${href}/deep/a.docx`, { body: 'alice' });
                lockTokenOf(await lockRequest(`${href}/deep/a.docx`));
                lockTokenOf(await lockRequest(href, { headers: { Depth: '0' } }));
                const resolve = (sub: string) =>
                    drive.resolvePath(mountId, `${runPath}/lock-shared-with-bob/${folder}${sub}`);
                return [(await resolve(''))?.id ?? '', (await resolve('/deep/a.docx'))?.id ?? ''];
            };
            const [trashedId, trashedFileId] = await lockedIn('trashed-with-locks');
            const [movedId, movedFileId] = await lockedIn('moved-with-locks');
            const [besideId, besideFileId] = await lockedIn('beside-with-locks');

            expect(
                (await driveTrash(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, [trashedId])).status,
            ).toBe(200);
            await driveMove(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, [movedId], runFolderId);

            for (const id of [trashedId, trashedFileId, movedId, movedFileId]) {
                expect(drive.lockManager.listForPath(id)).toHaveLength(0);
            }
            for (const id of [besideId, besideFileId]) expect(drive.lockManager.listForPath(id)).toHaveLength(1);
        });

        test('a move or a rename in the Drive app releases the lock on the file', async () => {
            const url = `${folderHref}/moved-in-app.docx`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            lockTokenOf(await lockRequest(url));
            const drive = (await getHome(ctx.alice.user.id)).drive;
            const file = await drive.resolvePath(mountId, `${runPath}/lock-shared-with-bob/moved-in-app.docx`);
            if (!file) throw new Error('expected the file');
            expect(drive.lockManager.listForPath(file.id)).toHaveLength(1);
            await driveMove(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, [file.id], runFolderId);
            expect((await drive.getPath(mountId, file.id))?.parentId).toBe(runFolderId);
            expect(drive.lockManager.listForPath(file.id)).toHaveLength(0);

            lockTokenOf(await lockRequest(`${baseHref}/moved-in-app.docx`));
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${file.id}/rename`, {
                newName: 'renamed-in-app.docx',
            });
            expect((await drive.getPath(mountId, file.id))?.name).toBe('renamed-in-app.docx');
            expect(drive.lockManager.listForPath(file.id)).toHaveLength(0);
        });

        test('a refresh by another user with the token, or at another URL, is a 412 and extends nothing', async () => {
            const url = `${folderHref}/refresh-own-only.txt`;
            const otherUrl = `${folderHref}/refresh-other.txt`;
            await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'alice' });
            await webdavRequest(ctx.alice.user.email, 'PUT', otherUrl, { body: 'other' });
            const token = lockTokenOf(await lockRequest(url, { timeout: 'Second-60' }));
            const refresh = (email: string, at: string) =>
                webdavRequest(email, 'LOCK', at, { headers: { If: `(<${token}>)`, Timeout: 'Second-3600' } });
            expect((await refresh(ctx.bob.user.email, url)).status).toBe(412);
            expect((await refresh(ctx.alice.user.email, otherUrl)).status).toBe(412);
            const find = await webdavRequest(ctx.alice.user.email, 'PROPFIND', url, { headers: { Depth: '0' } });
            const seconds = (await find.text()).match(/<D:timeout>Second-(\d+)<\/D:timeout>/)?.[1];
            expect(Number(seconds)).toBeLessThanOrEqual(60);
            expect((await refresh(ctx.alice.user.email, url)).status).toBe(200);
        });

        test('a LOCK on a new name in a folder another user locked is a 423, as a PUT is, and creates nothing', async () => {
            const inner = `${folderHref}/bob-locked-folder`;
            expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', inner)).status).toBe(201);
            lockTokenOf(await lockRequest(inner, { email: ctx.bob.user.email, headers: { Depth: '0' } }));
            const put = await webdavRequest(ctx.alice.user.email, 'PUT', `${inner}/put.docx`, { body: 'x' });
            expect(put.status).toBe(423);
            expect((await lockRequest(`${inner}/new.docx`)).status).toBe(423);
            expect((await webdavRequest(ctx.alice.user.email, 'GET', `${inner}/new.docx`)).status).toBe(404);
        });
    });

    // Bob reads from `inner` down, so the folder Alice locks is above everything he can see.
    describe('in a folder Alice shares with Bob, under a folder she does not share', () => {
        // An unshared folder `name` holding `inner`, which Alice shares with Bob to write.
        async function sharedBelowUnshared(name: string): Promise<{ outerHref: string; innerHref: string }> {
            const outerHref = `${baseHref}/${name}`;
            const innerHref = `${outerHref}/inner`;
            for (const href of [outerHref, innerHref]) {
                expect((await webdavRequest(ctx.alice.user.email, 'MKCOL', href)).status).toBe(201);
            }
            const inner = await (await getHome(ctx.alice.user.id)).drive.resolvePath(
                mountId,
                `${runPath}/${name}/inner`,
            );
            if (!inner) throw new Error('expected the folder');
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${inner.id}/acl`, {
                add: [{ id: ctx.bob.user.email, read: true, write: true }],
            });
            await webdavRequest(ctx.alice.user.email, 'PUT', `${innerHref}/report.txt`, { body: 'alice' });
            return { outerHref, innerHref };
        }

        test('with no lock above, Bob writes and locks', async () => {
            const { innerHref } = await sharedBelowUnshared('no-lock-above');
            const url = `${innerHref}/bob-free.txt`;
            expect((await webdavRequest(ctx.bob.user.email, 'PUT', url, { body: 'bob' })).status).toBe(201);
            const token = lockTokenOf(await lockRequest(url, { email: ctx.bob.user.email }));
            const unlock = await webdavRequest(ctx.bob.user.email, 'UNLOCK', url, {
                headers: { 'Lock-Token': `<${token}>` },
            });
            expect(unlock.status).toBe(204);
        });

        describe('while Alice holds a depth-infinity lock on the folder above', () => {
            let innerHref: string;
            let aliceToken: string;

            beforeAll(async () => {
                const folders = await sharedBelowUnshared('lock-above-share');
                innerHref = folders.innerHref;
                aliceToken = lockTokenOf(await lockRequest(folders.outerHref));
            });

            test('every write of Bob is the 423 Alice gets without her token, and changes nothing', async () => {
                const report = `${innerHref}/report.txt`;
                const proppatch = {
                    body: '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:z"><D:set><D:prop><Z:tag>x</Z:tag></D:prop></D:set></D:propertyupdate>',
                };
                const move = { headers: { Destination: `http://localhost${innerHref}/moved.txt` } };
                const writes: [string, string, { body?: string; headers?: Record<string, string> }][] = [
                    ['PUT', report, { body: 'bob' }],
                    ['PUT', report, { body: 'bob', headers: { If: `(<${aliceToken}>)` } }],
                    ['PUT', `${innerHref}/bob-new.txt`, { body: 'bob' }],
                    ['MKCOL', `${innerHref}/bob-dir`, {}],
                    ['DELETE', report, {}],
                    ['PROPPATCH', report, proppatch],
                    ['MOVE', report, move],
                ];
                const before = await (await webdavRequest(ctx.alice.user.email, 'GET', report)).text();
                const asAlice = await webdavRequest(ctx.alice.user.email, 'PUT', report, { body: 'no token' });
                const locked = `423 ${await asAlice.text()}`;
                for (const [method, url, options] of writes) {
                    const res = await webdavRequest(ctx.bob.user.email, method, url, options);
                    expect(`${method} ${res.status} ${await res.text()}`).toBe(`${method} ${locked}`);
                }
                expect(await (await webdavRequest(ctx.alice.user.email, 'GET', report)).text()).toBe(before);
                for (const name of ['bob-new.txt', 'bob-dir', 'moved.txt']) {
                    expect((await webdavRequest(ctx.alice.user.email, 'GET', `${innerHref}/${name}`)).status).toBe(404);
                }
            });

            test("Bob's LOCK on a file or a new name is a 423, so her token never passes a lock of his", async () => {
                const report = `${innerHref}/report.txt`;
                for (const scope of ['exclusive', 'shared'] as const) {
                    expect((await lockRequest(report, { scope, email: ctx.bob.user.email })).status).toBe(423);
                }
                const created = `${innerHref}/bob-locked-new.docx`;
                expect((await lockRequest(created, { email: ctx.bob.user.email })).status).toBe(423);
                expect((await webdavRequest(ctx.alice.user.email, 'GET', created)).status).toBe(404);
            });

            test('Alice with her token writes below her lock', async () => {
                const headers = { If: `(<${aliceToken}>)` };
                const put = (name: string) =>
                    webdavRequest(ctx.alice.user.email, 'PUT', `${innerHref}/${name}`, { body: 'saved', headers });
                expect((await put('report.txt')).status).toBe(204);
                expect((await put('alice-new.txt')).status).toBe(201);
            });
        });
    });

    test('a 33rd shared lock on one path → 423', async () => {
        const url = `${baseHref}/lock-shared-cap.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        for (let i = 0; i < 32; i++) expect((await lockRequest(url, { scope: 'shared' })).status).toBe(200);
        expect((await lockRequest(url, { scope: 'shared' })).status).toBe(423);
    });

    test('LOCK body over 64KB → 413', async () => {
        const url = `${baseHref}/lock-big-body.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        expect((await lockRequest(url, { owner: 'a'.repeat(70_000) })).status).toBe(413);
    });

    test('LOCK with absurd Timeout is capped to 24h', async () => {
        const url = `${baseHref}/lock-timeout-cap.txt`;
        await webdavRequest(ctx.alice.user.email, 'PUT', url, { body: 'x' });
        const res = await lockRequest(url, { owner: 'alice', timeout: 'Second-2147483647' });
        expect(res.status).toBe(200);
        const body = await res.text();
        const seconds = Number(body.match(/<D:timeout>Second-(\d+)<\/D:timeout>/)?.[1]);
        expect(seconds).toBeLessThanOrEqual(86_400);
        expect(seconds).toBeGreaterThan(86_000);
    });
});
