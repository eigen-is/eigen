import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { readChartSpec } from '@workspace/lib/charts';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { ConvertResult, DocumentImportOptions, ImportResult } from '@workspace/lib/types/drive-convert';
import { SSEventType } from '@workspace/lib/types/sse';
import sharp from 'sharp';
import { getPublicOrigin } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core';
import { MAX_DECOMPRESSED_BYTES, openZip, writeZip } from '../../lib/core/zip';
import { readEigendocFromDoc } from '../../lib/document/doc';
import { toTransferableBuffer } from '../../lib/document/transform/protocol';
import { documentTransformRunner } from '../../lib/document/transform/runner';
import { getSharedDrive } from '../../lib/drive/get-drive';
import { getHome } from '../../lib/home/get-home';
import { docxToPmJson } from '../../lib/import/doc/docx/from-docx';
import { importToEigendocUpdate } from '../../lib/import/doc/transform';
import { importIntoDocument } from '../../lib/import/import-document';
import { descendantIds } from '../../lib/mount/helpers';
import { getUserById } from '../../lib/user';
import { seedEigendoc } from '../fixtures/golden-documents';
import {
    buildDocxWithBody,
    buildGoldenDocx,
    GOLDEN_DOCX_HEADING,
    GOLDEN_DOCX_IMAGE_NAME,
    GOLDEN_DOCX_IMAGE_RUN,
    GOLDEN_DOCX_LINK,
    nodesOfType,
} from '../fixtures/golden-docx';
import { buildOdt, ODT_TYPE, shapeOf } from '../fixtures/odf';
import { chartContent, chartEntry, chartFile } from '../fixtures/odf-charts';
import { buildDeclaredSizeBombZip } from '../fixtures/zip-bomb';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    capUserDrive,
    collectSSE,
    driveGet,
    drivePost,
    drivePut,
    driveUpload,
    exportRequest,
    getTestContext,
    listVersions,
    restoreVersion,
    setMaxUploadSizeMB,
    TEST_PNG_BYTES,
} from '../setup';
import { findOrFail, present } from '../wait-test-helpers';

const REPLACE: DocumentImportOptions = { mode: 'replace' };

// Route contract of docx import and conversion: what lands in the document, what
// the media folder gets, and the exact error statuses and bodies. Pinned here so
// moving the parsing and the ProseMirror-to-Yjs conversion into the
// document-transform child process cannot change what the routes hand back.

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

let ctx: TestContext;
const mountId = 'default';
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
    rootId = root.id;
});

async function upload(bytes: ArrayBuffer | string, fileName: string, type = DOCX_MIME): Promise<DrivePath> {
    return driveUpload<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        rootId,
        new File([bytes], fileName, { type }),
    );
}

