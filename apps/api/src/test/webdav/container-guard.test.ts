import { beforeAll, describe, expect, test } from 'bun:test';
import type { ChatMessage } from '@workspace/lib/types/chat';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { TestContext } from '../setup';
import { chatPost, driveGetList, drivePost, firstMountId, getTestContext } from '../setup';
import { runFolder, webdavRequest } from './setup';

// WebDAV follows the drive's rule for a document: a client may PUT or COPY a new file into its media/, and every other
// write inside it is the drive's one 423, but for the delete of a chat's file that no message names.
describe('WebDAV writes inside a document', () => {
    let ctx: TestContext;
    let mountId: string;
    let baseHref: string;
    let docName: string;
    let docPath: string;
    let rootId: string;
    const email = () => ctx.alice.user.email;
    const dest = (path: string) => ({ headers: { Destination: `http://localhost${path}` } });
    const createDoc = async (fileName: string): Promise<string> =>
        (
            await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${rootId}/create/doc`,
                { fileName },
            )
        ).name;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = await firstMountId(ctx.alice.user.sessionToken, ctx.alice.user.id);
        const run = await runFolder(email(), ctx.alice.user.id, mountId);
        baseHref = run.href;
        rootId = run.id;
        docName = await createDoc('GuardTest');
        docPath = `${baseHref}/${docName}`;
        expect((await webdavRequest(email(), 'PUT', `${baseHref}/outside.txt`, { body: 'out' })).status).toBe(201);
        expect((await webdavRequest(email(), 'MKCOL', `${baseHref}/Outside/`)).status).toBe(201);
    });

    test('PUT of a new file into media/ succeeds', async () => {
        const res = await webdavRequest(email(), 'PUT', `${docPath}/media/new.txt`, { body: 'hello' });
        expect(res.status).toBe(201);
        const got = await webdavRequest(email(), 'GET', `${docPath}/media/new.txt`);
        expect(await got.text()).toBe('hello');
    });

    test('COPY of a new file into media/ succeeds', async () => {
        const res = await webdavRequest(
            email(),
            'COPY',
            `${baseHref}/outside.txt`,
            dest(`${docPath}/media/copied.txt`),
        );
        expect(res.status).toBe(201);
        const got = await webdavRequest(email(), 'GET', `${docPath}/media/copied.txt`);
        expect(await got.text()).toBe('out');
    });

    // An existing file is never moved in: it would be trapped there, and nothing in the document names it.
    test('MOVE of a file into media/ is a 423 and leaves the source where it was', async () => {
        expect((await webdavRequest(email(), 'PUT', `${baseHref}/into-media.txt`, { body: 'mine' })).status).toBe(201);
        const outcomes: string[] = [];
        for (const name of ['into-media.txt', 'renamed.txt']) {
            const res = await webdavRequest(
                email(),
                'MOVE',
                `${baseHref}/into-media.txt`,
                dest(`${docPath}/media/${name}`),
            );
            outcomes.push(`${res.status} ${await res.text()}`);
            expect((await webdavRequest(email(), 'GET', `${docPath}/media/${name}`)).status).toBe(404);
        }
        expect(outcomes).toEqual(Array(2).fill('423 Cannot change the inside of a document'));
        const source = await webdavRequest(email(), 'GET', `${baseHref}/into-media.txt`);
        expect(await source.text()).toBe('mine');
    });

    test('every other write inside the document is one 423', async () => {
        expect((await webdavRequest(email(), 'PUT', `${docPath}/media/kept.txt`, { body: 'kept' })).status).toBe(201);
        const proppatch = `<?xml version="1.0"?><D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:x"><D:set><D:prop><Z:a>1</Z:a></D:prop></D:set></D:propertyupdate>`;
        const writes: Record<string, Response> = {
            'PUT into the document': await webdavRequest(email(), 'PUT', `${docPath}/intruder.txt`, { body: 'x' }),
            'PUT into chat/': await webdavRequest(email(), 'PUT', `${docPath}/chat/intruder.txt`, { body: 'x' }),
            'PUT over data.db': await webdavRequest(email(), 'PUT', `${docPath}/data.db`, { body: 'x' }),
            'PUT over a media file': await webdavRequest(email(), 'PUT', `${docPath}/media/kept.txt`, { body: 'x' }),
            'MKCOL in the document': await webdavRequest(email(), 'MKCOL', `${docPath}/Sub/`),
            'MKCOL in media/': await webdavRequest(email(), 'MKCOL', `${docPath}/media/Sub/`),
            'DELETE data.db': await webdavRequest(email(), 'DELETE', `${docPath}/data.db`),
            'DELETE a media file': await webdavRequest(email(), 'DELETE', `${docPath}/media/kept.txt`),
            'MOVE data.db out': await webdavRequest(email(), 'MOVE', `${docPath}/data.db`, dest(`${baseHref}/x.db`)),
            'MOVE a file in': await webdavRequest(
                email(),
                'MOVE',
                `${baseHref}/outside.txt`,
                dest(`${docPath}/outside.txt`),
            ),
            'COPY a file in': await webdavRequest(
                email(),
                'COPY',
                `${baseHref}/outside.txt`,
                dest(`${docPath}/chat/outside.txt`),
            ),
            'COPY a folder into media/': await webdavRequest(
                email(),
                'COPY',
                `${baseHref}/Outside/`,
                dest(`${docPath}/media/Outside/`),
            ),
            'PROPPATCH data.db': await webdavRequest(email(), 'PROPPATCH', `${docPath}/data.db`, { body: proppatch }),
            'LOCK a new name in the document': await webdavRequest(email(), 'LOCK', `${docPath}/intruder-lock.txt`, {
                body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>',
            }),
        };
        const outcomes: Record<string, string> = {};
        for (const [write, res] of Object.entries(writes)) outcomes[write] = `${res.status} ${await res.text()}`;
        expect(outcomes).toEqual(
            Object.fromEntries(
                Object.keys(writes).map((write) => [write, '423 Cannot change the inside of a document']),
            ),
        );
        const got = await webdavRequest(email(), 'GET', `${docPath}/media/kept.txt`);
        expect(await got.text()).toBe('kept');
        expect((await webdavRequest(email(), 'GET', `${docPath}/intruder-lock.txt`)).status).toBe(404);
        const names = (
            await driveGetList(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `folder/${rootId}`)
        ).map((path) => path.name);
        expect(names).toContain('outside.txt');
    });

    // The one exception, as in the REST API: a chat's own file goes once no message names it.
    test('DELETE takes a file of a chat that no message names, and refuses one that a message names', async () => {
        const { sessionToken, id } = ctx.alice.user;
        const chat = await drivePost<DrivePath>(sessionToken, id, mountId, `folder/${rootId}/create/chat`, {
            fileName: 'GuardChat',
        });
        const media = `${baseHref}/${chat.name}/media`;
        for (const name of ['named.txt', 'unnamed.txt']) {
            expect((await webdavRequest(email(), 'PUT', `${media}/${name}`, { body: name })).status).toBe(201);
        }
        await chatPost<ChatMessage>(sessionToken, id, mountId, `${chat.id}/messages`, {
            content: 'x',
            attachments: ['named.txt'],
        });
        const statuses: number[] = [];
        for (const name of ['named.txt', 'unnamed.txt']) {
            statuses.push((await webdavRequest(email(), 'DELETE', `${media}/${name}`)).status);
            statuses.push((await webdavRequest(email(), 'GET', `${media}/${name}`)).status);
        }
        expect(statuses).toEqual([423, 200, 204, 404]);
        const trash = await driveGetList(sessionToken, id, mountId, 'trash');
        expect(trash.map((path) => path.name)).not.toContain('unnamed.txt');
    });

    test('the document itself moves as a unit', async () => {
        const movingDoc = await createDoc('MovingDoc');
        expect(
            (await webdavRequest(email(), 'PUT', `${baseHref}/${movingDoc}/media/a.txt`, { body: 'a' })).status,
        ).toBe(201);
        expect((await webdavRequest(email(), 'MKCOL', `${baseHref}/Archive/`)).status).toBe(201);
        const moved = `${baseHref}/Archive/${movingDoc}`;
        const res = await webdavRequest(email(), 'MOVE', `${baseHref}/${movingDoc}`, dest(moved));
        expect(res.status).toBe(201);
        const verify = await webdavRequest(email(), 'GET', `${moved}/media/a.txt`);
        expect(`${verify.status} ${await verify.text()}`).toBe('200 a');
        expect((await webdavRequest(email(), 'GET', `${baseHref}/${movingDoc}/media/a.txt`)).status).toBe(404);
    });
});
