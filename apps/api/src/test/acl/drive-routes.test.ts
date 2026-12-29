import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as mailer from '../../lib/mailer/mailer';
import { buildDocxWithBody } from '../fixtures/golden-docx';
import { makeEml } from '../mail-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    app,
    authedRequest,
    driveGet,
    driveGetList,
    drivePost,
    drivePut,
    driveTrash,
    driveUpload,
    firstMountId,
    freshUser,
    getTestContext,
    TEST_PNG_BYTES,
} from '../setup';
import { eventually } from '../wait-test-helpers';

// Every route of Drive and its inline editor, called by someone who may only read the folder and by someone it is not
// shared with. The message of a refusal tells which check refused. The owner calls what a reader may not, so a refusal
// is never of a request that nobody could make.

const NO_READ = '403 No read permission';
const NO_WRITE = '403 No write permission';
const NOT_YOURS = '403 Access denied: ownerId does not match authenticated user';

// A folder of a fresh owner's that Bob may read, with a path for each kind of route and one for each that takes a path
// away.
type Shelf = {
    owner: TestUser;
    mountId: string;
    folderId: string;
    textId: string;
    imageId: string;
    vcardId: string;
    emlId: string;
    icsId: string;
    docxId: string;
    spareId: string;
    restoreId: string;
    purgeId: string;
    docId: string;
    snapshotName: string;
};

type PathName = Exclude<keyof Shelf, 'owner' | 'mountId' | 'snapshotName'>;

type Probe = {
    // What the URL names as :pathId, the text file unless the route needs another.
    path?: PathName;
    query?: string;
    json?: (shelf: Shelf) => object;
    body?: () => BodyInit;
    // What the route answers, `200` unless named.
    reader?: string;
    owner?: string;
    stranger: string;
};

const pick = (path: PathName) => (shelf: Shelf) => ({ ids: [shelf[path]] });
const readable = { stranger: NO_READ };
const writable = { reader: NO_WRITE, stranger: NO_WRITE };
const ownerOnly = (action: string) => {
    const refusal = `403 Only the drive owner can ${action}`;
    return { reader: refusal, stranger: refusal };
};
const byName = (action: string) => ({ reader: `403 ${action}`, stranger: `403 ${action}` });
const eachFails = (reason: string) => `200 failed: ${reason}`;
const WRONG_FORMAT = '400 Only .docx and .odt files can be imported into Docs';