function createDoc(fileName: string): Promise<DrivePath> {
    return drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/doc`,
        { fileName },
    );
}

function convertRequest(pathId: string, targetType = 'eigendoc'): Promise<Response> {
    return authedRequest(
        ctx.alice.user.sessionToken,
        `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/convert/${targetType}`,
        { method: 'POST' },
    );
}

function importRequest(pathId: string, body: ArrayBuffer, mode = 'replace'): Promise<Response> {
    return authedRequest(
        ctx.alice.user.sessionToken,
        `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/import?format=docx&mode=${mode}`,
        { method: 'POST', body },
    );
}

async function readDocJson(pathId: string): Promise<JSONContent> {
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, pathId);
    return readEigendocFromDoc(collab.doc);
}

async function docMediaPath(pathId: string, name: string): Promise<DrivePath> {
    const home = await getHome(ctx.alice.user.id);
    const { mount, path } = await home.drive.resolveFile(mountId, pathId);
    const mediaFolder = present(await mount.getChildByName(path.id, 'media'), 'the media folder');
    return present(await mount.getChildByName(mediaFolder.id, name), `${name} in media/`);
}

async function readDocMedia(pathId: string, name: string): Promise<Buffer> {
    const home = await getHome(ctx.alice.user.id);
    const { mount } = await home.drive.resolveFile(mountId, pathId);
    const image = await docMediaPath(pathId, name);
    const file = present(await mount.readFile(image.id), `${name} readable`);
    return Buffer.from(await file.arrayBuffer());
}

// The media name the document's one figure gives its picture.
async function docImageName(pathId: string): Promise<string> {
    const name = nodesOfType(await readDocJson(pathId), 'figure')[0]?.attrs?.['mediaName'];
    if (typeof name !== 'string') throw new Error('the document names no picture');
    return name;
}

async function mediaNames(pathId: string): Promise<string[]> {
    const home = await getHome(ctx.alice.user.id);
    const { mount } = await home.drive.resolveFile(mountId, pathId);
    const mediaFolder = present(await mount.getChildByName(pathId, 'media'), 'the media folder');
    return (await mount.listFolder(mediaFolder.id)).map((child) => child.name);
}

function versionNames(pathId: string): Promise<string[]> {
    return listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, pathId).then((versions) =>
        versions.map((version) => version.name),
    );
}

// Node types the document carries, flattened for order-independent assertions.
function nodeTypes(json: JSONContent): string[] {
    return (json.content ?? []).map((node) => node.type ?? '');
}

describe('Eigendoc docx import/convert', () => {
    test('convert .docx to eigendoc replicates the document content and media', async () => {
        const uploaded = await upload(await buildGoldenDocx(TEST_PNG_BYTES), 'report.docx');
        const { path: converted, summary } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        expect(summary).toBeNull();
        expect(converted.type).toBe('doc');
        expect(converted.name).toBe('report.eigendoc');
        expect(converted.parentId).toBe(rootId);

        const json = await readDocJson(converted.id);
        expect(nodeTypes(json)).toEqual(['heading', 'paragraph', 'bulletList', 'paragraph']);
        expect(JSON.stringify(json)).toContain(GOLDEN_DOCX_HEADING);
        expect(JSON.stringify(json)).toContain(GOLDEN_DOCX_LINK);
        // The figure references the extracted image by media name, and the bytes
        // land in the container's media/ folder unchanged.
        const name = await docImageName(converted.id);
        expect(name).toMatch(GOLDEN_DOCX_IMAGE_NAME);
        expect(await readDocMedia(converted.id, name)).toEqual(Buffer.from(TEST_PNG_BYTES));
    });

    test('import .docx replaces the existing eigendoc content instead of appending', async () => {
        const docPath = await createDoc('import-target');
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        seedEigendoc(collab.doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PRIOR CONTENT' }] }],
        });

        const res = await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES));
        expect((await assertJson<{ success: boolean }>(res)).success).toBe(true);

        const json = await readDocJson(docPath.id);
        expect(JSON.stringify(json)).not.toContain('PRIOR CONTENT');
        expect(nodeTypes(json)).toEqual(['heading', 'paragraph', 'bulletList', 'paragraph']);
        expect(await readDocMedia(docPath.id, await docImageName(docPath.id))).toEqual(Buffer.from(TEST_PNG_BYTES));
    });

    test('an import and a convert answer with what the file held that did not come over', async () => {
        const docPath = await createDoc('import-summary-target');
        const pgSz = (w: number, h: number) => `<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"/></w:sectPr>`;
        const body = `<w:p><w:pPr>${pgSz(11906, 16838)}</w:pPr><w:r><w:t>One</w:t></w:r></w:p><w:p><w:r><w:t>Two</w:t></w:r></w:p>${pgSz(15840, 12240)}`;
        const file = await buildDocxWithBody(body);
        const summary = "1 section's page setup was not imported.";
        const result = await assertJson<ImportResult>(await importRequest(docPath.id, file));
        expect(result).toEqual({ success: true, summary });
        const uploaded = await upload(file, 'sections.docx');
        const converted = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        expect([converted.path.name, converted.summary]).toEqual(['sections.eigendoc', summary]);
    });

    test('import saves a version first, which restores the document as it was', async () => {
        const docPath = await createDoc('import-version-target');
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        seedEigendoc(collab.doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PRIOR CONTENT' }] }],
        });

        await assertJson(await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES)));
        const versions = await listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docPath.id);
        expect(versions).toHaveLength(1);
        await restoreVersion(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docPath.id, versions[0].name);
        const json = await readDocJson(docPath.id);
        expect(JSON.stringify(json)).toContain('PRIOR CONTENT');
        expect(JSON.stringify(json)).not.toContain(GOLDEN_DOCX_HEADING);
    });

    test('an insert into a document is refused, before anything is written', async () => {
        const docPath = await createDoc('import-insert-target');
        const before = await readDocJson(docPath.id);
        const res = await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES), 'insert');
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('A document import replaces the document');
        expect(await readDocJson(docPath.id)).toEqual(before);
        expect(await listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docPath.id)).toEqual([]);
    });

    // A version holds the document, not its media folder: each import's pictures stay beside the earlier ones'.
    test('a replace then a restore shows the restored version its own pictures', async () => {
        const docPath = await createDoc('repeat-import-target');
        await assertJson(await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES)));
        const first = await docImageName(docPath.id);
        const versions = await versionNames(docPath.id);

        const altBytes = new Uint8Array([...TEST_PNG_BYTES, 0]);
        await assertJson(await importRequest(docPath.id, await buildGoldenDocx(altBytes)));
        expect(await readDocMedia(docPath.id, await docImageName(docPath.id))).toEqual(Buffer.from(altBytes));

        const beforeSecond = findOrFail(
            await versionNames(docPath.id),
            (name) => !versions.includes(name),
            'the second import saved no version',
        );
        await restoreVersion(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, docPath.id, beforeSecond);
        expect(await docImageName(docPath.id)).toBe(first);
        expect(await readDocMedia(docPath.id, first)).toEqual(Buffer.from(TEST_PNG_BYTES));
    });

    // An open tab draws an image once its drive event lands.
    test('import writes its media through Drive: a drive event per image', async () => {
        const docPath = await createDoc('drive-media-target');
        const sse = await collectSSE(ctx.alice.user.id);
        try {
            await assertJson(await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES)));
        } finally {
            sse.stop();
        }
        const created = await docMediaPath(docPath.id, await docImageName(docPath.id));
        expect(
            sse.events.some((event) => event.type === SSEventType.DRIVE_FILE_UPLOADED && event.path.id === created.id),
        ).toBe(true);
    });

    test("a writer the doc is shared with re-imports into it, its pictures beside the earlier import's", async () => {
        const docPath = await createDoc('shared-import-target');
        await assertJson(await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES)));
        const first = await docImageName(docPath.id);
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docPath.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        const altBytes = new Uint8Array([...TEST_PNG_BYTES, 0]);
        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${docPath.id}/import?format=docx&mode=replace`,
            { method: 'POST', body: await buildGoldenDocx(altBytes) },
        );
        expect((await assertJson<{ success: boolean }>(res)).success).toBe(true);
        const second = await docImageName(docPath.id);
        expect(await readDocMedia(docPath.id, second)).toEqual(Buffer.from(altBytes));
        expect((await mediaNames(docPath.id)).sort()).toEqual([first, second].sort());
    });

    // An open tab looks each figure's media name up once, as the update reaches it: a name with no row yet spins forever.
    test('import saves the media before the document names it', async () => {
        const docPath = await createDoc('media-first-target');
        const home = await getHome(ctx.alice.user.id);
        const { mount } = await home.drive.resolveFile(mountId, docPath.id);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        let idsAtUpdate: string[] | null = null;
        const onUpdate = () => {
            idsAtUpdate ??= mount.db.all<{ id: string }>(descendantIds(docPath.id)).map((row) => row.id);
        };
        collab.doc.on('update', onUpdate);
        try {
            const res = await importRequest(docPath.id, await buildGoldenDocx(TEST_PNG_BYTES));
            expect((await assertJson<{ success: boolean }>(res)).success).toBe(true);
        } finally {
            collab.doc.off('update', onUpdate);
        }
        const rows = await Promise.all((idsAtUpdate ?? []).map((id) => mount.getPath(id)));
        expect(rows.map((row) => row?.name)).toContain(await docImageName(docPath.id));
    });

    // The child process reads no config: the job carries the origin, so a link into this instance comes back root-relative.
    test('import makes a link to this instance root-relative', async () => {
        const docPath = await createDoc('origin-import-target');
        const docx = await buildDocxWithBody(
            '<w:p><w:hyperlink r:id="rId9"><w:r><w:t>Home</w:t></w:r></w:hyperlink></w:p>',
            {
                rels: `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${getPublicOrigin()}/doc/x?y#z" TargetMode="External"/>`,
            },
        );
        expect((await assertJson<{ success: boolean }>(await importRequest(docPath.id, docx))).success).toBe(true);
        expect(JSON.stringify(await readDocJson(docPath.id))).toContain('"href":"/doc/x?y#z"');
    });

    test('convert rejects a file no doc reads', async () => {
        const uploaded = await upload('not a document', 'notes.txt', 'text/plain');
        const res = await convertRequest(uploaded.id);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Only .docx and .odt files can be converted to Docs');
    });

    test('convert of a garbage .docx returns 400 Not a valid docx file', async () => {
        const uploaded = await upload('not a document at all', 'garbage.docx');
        const res = await convertRequest(uploaded.id);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Not a valid docx file');
    });

    test('import with a non-docx body returns 400, not 500', async () => {
        const docPath = await createDoc('garbage-import-target');
        const res = await importRequest(docPath.id, toTransferableBuffer(Buffer.from('not a valid docx file')));
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Not a valid docx file');
    });

    test('import route surfaces the decompression-bomb guard as 413 This document is too large to import', async () => {
        const docPath = await createDoc('bomb-import-target');
        const bomb = buildDeclaredSizeBombZip('word/document.xml', 201 * 1024 * 1024);
        const res = await importRequest(docPath.id, toTransferableBuffer(bomb));
        expect(res.status).toBe(413);
        expect(await res.text()).toBe('This document is too large to import');
    });

    test('write revoked while the transform ran blocks the commit', async () => {
        // The route checks write before buffering, then the job queues and transforms
        // for up to minutes. Calling the commit seam directly with a writer whose
        // permission was revoked in that window is exactly the race: read still
        // resolves the collab document, only the write recheck stands in the way.
        const docPath = await createDoc('acl-race-target');
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        seedEigendoc(collab.doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PRIOR CONTENT' }] }],
        });
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docPath.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });

        const bob = present(await getUserById(ctx.bob.user.id), 'bob');
        const bobDrive = await getSharedDrive(ctx.alice.user.id, bob);
        const { path } = await bobDrive.resolveFile(mountId, docPath.id);

        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docPath.id}/acl`, {
            add: [{ id: ctx.bob.user.id, read: true, write: false }],
        });

        const before = await readDocJson(docPath.id);
        const buffer = Buffer.from(await buildGoldenDocx(TEST_PNG_BYTES));
        expect(
            await rejectionOf(importIntoDocument(bobDrive, path, buffer, 'docx', REPLACE, bob, 'foreground')),
        ).toEqual(new ApiError(403, 'No write permission'));
        expect(await readDocJson(docPath.id)).toEqual(before);
    });

    test('an import aborted after the transform writes neither media nor update', async () => {
        const docPath = await createDoc('abort-import-target');
        const home = await getHome(ctx.alice.user.id);
        const { path } = await home.drive.resolveFile(mountId, docPath.id);
        const before = await readDocJson(docPath.id);
        const controller = new AbortController();
        const realRun = documentTransformRunner.run.bind(documentTransformRunner);
        const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async (...args) => {
            const response = await realRun(...args);
            controller.abort();
            return response;
        });
        const buffer = Buffer.from(await buildGoldenDocx(TEST_PNG_BYTES));
        try {
            expect(
                await rejectionOf(
                    importIntoDocument(
                        home.drive,
                        path,
                        buffer,
                        'docx',
                        REPLACE,
                        home.user,
                        'foreground',
                        controller.signal,
                    ),
                ),
            ).toMatchObject({ name: 'AbortError' });
        } finally {
            runSpy.mockRestore();
        }
        expect(await mediaNames(docPath.id)).toEqual([]);
        expect(await readDocJson(docPath.id)).toEqual(before);
    });

    test('write revoked during the version blocks the commit', async () => {
        // The recheck closes the race only if it comes after every slow await before the write, the version included.
        const docPath = await createDoc('acl-race-version-target');
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(mountId, docPath.id);
        seedEigendoc(collab.doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PRIOR CONTENT' }] }],
        });
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docPath.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });

        const bob = present(await getUserById(ctx.bob.user.id), 'bob');
        const bobDrive = await getSharedDrive(ctx.alice.user.id, bob);
        const { path } = await bobDrive.resolveFile(mountId, docPath.id);

        const realSave = bobDrive.saveVersion.bind(bobDrive);
        const saveSpy = spyOn(bobDrive, 'saveVersion').mockImplementation(async (id, containerId) => {
            const version = await realSave(id, containerId);
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docPath.id}/acl`, {
                add: [{ id: ctx.bob.user.id, read: true, write: false }],
            });
            return version;
        });

        const before = await readDocJson(docPath.id);
        const buffer = Buffer.from(await buildGoldenDocx(TEST_PNG_BYTES));
        try {
            expect(
                await rejectionOf(importIntoDocument(bobDrive, path, buffer, 'docx', REPLACE, bob, 'foreground')),
            ).toEqual(new ApiError(403, 'No write permission'));
        } finally {
            saveSpy.mockRestore();
        }
        expect(await readDocJson(docPath.id)).toEqual(before);
        expect(await mediaNames(docPath.id)).toEqual([]);
    });

    test('convert rejects a stored .docx over the upload limit with 413', async () => {
        // /convert buffers an already-stored file, so it needs its own bound — the
        // upload-time limit can have been raised since the file landed.
        const uploaded = await upload('x'.repeat(2 * 1024 * 1024), 'oversized.docx');
        await setMaxUploadSizeMB(ctx.alice.user.sessionToken, 1);
        try {
            const res = await convertRequest(uploaded.id);
            expect(res.status).toBe(413);
            expect(await res.text()).toBe('Upload too large');
        } finally {
            await setMaxUploadSizeMB(ctx.alice.user.sessionToken, 35);
        }
    });
});

