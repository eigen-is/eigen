import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { ImportResult } from '@workspace/lib/types/drive-convert';
import { ApiError } from '../../lib/core/errors';
import { MAX_DECOMPRESSED_BYTES } from '../../lib/core/zip';
import { readEigendocFromDoc } from '../../lib/document/doc';
import { BUSY_MESSAGE, documentTransformRunner } from '../../lib/document/transform/runner';
import { getHome } from '../../lib/home/get-home';
import { convertToDocument, importIntoDocument } from '../../lib/import/import-document';
import { seedEigendoc } from '../fixtures/golden-documents';
import { buildDocxWithBody } from '../fixtures/golden-docx';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import {
    assertJson,
    authedRequest,
    driveGet,
    drivePost,
    drivePut,
    driveUpload,
    getTestContext,
    listVersions,
} from '../setup';

const mountId = 'default';

let ctx: TestContext;
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    rootId = (await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root')).id;
});

function create(type: 'doc' | 'sheets' | 'slides'): Promise<DrivePath> {
    const { sessionToken, id } = ctx.alice.user;
    const fileName = `${type} ${crypto.randomUUID()}`;
    return drivePost<DrivePath>(sessionToken, id, mountId, `folder/${rootId}/create/${type}`, { fileName });
}

function upload(fileName: string, bytes: ArrayBuffer | string = 'bytes'): Promise<DrivePath> {
    const { sessionToken, id } = ctx.alice.user;
    return driveUpload<DrivePath>(sessionToken, id, mountId, rootId, new File([bytes], fileName));
}

function post({ sessionToken }: TestUser, pathId: string, action: string, init: RequestInit = {}): Promise<Response> {
    return authedRequest(sessionToken, `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/${action}`, {
        method: 'POST',
        ...init,
    });
}

// What `attempt` answers, and how many jobs reached the transform meanwhile.
async function withJobsCounted<T>(attempt: () => Promise<T>): Promise<{ answer: T; jobs: number }> {
    const run = spyOn(documentTransformRunner, 'run');
    try {
        const answer = await attempt();
        return { answer, jobs: run.mock.calls.filter(([request]) => request.kind === 'import').length };
    } finally {
        run.mockRestore();
    }
}

async function whileBusy<T>(attempt: () => Promise<T>): Promise<T> {
    const admit = spyOn(documentTransformRunner, 'assertAdmissible').mockImplementation(() => {
        throw new ApiError(503, BUSY_MESSAGE);
    });
    try {
        return await attempt();
    } finally {
        admit.mockRestore();
    }
}

describe('an import into a document', () => {
    test('a reader without write access is refused before the file is transformed, as an upload and as a Drive pick', async () => {
        const doc = await create('doc');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${doc.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const bobRoot = await driveGet<DrivePath>(ctx.bob.user.sessionToken, ctx.bob.user.id, mountId, 'root');
        const source = await driveUpload<DrivePath>(
            ctx.bob.user.sessionToken,
            ctx.bob.user.id,
            mountId,
            bobRoot.id,
            new File(['bytes'], 'bob.docx'),
        );
        const pick = {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sourceOwnerId: ctx.bob.user.id,
                sourceMountId: mountId,
                sourcePathId: source.id,
                mode: 'replace',
            }),
        };
        const { answer, jobs } = await withJobsCounted(async () => [
            await post(ctx.bob.user, doc.id, 'import?format=docx&mode=replace', { body: 'bytes' }),
            await post(ctx.bob.user, doc.id, 'import-from-drive', pick),
        ]);
        expect(await Promise.all(answer.map(async (res) => [res.status, await res.text()]))).toEqual([
            [403, 'No write permission'],
            [403, 'No write permission'],
        ]);
        expect(jobs).toBe(0);
    });

    test.each([
        ['doc', 'docx', 'This document is too large to import'],
        ['sheets', 'xlsx', 'This spreadsheet is too large to import'],
        ['slides', 'pptx', 'This presentation is too large to import'],
    ] as const)(
        'a file past the byte cap is refused before it is sent to the transform: %s',
        async (type, format, message) => {
            const { id } = await create(type);
            const home = await getHome(ctx.alice.user.id);
            const { path } = await home.drive.resolveFile(mountId, id);
            const file = Buffer.alloc(MAX_DECOMPRESSED_BYTES + 1);
            const { answer, jobs } = await withJobsCounted(() =>
                rejectionOf(
                    importIntoDocument(home.drive, path, file, format, { mode: 'replace' }, home.user, 'foreground'),
                ),
            );
            expect(answer).toEqual(new ApiError(413, message));
            expect(jobs).toBe(0);
        },
    );

    test.each([
        ['doc', 'docx'],
        ['sheets', 'xlsx'],
        ['slides', 'pptx'],
    ] as const)('a busy transform refuses it before the document is read: %s', async (type, format) => {
        const { id } = await create(type);
        const home = await getHome(ctx.alice.user.id);
        const { path } = await home.drive.resolveFile(mountId, id);
        const open = spyOn(home.drive, 'getCollabDocument');
        try {
            const { answer, jobs } = await withJobsCounted(() =>
                whileBusy(() =>
                    rejectionOf(
                        importIntoDocument(
                            home.drive,
                            path,
                            Buffer.from('bytes'),
                            format,
                            { mode: 'replace' },
                            home.user,
                            'foreground',
                        ),
                    ),
                ),
            );
            expect(answer).toEqual(new ApiError(503, BUSY_MESSAGE));
            expect([open.mock.calls.length, jobs]).toEqual([0, 0]);
        } finally {
            open.mockRestore();
        }
    });
});

