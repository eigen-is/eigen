import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import { ApiError } from '../../lib/core/errors';
import { MAX_DECOMPRESSED_BYTES } from '../../lib/core/zip';
import { BUSY_MESSAGE, documentTransformRunner } from '../../lib/document/transform/runner';
import { getHome } from '../../lib/home/get-home';
import { convertToDocument, importIntoDocument } from '../../lib/import/import-document';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext, TestUser } from '../setup';
import { authedRequest, driveGet, drivePost, drivePut, driveUpload, getTestContext } from '../setup';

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

function upload(fileName: string): Promise<DrivePath> {
    const { sessionToken, id } = ctx.alice.user;
    return driveUpload<DrivePath>(sessionToken, id, mountId, rootId, new File(['bytes'], fileName));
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
            await post(ctx.bob.user, doc.id, 'import?mode=replace', { body: 'bytes' }),
            await post(ctx.bob.user, doc.id, 'import-from-drive', pick),
        ]);
        expect(await Promise.all(answer.map(async (res) => [res.status, await res.text()]))).toEqual([
            [403, 'No write permission'],
            [403, 'No write permission'],
        ]);
        expect(jobs).toBe(0);
    });

    test.each([
        ['doc', 'This document is too large to import'],
        ['sheets', 'This spreadsheet is too large to import'],
        ['slides', 'This presentation is too large to import'],
    ] as const)('a file past the byte cap is refused before it is sent to the transform: %s', async (type, message) => {
        const { id } = await create(type);
        const home = await getHome(ctx.alice.user.id);
        const { path } = await home.drive.resolveFile(mountId, id);
        const file = Buffer.alloc(MAX_DECOMPRESSED_BYTES + 1);
        const { answer, jobs } = await withJobsCounted(() =>
            rejectionOf(importIntoDocument(home.drive, path, file, { mode: 'replace' }, home.user, 'foreground')),
        );
        expect(answer).toEqual(new ApiError(413, message));
        expect(jobs).toBe(0);
    });

    test.each(['doc', 'sheets', 'slides'] as const)(
        'a busy transform refuses it before the document is read: %s',
        async (type) => {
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
        },
    );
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