// Someone who edits only through "Anyone signed in with the link, can edit" waits behind the people the item is
// shared with, as a reader through a link does. A convert's new document lands in the source's folder, which decides.
describe('docx import and convert priority', () => {
    const readers = () =>
        [
            ['a link-only editor', ctx.charlie.user.sessionToken, 'background'],
            ['an editor by name', ctx.bob.user.sessionToken, 'foreground'],
            ['the owner', ctx.alice.user.sessionToken, 'foreground'],
        ] as const;

    async function shareOpen(pathId: string, named: readonly object[]): Promise<void> {
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${pathId}/acl`, {
            visibility: 'public-write',
            add: [{ id: ctx.bob.user.email, read: true, write: true }, ...named],
        });
    }

    async function importPriorities(
        run: ReturnType<typeof spyOn<typeof documentTransformRunner, 'run'>>,
        send: () => Promise<Response>,
    ): Promise<[number, string[]]> {
        const res = await send();
        const priorities = run.mock.calls
            .splice(0)
            .flatMap(([request, opts]) => (request.kind === 'import' ? [opts.priority] : []));
        return [res.status, priorities];
    }

    test('an import into a document follows the reader access to the document', async () => {
        const docs = await Promise.all(readers().map((_, i) => createDoc(`import-lane-${i}`)));
        for (const doc of docs) await shareOpen(doc.id, []);
        const body = await buildGoldenDocx(TEST_PNG_BYTES);
        const run = spyOn(documentTransformRunner, 'run');
        try {
            for (const [i, [who, token, expected]] of readers().entries()) {
                const url = `/drive/${ctx.alice.user.id}/${mountId}/file/${docs[i].id}/import?format=docx&mode=replace`;
                const seen = await importPriorities(run, () => authedRequest(token, url, { method: 'POST', body }));
                expect([who, seen]).toEqual([who, [200, [expected]]]);
            }
        } finally {
            run.mockRestore();
        }
    });

    test("a convert follows the reader access to the source's folder, not to the file", async () => {
        const body = await buildGoldenDocx(TEST_PNG_BYTES);
        const sources = await Promise.all(
            readers().map(async (_, i) => {
                const folder = await drivePost<DrivePath>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    mountId,
                    `folder/${rootId}`,
                    { folderName: `convert-lane-${i}` },
                );
                await shareOpen(folder.id, []);
                const file = await driveUpload<DrivePath>(
                    ctx.alice.user.sessionToken,
                    ctx.alice.user.id,
                    mountId,
                    folder.id,
                    new File([body], `lane-${i}.docx`, { type: DOCX_MIME }),
                );
                await shareOpen(file.id, [{ id: ctx.charlie.user.email, read: true, write: true }]);
                return file;
            }),
        );
        const run = spyOn(documentTransformRunner, 'run');
        try {
            for (const [i, [who, token, expected]] of readers().entries()) {
                const url = `/drive/${ctx.alice.user.id}/${mountId}/file/${sources[i].id}/convert/eigendoc`;
                const seen = await importPriorities(run, () => authedRequest(token, url, { method: 'POST' }));
                expect([who, seen]).toEqual([who, [200, [expected]]]);
            }
        } finally {
            run.mockRestore();
        }
    });
});

// The extracted images count toward the mount's quota as an upload does; a re-import overwrites none, so is credited none.
describe('docx import quota', () => {
    const IMAGE_BYTES = 256 * 1024;
    const image = (fill: number) => new Uint8Array([...TEST_PNG_BYTES, ...new Uint8Array(IMAGE_BYTES).fill(fill)]);

    // Deflated, so the upload fits a room its inflated image overflows.
    async function deflatedDocx(imageBytes: Uint8Array): Promise<ArrayBuffer> {
        const zip = openZip(new Uint8Array(await buildGoldenDocx(imageBytes)));
        const entries = zip.names().flatMap((name) => {
            const data = zip.read(name);
            return data ? [{ name, data }] : [];
        });
        return toTransferableBuffer(writeZip(entries));
    }

    // A user's drive meets the larger of its own cap and the server default, so this lowers both
    // (as in editor.test.ts) to leave `room` bytes.
    async function withMountRoom(room: number, fn: () => Promise<void>): Promise<void> {
        const home = await getHome(ctx.alice.user.id);
        const used = home.drive.size(mountId);
        const restore = await capUserDrive(ctx.alice.user.id, mountId, (used + room) / (1024 * 1024));
        try {
            await fn();
        } finally {
            await restore();
        }
    }

    test('an import whose images exceed the room is refused, and writes neither media nor update', async () => {
        const docPath = await createDoc('quota-import-target');
        const home = await getHome(ctx.alice.user.id);
        seedEigendoc((await home.drive.getCollabDocument(mountId, docPath.id)).doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'PRIOR CONTENT' }] }],
        });
        const before = await readDocJson(docPath.id);
        const docx = await deflatedDocx(image(1));
        await withMountRoom(IMAGE_BYTES / 2, async () => {
            const res = await importRequest(docPath.id, docx);
            expect(res.status).toBe(507);
            expect(await res.text()).toBe('Not enough storage left');
        });
        expect(await readDocJson(docPath.id)).toEqual(before);
        expect(await mediaNames(docPath.id)).toEqual([]);
    });

    test("a re-import is charged its images in full, as the earlier import's stay", async () => {
        const docPath = await createDoc('quota-reimport-target');
        await assertJson(await importRequest(docPath.id, await deflatedDocx(image(1))));
        const before = await readDocJson(docPath.id);
        const docx = await deflatedDocx(image(2));
        await withMountRoom(IMAGE_BYTES / 2, async () => {
            const res = await importRequest(docPath.id, docx);
            expect(res.status).toBe(507);
            expect(await res.text()).toBe('Not enough storage left');
        });
        expect(await readDocJson(docPath.id)).toEqual(before);
        expect(await mediaNames(docPath.id)).toEqual([await docImageName(docPath.id)]);
    });

    test("an editor's import is charged to the drive of the document's owner, not to the editor's own", async () => {
        const docPath = await createDoc('quota-owner-target');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${docPath.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        const before = await readDocJson(docPath.id);
        const docx = await deflatedDocx(image(4));
        // withMountRoom lowers the server default for everyone, so Bob's own drive is given room.
        const bobDrive = (await getHome(ctx.bob.user.id)).drive;
        const bobMount = { ...bobDrive.getMountConfig(mountId) };
        await withMountRoom(IMAGE_BYTES / 2, async () => {
            bobDrive.updateMount({ ...bobMount, maxSizeMB: 1024 });
            try {
                const res = await authedRequest(
                    ctx.bob.user.sessionToken,
                    `/drive/${ctx.alice.user.id}/${mountId}/file/${docPath.id}/import?format=docx&mode=replace`,
                    { method: 'POST', body: docx },
                );
                expect([res.status, await res.text()]).toEqual([507, 'Not enough storage left']);
            } finally {
                bobDrive.updateMount(bobMount);
            }
        });
        expect(await readDocJson(docPath.id)).toEqual(before);
        expect(await mediaNames(docPath.id)).toEqual([]);
    });

    test('a convert whose images exceed the room is refused before the document is created', async () => {
        const uploaded = await upload(await deflatedDocx(image(3)), 'quota-convert.docx');
        await withMountRoom(IMAGE_BYTES / 2, async () => {
            const res = await convertRequest(uploaded.id);
            expect(res.status).toBe(507);
            expect(await res.text()).toBe('Not enough storage left');
        });
        const home = await getHome(ctx.alice.user.id);
        const { mount } = await home.drive.resolveFile(mountId, rootId);
        expect(await mount.getChildByName(rootId, 'quota-convert.eigendoc')).toBeNull();
    });
});

describe('an odt takes the path a docx takes', () => {
    const importOdt = (pathId: string, body: ArrayBuffer) =>
        authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/import?format=odt&mode=replace`,
            { method: 'POST', body },
        );
    const png = { name: 'Pictures/a.png', data: Buffer.from(TEST_PNG_BYTES) };
    const picture =
        '<text:p><draw:frame svg:width="2cm" svg:height="2cm"><draw:image xlink:href="Pictures/a.png"/></draw:frame></text:p>';

    test('downloaded as an odt and converted back, a doc is what it was', async () => {
        const uploaded = await upload(await buildGoldenDocx(TEST_PNG_BYTES), 'golden.docx');
        const { path: source } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        const download = await exportRequest(ctx.alice.user, mountId, source.id, 'odt');
        expect(download.headers.get('content-type')).toBe(ODT_TYPE);
        const odt = await upload(await download.arrayBuffer(), 'golden-again.odt', ODT_TYPE);
        const { path: converted, summary } = await assertJson<ConvertResult>(await convertRequest(odt.id));
        expect([converted.name, summary]).toEqual(['golden-again.eigendoc', null]);
        expect(shapeOf(await readDocJson(converted.id))).toBe(shapeOf(await readDocJson(source.id)));
        // An export re-encodes its pictures.
        const sizeOf = async (bytes: Uint8Array) => {
            const { width, height } = await sharp(bytes).metadata();
            return [width, height];
        };
        const picture = await readDocMedia(converted.id, await docImageName(converted.id));
        expect(await sizeOf(picture)).toEqual(await sizeOf(TEST_PNG_BYTES));
    });

    test('its chart is the same one after Convert, Download as and Import', async () => {
        const body = `<text:p><draw:frame svg:width="9cm" svg:height="6cm"><draw:object xlink:href="./Object 1"/></draw:frame></text:p>`;
        const file = toTransferableBuffer(
            buildOdt({ body, manifest: chartEntry(), files: [chartFile(chartContent({ title: 'Sales' }))] }),
        );
        const uploaded = await upload(file, 'chart.odt', ODT_TYPE);
        const { path: source, summary } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        const download = await exportRequest(ctx.alice.user, mountId, source.id, 'odt');
        const target = await createDoc('chart-target');
        const result = await assertJson<ImportResult>(await importOdt(target.id, await download.arrayBuffer()));
        expect([summary, result]).toEqual([null, { success: true, summary: null }]);
        const chartsOf = async (id: string) => nodesOfType(await readDocJson(id), 'chart').map(({ attrs }) => attrs);
        const charts = await chartsOf(source.id);
        expect(charts.map((attrs) => readChartSpec(attrs ?? {}).spec?.title.text)).toEqual(['Sales']);
        expect(await chartsOf(target.id)).toEqual(charts);
    });

    test('an import replaces the document, and says what did not come over', async () => {
        const docPath = await createDoc('odt-import-target');
        const body = `<text:p>From the odt</text:p>${picture}${picture.replace('a.png', 'gone.png')}`;
        const file = toTransferableBuffer(buildOdt({ body, files: [png] }));
        const result = await assertJson<ImportResult>(await importOdt(docPath.id, file));
        expect(result).toEqual({ success: true, summary: '1 picture was not imported.' });
        const json = await readDocJson(docPath.id);
        expect(nodeTypes(json)).toEqual(['paragraph', 'paragraph', 'paragraph']);
        expect(await readDocMedia(docPath.id, await docImageName(docPath.id))).toEqual(Buffer.from(TEST_PNG_BYTES));
    });

    test.each([
        [
            'a spreadsheet by the name of one',
            { mimetype: 'application/vnd.oasis.opendocument.spreadsheet' },
            'This file is an OpenDocument spreadsheet, not an OpenDocument text document',
        ],
        [
            'an encrypted one',
            {
                manifest:
                    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>',
            },
            'This document is password-protected. Remove the password in LibreOffice and import it again.',
        ],
    ])('%s is refused by what it is, and no document is made', async (_name, parts, message) => {
        const name = `refused-${crypto.randomUUID()}`;
        const uploaded = await upload(toTransferableBuffer(buildOdt(parts)), `${name}.odt`, ODT_TYPE);
        const res = await convertRequest(uploaded.id);
        expect([res.status, await res.text()]).toEqual([400, message]);
        const { mount } = await (await getHome(ctx.alice.user.id)).drive.resolveFile(mountId, uploaded.id);
        const names = (await mount.listFolder(rootId)).map((child) => child.name);
        expect(names.filter((other) => other.startsWith(name))).toEqual([`${name}.odt`]);
    });
});