// A doc that holds a line of its own, so an import that went through would show.
async function seededDoc(): Promise<DrivePath> {
    const path = await create('doc');
    const home = await getHome(ctx.alice.user.id);
    const { doc } = await home.drive.getCollabDocument(mountId, path.id);
    seedEigendoc(doc, {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Own text' }] }],
    });
    return path;
}

async function docText(pathId: string): Promise<string> {
    const home = await getHome(ctx.alice.user.id);
    return JSON.stringify(readEigendocFromDoc((await home.drive.getCollabDocument(mountId, pathId)).doc));
}

function importedDocx(): Promise<ArrayBuffer> {
    return buildDocxWithBody('<w:p><w:r><w:t>Imported text</w:t></w:r></w:p>');
}

async function expectRefused(pathId: string, attempt: () => Promise<Response>, status: number): Promise<string> {
    const before = await docText(pathId);
    const { answer, jobs } = await withJobsCounted(attempt);
    expect([answer.status, jobs]).toEqual([status, 0]);
    expect(await docText(pathId)).toBe(before);
    expect(await listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, pathId)).toEqual([]);
    return answer.text();
}

describe('the format of an import', () => {
    test.each([
        ['none', ''],
        ['one no document reads', '&format=rtf'],
    ])('an upload that names %s is a 422 and leaves the document as it was', async (_what, format) => {
        const { id } = await seededDoc();
        const body = await importedDocx();
        await expectRefused(id, () => post(ctx.alice.user, id, `import?mode=replace${format}`, { body }), 422);
    });

    test("an upload that names another document type's is a 400 and leaves the document as it was", async () => {
        const { id } = await seededDoc();
        const body = await importedDocx();
        const attempt = () => post(ctx.alice.user, id, 'import?mode=replace&format=xlsx', { body });
        expect(await expectRefused(id, attempt, 400)).toBe('Only .docx and .odt files can be imported into Docs');
    });

    // `format` is no field of the body: the name in Drive decides, whatever the request claims.
    function pick(targetId: string, source: DrivePath, format: string): Promise<Response> {
        return post(ctx.alice.user, targetId, 'import-from-drive', {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sourceOwnerId: source.ownerId,
                sourceMountId: source.mountId,
                sourcePathId: source.id,
                mode: 'replace',
                format,
            }),
        });
    }

    test("a Drive pick's is read from the name the server holds, not from the request", async () => {
        const { id } = await seededDoc();
        const source = await upload(`pick-${crypto.randomUUID()}.DOCX`, await importedDocx());
        await assertJson<ImportResult>(await pick(id, source, 'xlsx'));
        expect(await docText(id)).toContain('Imported text');
    });

    test('a Drive pick whose name no format of the document matches is a 400, whatever the request says', async () => {
        const { id } = await seededDoc();
        const source = await upload(`pick-${crypto.randomUUID()}.xlsx`, await importedDocx());
        expect(await expectRefused(id, () => pick(id, source, 'docx'), 400)).toBe(
            'Only .docx and .odt files can be imported into Docs',
        );
    });
});

describe('a convert to a document', () => {
    test('someone who may read the source but not write its folder is refused before the file is transformed', async () => {
        const source = await upload('read-only.docx');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${source.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const { answer, jobs } = await withJobsCounted(() => post(ctx.bob.user, source.id, 'convert/eigendoc'));
        expect([answer.status, await answer.text()]).toEqual([403, 'No write permission']);
        expect(jobs).toBe(0);
    });

    test('a busy transform refuses it before the source is read', async () => {
        const source = await upload('busy.docx');
        const { mount } = await (await getHome(ctx.alice.user.id)).drive.resolveFile(mountId, source.id);
        const read = spyOn(mount, 'readBytes');
        try {
            const res = await whileBusy(() => post(ctx.alice.user, source.id, 'convert/eigendoc'));
            expect([res.status, await res.text()]).toEqual([503, BUSY_MESSAGE]);
            expect(read).not.toHaveBeenCalled();
        } finally {
            read.mockRestore();
        }
    });

    test('a target no editor has is refused by its name', async () => {
        const source = await upload('unknown-target.docx');
        const res = await post(ctx.alice.user, source.id, 'convert/eigencanvas');
        expect([res.status, await res.text()]).toEqual([400, 'Conversion to "eigencanvas" is not supported']);
    });

    test('a source with no folder of its own is refused, since the document would land nowhere', async () => {
        const source = await upload('no-folder.docx');
        const home = await getHome(ctx.alice.user.id);
        const { mount, path } = await home.drive.resolveFile(mountId, source.id);
        expect(
            await rejectionOf(
                convertToDocument(home.drive, mount, { ...path, parentId: null }, 'eigendoc', home.user, Infinity),
            ),
        ).toEqual(new ApiError(400, 'Cannot convert a root file'));
    });
});