const PROBES: Record<string, Probe> = {
    'GET /drive/:ownerId/mounts': { reader: NO_READ, stranger: NO_READ },
    'GET /drive/:ownerId/mime/:mimeType': { reader: NO_READ, stranger: NO_READ },
    'GET /drive/:ownerId/:mountId/mime/:mimeType': { reader: NO_READ, stranger: NO_READ },
    'GET /drive/:ownerId/recent': { owner: '200 []', reader: NOT_YOURS, stranger: NOT_YOURS },
    'GET /drive/:ownerId/shared/by-me': { reader: NOT_YOURS, stranger: NOT_YOURS },
    'GET /drive/:ownerId/shared/with-me': { owner: '200 []', reader: NOT_YOURS, stranger: NOT_YOURS },
    // The caller's own watches of that owner's paths, before the reader's POST below makes one. Only the owner has one.
    'GET /drive/:ownerId/watches': { reader: '200 []', stranger: '200 []' },
    'GET /drive/:ownerId/:mountId/path/:pathId/watch': {
        reader: '200 {"direct":false}',
        stranger: '200 {"direct":false}',
    },
    // Null, as the root is not shared.
    'GET /drive/:ownerId/:mountId/root': { reader: '200 ', stranger: '200 ' },

    'GET /drive/:ownerId/:mountId/folder/:pathId': { path: 'folderId', ...readable },
    'GET /drive/:ownerId/:mountId/file/:pathId': readable,
    'GET /drive/:ownerId/:mountId/file/:pathId/download': readable,
    'POST /drive/:ownerId/:mountId/path/download': { json: pick('textId'), ...readable },
    'GET /drive/:ownerId/:mountId/file/:pathId/versions': { path: 'docId', ...readable },
    'GET /drive/:ownerId/:mountId/path/:pathId': readable,
    'GET /drive/:ownerId/:mountId/path/:pathId/breadcrumb': { stranger: '200 []' },
    'GET /drive/:ownerId/:mountId/path/:pathId/effective-members': readable,
    'POST /drive/:ownerId/:mountId/path/:pathId/access-check': {
        json: () => ({ emails: ['dana@external.com'] }),
        ...readable,
    },
    'GET /drive/:ownerId/:mountId/path/:pathId/permissions': {
        reader: '200 {"canRead":true,"canWrite":false}',
        stranger: '200 {"canRead":false,"canWrite":false}',
    },
    'GET /drive/:ownerId/:mountId/path/:pathId/history': readable,
    'POST /drive/:ownerId/:mountId/path/:pathId/watch': readable,
    'GET /drive/:ownerId/:mountId/file/:pathId/embed/:fileName': readable,
    'GET /drive/:ownerId/:mountId/file/:pathId/preview': { path: 'imageId', ...readable },
    'GET /drive/:ownerId/:mountId/file/:pathId/text-preview': readable,
    'GET /drive/:ownerId/:mountId/file/:pathId/vcard-preview': { path: 'vcardId', ...readable },
    'GET /drive/:ownerId/:mountId/file/:pathId/eml-preview': { path: 'emlId', ...readable },
    'GET /drive/:ownerId/:mountId/file/:pathId/ics-preview': { path: 'icsId', ...readable },
    'GET /drive/:ownerId/:mountId/thumb/:fileName': { path: 'imageId', ...readable },
    'GET /drive/:ownerId/:mountId/file/:pathId/export/:format': { path: 'docId', ...readable },
    'GET /editor/:ownerId/:mountId/:pathId/content': readable,

    // Someone without access asks for it, and stops a watch after a share is gone.
    'POST /drive/:ownerId/:mountId/path/:pathId/request-access': { json: () => ({}), stranger: '200' },
    'DELETE /drive/:ownerId/:mountId/path/:pathId/watch': { stranger: '200' },

    'POST /drive/:ownerId/:mountId/folder/:pathId': {
        path: 'folderId',
        json: () => ({ folderName: 'Planted' }),
        ...writable,
    },
    'POST /drive/:ownerId/:mountId/folder/:pathId/create/:type': {
        path: 'folderId',
        json: () => ({ fileName: 'Planted' }),
        ...writable,
    },
    'POST /drive/:ownerId/:mountId/file/:pathId': {
        path: 'folderId',
        body: () => {
            const form = new FormData();
            form.append('file', new File(['planted'], 'planted.txt', { type: 'text/plain' }));
            return form;
        },
        reader: NO_WRITE,
        stranger: NO_READ,
    },
    'POST /drive/:ownerId/:mountId/path/copy': {
        json: (shelf) => ({
            ids: [shelf.textId],
            targetOwnerId: shelf.owner.id,
            targetMountId: shelf.mountId,
            targetParentId: shelf.folderId,
        }),
        reader: eachFails('No write permission on target folder'),
        stranger: eachFails('No read permission on source'),
    },
    'POST /drive/:ownerId/:mountId/path/compress': {
        json: pick('textId'),
        reader: NO_WRITE,
        stranger: NO_READ,
    },
    'PUT /drive/:ownerId/:mountId/path/:pathId/rename': { json: () => ({ newName: 'renamed.txt' }), ...writable },
    'PUT /drive/:ownerId/:mountId/path/move': {
        json: (shelf) => ({ ids: [shelf.textId], targetParentId: shelf.folderId }),
        reader: eachFails('No permission to move this item'),
        stranger: eachFails('No permission to move this item'),
    },
    'PUT /drive/:ownerId/:mountId/path/:pathId/acl': {
        json: () => ({ visibility: 'public-read' }),
        ...byName('No permission to change sharing'),
    },
    'POST /drive/:ownerId/:mountId/path/:pathId/email-collaborators': {
        json: () => ({ message: 'Hello', sendCopyToSelf: false }),
        ...byName('No permission to email collaborators'),
    },
    'POST /drive/:ownerId/:mountId/path/:pathId/history': {
        path: 'docId',
        json: () => ({ eventType: 'card-removed', details: { card: 'Planted', cardId: 'planted' } }),
        ...writable,
    },
    'PUT /editor/:ownerId/:mountId/:pathId/content': {
        json: () => ({ content: 'planted', force: true }),
        reader: NO_WRITE,
        stranger: NO_READ,
    },
    'POST /drive/:ownerId/:mountId/file/:pathId/convert/:targetType': {
        path: 'docxId',
        reader: NO_WRITE,
        stranger: NO_READ,
    },
    // The owner gets past the check, to a refusal of the format, so no document is read in a child process.
    'POST /drive/:ownerId/:mountId/file/:pathId/import': {
        path: 'docId',
        query: '?mode=replace&format=xlsx',
        body: () => 'not a workbook',
        owner: WRONG_FORMAT,
        reader: NO_WRITE,
        stranger: NO_READ,
    },
    'POST /drive/:ownerId/:mountId/file/:pathId/import-from-drive': {
        path: 'docId',
        json: (shelf) => ({
            sourceOwnerId: shelf.owner.id,
            sourceMountId: shelf.mountId,
            sourcePathId: shelf.textId,
            mode: 'replace',
        }),
        owner: WRONG_FORMAT,
        reader: NO_WRITE,
        stranger: NO_READ,
    },
    'POST /drive/:ownerId/:mountId/file/:pathId/versions/save': { path: 'docId', ...writable },
    'POST /drive/:ownerId/:mountId/file/:pathId/versions/:snapshotName/restore': { path: 'docId', ...writable },
    'DELETE /drive/:ownerId/:mountId/file/:pathId/versions': { path: 'docId', ...ownerOnly('delete version history') },
    'POST /drive/:ownerId/:mountId/path/delete': {
        json: pick('spareId'),
        reader: eachFails('No write permission'),
        stranger: eachFails('No write permission'),
    },
    'GET /drive/:ownerId/:mountId/trash': ownerOnly('view trash'),
    'POST /drive/:ownerId/:mountId/trash/restore': { json: pick('restoreId'), ...ownerOnly('restore from trash') },
    'POST /drive/:ownerId/:mountId/trash/delete': {
        json: pick('purgeId'),
        ...ownerOnly('permanently delete from trash'),
    },
    'POST /drive/:ownerId/:mountId/trash/empty': ownerOnly('empty trash'),
};