// What a user reads when a file is no docx Eigen reads: no message names an archive, markup or a part.
describe('docx import errors', () => {
    // An OLE compound file: its signature, then a directory entry naming a stream in UTF-16.
    const ole = (stream: string): ArrayBuffer => {
        const bytes = new Uint8Array(4096);
        bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        bytes.set(Buffer.from(stream, 'utf16le'), 1024);
        return toTransferableBuffer(bytes);
    };

    async function importError(data: ArrayBuffer): Promise<[number, string]> {
        let error: unknown;
        try {
            importToEigendocUpdate(data, {
                sourceFormat: 'docx',
                publicOrigin: undefined,
                maxMediaBytes: MAX_DECOMPRESSED_BYTES,
            });
        } catch (e) {
            error = e;
        }
        if (!(error instanceof ApiError)) throw new Error(`expected an ApiError, got ${String(error)}`);
        return [error.status, error.message];
    }

    test('a password-protected file says so, through the import route', async () => {
        const docPath = await createDoc('locked-import-target');
        const res = await importRequest(docPath.id, ole('EncryptedPackage'));
        expect(res.status).toBe(400);
        expect(await res.text()).toBe(
            'This document is password-protected. Remove the password in Word and import it again.',
        );
    });

    test('another OLE file, such as a .doc, is not a valid docx file', async () => {
        expect(await importError(ole('WordDocument'))).toEqual([400, 'Not a valid docx file']);
    });

    test('malformed XML is not a valid docx file', async () => {
        const docx = await buildDocxWithBody('<w:p><w:r><w:t>Unclosed</w:r></w:p>');
        expect(await importError(docx)).toEqual([400, 'Not a valid docx file']);
    });

    test('a zip with no document is not a valid docx file', async () => {
        const zip = writeZip([{ name: 'notes.txt', data: 'not a document' }]);
        expect(await importError(toTransferableBuffer(zip))).toEqual([400, 'Not a valid docx file']);
    });
});

const PAGE_BREAK = '<w:br w:type="page"/>';
const HEADING = '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>';
const ORDERED = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr>';
const NESTED = '<w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr>';
const run = (text: string): string => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (inner: string, properties = ''): string => `<w:p>${properties}${inner}</w:p>`;
const nestedList = (inner: string): string =>
    `${paragraph(inner, ORDERED)}${paragraph(run('A'), NESTED)}${paragraph(run('Two'), ORDERED)}`;
const FOOTNOTE_REFERENCE = '<w:r><w:footnoteReference w:id="1"/></w:r>';
const FOOTNOTE = `<w:footnote w:id="1">${paragraph(run('Note'))}</w:footnote>`;

// Each top-level block as its type, a heading's level and its text; a list's items are joined by a slash.
function blocks(json: JSONContent): string[] {
    const textOf = (node: JSONContent): string =>
        node.text ??
        (node.content ?? []).map(textOf).join(node.type === 'paragraph' || node.type === 'heading' ? '' : '/');
    return (json.content ?? []).map((node) => {
        const name = node.type === 'heading' ? `heading${node.attrs?.['level']}` : (node.type ?? '');
        const text = textOf(node);
        return text ? `${name}(${text})` : name;
    });
}

// A list as its items, an item's blocks joined by ' + ', so where a page break sits inside an item shows.
function outline(node: JSONContent): string {
    const content = node.content ?? [];
    switch (node.type) {
        case 'text':
            return node.text ?? '';
        case 'hardBreak':
            return '⏎';
        case 'paragraph':
        case 'heading':
            return content.map(outline).join('');
        case 'listItem':
        case 'taskItem':
            return content.map(outline).join(' + ');
        case 'pageBreak':
        case 'figure':
            return node.type;
        default:
            return `${node.type}[${content.map(outline).join(' / ')}]`;
    }
}