// A 200 can still say no: nothing, an empty list, no permission, no watch, or a bulk call whose path failed.
async function answerOf(res: Response): Promise<string> {
    const text = await res.text();
    if (!res.ok) return `${res.status} ${text}`;
    const failed = /"failed":\[\{"id":"[^"]+","message":"([^"]+)"/.exec(text)?.[1];
    if (failed) return eachFails(failed);
    const saysNo = text === '' || text === '[]' || /"(?:canWrite|direct)":false/.test(text);
    return saysNo ? `200 ${text}` : '200';
}

async function walk(user: TestUser, shelf: Shelf, probes = PROBES): Promise<Record<string, string>> {
    const answers: Record<string, string> = {};
    for (const [route, probe] of Object.entries(probes)) {
        const [method, path] = route.split(' ');
        const pathId = shelf[probe.path ?? 'textId'];
        const url = path
            .replace(':ownerId', shelf.owner.id)
            .replace(':mountId', shelf.mountId)
            .replace(':pathId', pathId)
            .replace('thumb/:fileName', `thumb/${pathId}.webp`)
            .replace(':fileName', 'name')
            .replace(':mimeType', 'application-eigendoc')
            .replace(':format', 'html')
            .replace(':targetType', 'eigendoc')
            .replace(':type', 'doc')
            .replace(':snapshotName', shelf.snapshotName);
        const json = probe.json?.(shelf);
        const res = await authedRequest(user.sessionToken, url + (probe.query ?? ''), {
            method,
            ...(json && { headers: { 'Content-Type': 'application/json' } }),
            body: json ? JSON.stringify(json) : probe.body?.(),
        });
        answers[route] = await answerOf(res);
    }
    return answers;
}

const expected = (who: 'owner' | 'reader' | 'stranger', probes = PROBES) =>
    Object.fromEntries(Object.entries(probes).map(([route, probe]) => [route, probe[who] ?? '200']));

let ctx: TestContext;

async function fillShelf(): Promise<Shelf> {
    const owner = await freshUser('Shelf Owner');
    const { id: ownerId, sessionToken: token } = owner;
    const mountId = await firstMountId(token, ownerId);
    const root = await driveGet(token, ownerId, mountId, 'root');
    const folder = await drivePost(token, ownerId, mountId, `folder/${root.id}`, {
        folderName: `Shelf ${crypto.randomUUID()}`,
    });
    const upload = async (name: string, type: string, body: BlobPart) =>
        (await driveUpload(token, ownerId, mountId, folder.id, new File([body], name, { type }))).id;
    const doc = await drivePost(token, ownerId, mountId, `folder/${folder.id}/create/doc`, { fileName: 'Doc' });
    const version = await drivePost<{ name: string }>(token, ownerId, mountId, `file/${doc.id}/versions/save`, {});
    const shelf: Shelf = {
        owner,
        mountId,
        folderId: folder.id,
        textId: await upload('text.txt', 'text/plain', 'text'),
        imageId: await upload('image.png', 'image/png', TEST_PNG_BYTES),
        vcardId: await upload('card.vcf', 'text/vcard', 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\nEND:VCARD\r\n'),
        emlId: await upload('mail.eml', 'message/rfc822', makeEml('Kept')),
        icsId: await upload(
            'plan.ics',
            'text/calendar',
            'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//y//EN\r\nBEGIN:VEVENT\r\nUID:plan@external.com\r\n' +
                'DTSTAMP:20260101T000000Z\r\nDTSTART:20260105T090000Z\r\nSUMMARY:Plan\r\nEND:VEVENT\r\nEND:VCALENDAR',
        ),
        docxId: await upload(
            'letter.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            await buildDocxWithBody('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>'),
        ),
        spareId: await upload('spare.txt', 'text/plain', 'spare'),
        restoreId: await upload('restore.txt', 'text/plain', 'restore'),
        purgeId: await upload('purge.txt', 'text/plain', 'purge'),
        docId: doc.id,
        snapshotName: version.name,
    };
    await drivePut(token, ownerId, mountId, `path/${folder.id}/acl`, {
        add: [{ id: ctx.bob.user.email, read: true, write: false }],
    });
    await drivePost(token, ownerId, mountId, `path/${shelf.textId}/watch`, {});
    expect((await driveTrash(token, ownerId, mountId, [shelf.restoreId, shelf.purgeId])).status).toBe(200);
    // The thumbnail is made in the background.
    const thumb = `/drive/${ownerId}/${mountId}/thumb/${shelf.imageId}.webp`;
    await eventually(async () => (await authedRequest(token, thumb)).status === 200, 'the thumbnail');
    return shelf;
}

// What the owner has on the shelf, in the trash and in the history of its document, and the watch of its text file.
async function contentsOf({ owner, mountId, folderId, docId, textId }: Shelf): Promise<unknown> {
    const get = (path: string) => driveGetList(owner.sessionToken, owner.id, mountId, path);
    return {
        folder: (await get(`folder/${folderId}`)).toSorted((a, b) => a.id.localeCompare(b.id)),
        trash: (await get('trash')).map(({ id }) => id).toSorted(),
        versions: await get(`file/${docId}/versions`),
        history: await get(`path/${docId}/history`),
        members: await get(`path/${textId}/effective-members`),
        watch: await driveGet(owner.sessionToken, owner.id, mountId, `path/${textId}/watch`),
    };
}

beforeAll(async () => {
    ctx = await getTestContext();
});

test('every route of Drive and its editor has a probe', () => {
    const routes = app.routes
        .map(({ method, path }) => `${method} ${path}`)
        .filter((route) => /^\w+ \/(?:drive|editor)\//.test(route));
    expect(Object.keys(PROBES).toSorted()).toEqual(routes.toSorted());
});

describe('Every route of Drive and its editor', () => {
    test('lets the owner through where a reader gets less', async () => {
        const probes = Object.fromEntries(Object.entries(PROBES).filter(([, probe]) => probe.reader));
        const send = spyOn(mailer, 'trySendMail').mockResolvedValue({ sent: true, refused: [] });
        try {
            const shelf = await fillShelf();
            expect(await walk(shelf.owner, shelf, probes)).toEqual(expected('owner', probes));
        } finally {
            send.mockRestore();
        }
    });

    test.each(['reader', 'stranger'] as const)(
        'gives a %s only what they may have, and changes nothing',
        async (who) => {
            const shelf = await fillShelf();
            const before = await contentsOf(shelf);
            const user = who === 'reader' ? ctx.bob.user : ctx.charlie.user;
            expect(await walk(user, shelf)).toEqual(expected(who));
            expect(await contentsOf(shelf)).toEqual(before);
        },
    );
});