async function importOutline(body: string, footnotes = ''): Promise<string[]> {
    return ((await importJson(body, footnotes)).content ?? []).map(outline);
}

async function importJson(body: string, footnotes = ''): Promise<JSONContent> {
    return docxToPmJson(Buffer.from(await buildDocxWithBody(body, { footnotes }))).json;
}

async function importBlocks(body: string, footnotes = ''): Promise<string[]> {
    return blocks(await importJson(body, footnotes));
}

describe('docx import — page breaks', () => {
    test('a break mid-paragraph, inside one run, splits the paragraph around a page break', async () => {
        expect(await importBlocks(paragraph(`<w:r><w:t>Before</w:t>${PAGE_BREAK}<w:t>After</w:t></w:r>`))).toEqual([
            'paragraph(Before)',
            'pageBreak',
            'paragraph(After)',
        ]);
    });

    test('a break between runs splits the paragraph the same way', async () => {
        expect(await importBlocks(paragraph(`${run('Before')}<w:r>${PAGE_BREAK}</w:r>${run('After')}`))).toEqual([
            'paragraph(Before)',
            'pageBreak',
            'paragraph(After)',
        ]);
    });

    test('a break at the start of a paragraph leaves no empty paragraph', async () => {
        const body = `${paragraph(run('Before'))}${paragraph(`<w:r>${PAGE_BREAK}<w:t>After</w:t></w:r>`)}`;
        expect(await importBlocks(body)).toEqual(['paragraph(Before)', 'pageBreak', 'paragraph(After)']);
    });

    test('a break in its own heading paragraph leaves no empty heading', async () => {
        const body = `${paragraph(`<w:r>${PAGE_BREAK}</w:r>`, HEADING)}${paragraph(run('Chapter'), HEADING)}`;
        expect(await importBlocks(body)).toEqual(['pageBreak', 'heading1(Chapter)']);
    });

    test('a break at the start of a heading goes before it', async () => {
        expect(await importBlocks(paragraph(`<w:r>${PAGE_BREAK}<w:t>Heading</w:t></w:r>`, HEADING))).toEqual([
            'pageBreak',
            'heading1(Heading)',
        ]);
    });

    test('a break mid-heading splits it into two headings', async () => {
        expect(await importBlocks(paragraph(`${run('Head')}<w:r>${PAGE_BREAK}</w:r>${run('Ing')}`, HEADING))).toEqual([
            'heading1(Head)',
            'pageBreak',
            'heading1(Ing)',
        ]);
    });

    // A page break in a list item stays in the item, so the list keeps its numbers. A paragraph holding only the
    // break is no item of its own: the break joins the item above, and the next item takes the number.
    test('a break in its own ordered item stays in the item above, and the list keeps counting', async () => {
        const body = [run('One'), `<w:r>${PAGE_BREAK}</w:r>`, run('Two')].map((inner) => paragraph(inner, ORDERED));
        const json = await importJson(body.join(''));
        expect((json.content ?? []).map(outline)).toEqual(['orderedList[One + pageBreak / Two]']);
        expect(json.content?.[0]?.attrs?.['start']).toBe(1);
    });

    // As Word shows it: the rest of the item's text continues on the next page without a number of its own.
    test('a break mid list item stays in the item, whose rest continues it unnumbered', async () => {
        const body = `${paragraph(run('One'), ORDERED)}${paragraph(`${run('Before')}<w:r>${PAGE_BREAK}</w:r>${run('After')}`, ORDERED)}`;
        expect(await importOutline(body)).toEqual(['orderedList[One / Before + pageBreak + After]']);
    });

    test('a break in a nested list item stays in the nested item', async () => {
        const body = `${paragraph(run('One'), ORDERED)}${paragraph(run('A'), NESTED)}${paragraph(`${run('B')}<w:r>${PAGE_BREAK}</w:r>${run('C')}`, NESTED)}${paragraph(run('Two'), ORDERED)}`;
        expect(await importOutline(body)).toEqual(['orderedList[One + orderedList[A / B + pageBreak + C] / Two]']);
    });

    test.each([
        ['ends a top-level item before its nested child', [`${run('One')}<w:r>${PAGE_BREAK}</w:r>`]],
        ['trails a top-level item before an empty run', [`${run('One')}<w:r>${PAGE_BREAK}<w:t></w:t></w:r>`]],
        ['stands as an item between a parent and its nested child', [run('One'), `<w:r>${PAGE_BREAK}</w:r>`]],
    ])('a break that %s stays in the item, above its nested child', async (_where, items) => {
        const list = `${items.map((inner) => paragraph(inner, ORDERED)).join('')}${paragraph(run('A'), NESTED)}${paragraph(run('Two'), ORDERED)}`;
        expect(await importOutline(list)).toEqual(['orderedList[One + pageBreak + orderedList[A] / Two]']);
    });

    test.each([
        [
            'a footnote reference',
            FOOTNOTE_REFERENCE,
            ['orderedList[One + pageBreak + footnote[Note] + orderedList[A] / Two]'],
        ],
        ['a line break', '<w:r><w:br/></w:r>', ['orderedList[One + pageBreak + ⏎ + orderedList[A] / Two]']],
        [
            'a space',
            '<w:r><w:t xml:space="preserve"> </w:t></w:r>',
            ['orderedList[One + pageBreak + orderedList[A] / Two]'],
        ],
    ])(
        'a break that trails a top-level item before %s keeps what shows on the item',
        async (_what, after, expected) => {
            expect(await importOutline(nestedList(`${run('One')}<w:r>${PAGE_BREAK}</w:r>${after}`), FOOTNOTE)).toEqual(
                expected,
            );
        },
    );

    // Before the first item no list is open, so the break stands before it.
    test.each([
        [
            'starts a top-level item above a nested child',
            `<w:r>${PAGE_BREAK}</w:r>${run('One')}`,
            ['pageBreak', 'orderedList[One + orderedList[A] / Two]'],
        ],
        [
            'splits a top-level item above a nested child',
            `${run('One')}<w:r>${PAGE_BREAK}</w:r>${run('Half')}`,
            ['orderedList[One + pageBreak + Half + orderedList[A] / Two]'],
        ],
        [
            'puts an image after a top-level item above a nested child',
            `${run('One')}<w:r>${PAGE_BREAK}</w:r>${GOLDEN_DOCX_IMAGE_RUN}`,
            ['orderedList[One + pageBreak + figure + orderedList[A] / Two]'],
        ],
    ])('a break that %s keeps the list whole', async (_where, item, expected) => {
        expect(await importOutline(nestedList(item))).toEqual(expected);
    });

    test('a second break in a split top-level item stays in the item too', async () => {
        const item = `${run('One')}<w:r>${PAGE_BREAK}</w:r>${run('Half')}<w:r>${PAGE_BREAK}</w:r>${FOOTNOTE_REFERENCE}`;
        expect(await importOutline(nestedList(item), FOOTNOTE)).toEqual([
            'orderedList[One + pageBreak + Half + pageBreak + footnote[Note] + orderedList[A] / Two]',
        ]);
    });

    test('two breaks in a row keep both page breaks', async () => {
        expect(
            await importBlocks(paragraph(`${run('Before')}<w:r>${PAGE_BREAK}${PAGE_BREAK}</w:r>${run('After')}`)),
        ).toEqual(['paragraph(Before)', 'pageBreak', 'pageBreak', 'paragraph(After)']);
    });

    test('a half holding only spaces beside a break leaves no empty paragraph', async () => {
        const spaces = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
        const body = `${paragraph(run('Before'))}${paragraph(`${spaces(' ')}<w:r>${PAGE_BREAK}</w:r>${spaces('  ')}`)}${paragraph(run('After'))}`;
        expect(await importBlocks(body)).toEqual(['paragraph(Before)', 'pageBreak', 'paragraph(After)']);
    });

    test('a spacer paragraph holding a non-breaking space beside a break stays', async () => {
        const body = ['Before', '\u00a0', '', '\u00a0', 'After'].map((text) =>
            paragraph(text ? run(text) : `<w:r>${PAGE_BREAK}</w:r>`),
        );
        expect(await importBlocks(body.join(''))).toEqual([
            'paragraph(Before)',
            'paragraph(\u00a0)',
            'pageBreak',
            'paragraph(\u00a0)',
            'paragraph(After)',
        ]);
    });

    test('a break in a footnote is dropped and leaves its paragraph whole', async () => {
        const body = paragraph(`${run('Text')}<w:r><w:footnoteReference w:id="1"/></w:r>`);
        const footnote = `<w:footnote w:id="1">${paragraph(`<w:r><w:t>fa</w:t>${PAGE_BREAK}<w:t>fb</w:t></w:r>`)}</w:footnote>`;
        expect(await importBlocks(body, footnote)).toEqual(['paragraph(Textfafb)']);
    });

    test('a bookmark before a break in its own heading leaves no empty heading', async () => {
        const body = `${paragraph(`<w:bookmarkStart w:id="0" w:name="_Toc1"/><w:r>${PAGE_BREAK}</w:r>`, HEADING)}${paragraph(run('Chapter'), HEADING)}`;
        expect(await importBlocks(body)).toEqual(['pageBreak', 'heading1(Chapter)']);
    });

    // A checkbox content control opening a paragraph makes it a task item, whose text is the half after the break.
    test('a checkbox before a break opens a task item after it', async () => {
        const checkbox = `<w:sdt xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:sdtPr><w14:checkbox><w14:checked w14:val="0"/></w14:checkbox></w:sdtPr><w:sdtContent>${run('☐')}</w:sdtContent></w:sdt>`;
        expect(await importBlocks(paragraph(`${checkbox}<w:r>${PAGE_BREAK}</w:r>${run('After')}`))).toEqual([
            'pageBreak',
            'taskList(After)',
        ]);
    });

    // The figure is inline, so its paragraph shows without text.
    test('an image before a break keeps its paragraph', async () => {
        expect(
            await importBlocks(paragraph(`${GOLDEN_DOCX_IMAGE_RUN}<w:r>${PAGE_BREAK}</w:r>${run('After')}`)),
        ).toEqual(['paragraph', 'pageBreak', 'paragraph(After)']);
    });

    test('a split keeps a bold run bold and a hyperlink linked on both sides', async () => {
        const json = await importJson(
            paragraph(
                `<w:r><w:rPr><w:b/></w:rPr><w:t>Bo</w:t>${PAGE_BREAK}<w:t>ld</w:t></w:r><w:hyperlink r:id="rId3"><w:r><w:t>Li</w:t>${PAGE_BREAK}<w:t>nk</w:t></w:r></w:hyperlink>`,
            ),
        );
        expect(blocks(json)).toEqual(['paragraph(Bo)', 'pageBreak', 'paragraph(ldLi)', 'pageBreak', 'paragraph(nk)']);
        const marked = (json.content ?? []).map((block) =>
            (block.content ?? []).map(
                (text) => `${text.text}:${(text.marks ?? []).map((mark) => mark.attrs?.['href'] ?? mark.type).join()}`,
            ),
        );
        expect(marked).toEqual([
            ['Bo:bold'],
            [],
            ['ld:bold', `Li:${GOLDEN_DOCX_LINK}`],
            [],
            [`nk:${GOLDEN_DOCX_LINK}`],
        ]);
    });

    // The docx export writes it back where it stood, inside the cell.
    test('a break in a table cell splits the cell paragraph around a page break inside the cell', async () => {
        const json = await importJson(
            `<w:tbl><w:tr><w:tc>${paragraph(`${run('Cell')}<w:r>${PAGE_BREAK}</w:r>${run('Two')}`)}</w:tc></w:tr></w:tbl>`,
        );
        const [cell] = json.content?.[0]?.content?.[0]?.content ?? [];
        expect(blocks(json)).toEqual(['table(Cell//Two)']);
        expect(blocks(cell ?? {})).toEqual(['paragraph(Cell)', 'pageBreak', 'paragraph(Two)']);
    });
});
