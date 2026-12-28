import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { PPTX_MIME } from '@workspace/lib/constants/mime';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { ConvertResult, DocumentImportOptions, ImportResult } from '@workspace/lib/types/drive-convert';
import type { VectorElement, VectorScene } from '@workspace/lib/vector';
import { readVectorFromDoc, SLIDES_STYLE_DEFAULTS, writeElementInDoc, writeFrameInDoc } from '@workspace/lib/vector';
import { ApiError } from '../../lib/core';
import { MAX_DECOMPRESSED_BYTES } from '../../lib/core/zip';
import { toTransferableBuffer } from '../../lib/document/transform/protocol';
import { documentTransformRunner } from '../../lib/document/transform/runner';
import type { Drive } from '../../lib/drive/drive';
import { getSharedDrive } from '../../lib/drive/get-drive';
import { getHome } from '../../lib/home/get-home';
import { convertToDocument, importIntoDocument } from '../../lib/import/import-document';
import { getUserById } from '../../lib/user';
import { chartContent, chartEntry, chartFile } from '../fixtures/odf-charts';
import { at, buildOdp, masterPage, page as odpPage, p as odpText } from '../fixtures/odp';
import { box, buildPptx, graphicFrame, PIXEL_PNG, para, pic, rel, solid, sp, xfrm } from '../fixtures/pptx';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    driveGet,
    driveGetList,
    drivePost,
    drivePut,
    driveUpload,
    exportRequest,
    getTestContext,
    listVersions,
    restoreVersion,
} from '../setup';
import { present } from '../wait-test-helpers';

const INSERT: DocumentImportOptions = { mode: 'insert' };

// Route contract of Convert to Slides and Import… into a deck: what a deck holds after each, what its media folder
// gets, the summary both answer with, and what is refused before anything is written.

const TABLE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/table';

// Two slides: a title over a red box, then a picture beside a table the import drops.
const PPTX = toTransferableBuffer(
    buildPptx({
        slides: [
            {
                shapes:
                    sp({ ph: '<p:ph type="title"/>', xfrm: box(100, 50, 1000, 100), text: para('Welcome') }) +
                    sp({ xfrm: box(100, 300, 400, 200), spPr: solid('FF0000') }),
            },
            {
                shapes:
                    pic({ xfrm: box(0, 0, 960, 540), embed: 'rId2' }) + graphicFrame(TABLE_URI, 0, 0, 635000, 635000),
                rels: rel('rId2', 'image', '../media/image1.png'),
            },
        ],
        files: { 'ppt/media/image1.png': PIXEL_PNG },
    }),
);

const EMPTY_PPTX = toTransferableBuffer(buildPptx({ slides: [] }));

// One slide covered by one box.
const filled = (cx: number, cy: number) =>
    toTransferableBuffer(
        buildPptx({
            sldSz: `<p:sldSz cx="${cx}" cy="${cy}"/>`,
            slides: [{ shapes: sp({ xfrm: xfrm(0, 0, cx, cy), spPr: solid('FF0000') }) }],
        }),
    );
const STANDARD_PPTX = filled(9144000, 6858000);
const WIDE_PPTX = filled(12192000, 6858000);
const PORTRAIT_PPTX = filled(6858000, 12192000);

// No pictures, so no media write of its own stands between a revoked writer and the deck.
const TEXT_PPTX = toTransferableBuffer(
    buildPptx({ slides: [{ shapes: sp({ xfrm: box(100, 50, 1000, 100), text: para('Only text') }) }] }),
);

let ctx: TestContext;
const mountId = 'default';
let rootId: string;

beforeAll(async () => {
    ctx = await getTestContext();
    const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
    rootId = root.id;
});

function folder(name: string): Promise<DrivePath> {
    return drivePost<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `folder/${rootId}`, {
        folderName: name,
    });
}

function upload(bytes: ArrayBuffer | string, fileName: string, parentId = rootId): Promise<DrivePath> {
    return driveUpload<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        parentId,
        new File([bytes], fileName, { type: PPTX_MIME }),
    );
}

function createDeck(fileName: string): Promise<DrivePath> {
    return drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/slides`,
        {
            fileName,
        },
    );
}

function convertRequest(pathId: string): Promise<Response> {
    return authedRequest(
        ctx.alice.user.sessionToken,
        `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/convert/eigenslides`,
        { method: 'POST' },
    );
}

function importRequest(pathId: string, body: ArrayBuffer, query = 'mode=insert', format = 'pptx'): Promise<Response> {
    return authedRequest(
        ctx.alice.user.sessionToken,
        `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/import?format=${format}&${query}`,
        { method: 'POST', body },
    );
}

function versionNames(pathId: string): Promise<string[]> {
    return listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, pathId).then((versions) =>
        versions.map((version) => version.name),
    );
}

async function readDeck(pathId: string): Promise<VectorScene> {
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, pathId);
    return readVectorFromDoc(collab.doc);
}

async function mediaNames(pathId: string): Promise<string[]> {
    const home = await getHome(ctx.alice.user.id);
    const { mount } = await home.drive.resolveFile(mountId, pathId);
    const media = present(await mount.getChildByName(pathId, 'media'), 'the media folder');
    return (await mount.listFolder(media.id)).map((child) => child.name);
}

async function listing(parentId: string): Promise<string[]> {
    const entries = await driveGetList(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'folder', parentId);
    return entries.map((entry) => entry.name).sort();
}

// A 4:3 presentation of a title and a picture, over what its master shows.
const ODP = toTransferableBuffer(
    buildOdp({
        size: 'fo:page-width="10in" fo:page-height="7.5in"',
        masters: masterPage(`<draw:rect ${at(0, 0, 720, 20)}/>`),
        pages: odpPage(
            `<draw:frame presentation:class="title" ${at(50, 50, 600, 60)}><draw:text-box>${odpText('Welcome')}</draw:text-box></draw:frame><draw:frame ${at(50, 200, 300, 200)}><draw:image xlink:href="Pictures/a.png"/></draw:frame>`,
        ),
        files: [{ name: 'Pictures/a.png', data: PIXEL_PNG }],
    }),
);

// A deck someone works in: one slide holding one box, and a meta key of its own.
async function seededDeck(fileName: string, meta: Record<string, string> = { own: 'kept' }): Promise<DrivePath> {
    const deck = await createDeck(fileName);
    const home = await getHome(ctx.alice.user.id);
    const { doc } = await home.drive.getCollabDocument(mountId, deck.id);
    doc.transact(() => {
        writeFrameInDoc(doc, { id: 'fr-own', index: 'a0', name: 'Own slide' });
        writeElementInDoc(
            doc,
            { type: 'rectangle', frameId: 'fr-own', x: 10, y: 10, width: 100, height: 100 },
            'a0',
            SLIDES_STYLE_DEFAULTS,
            'el-own',
        );
        for (const [key, value] of Object.entries(meta)) doc.getMap('meta').set(key, value);
    });
    return deck;
}

describe('an .odp', () => {
    const typesIn = ({ elements }: VectorScene, frameId: string | undefined) =>
        elements.filter((el) => el.frameId === frameId).map((el) => el.type);
    const SHOWN: VectorElement['type'][] = ['rectangle', 'rectangle', 'image'];

    test('converts to a deck beside it, with its slides, shapes and pictures', async () => {
        const uploaded = await upload(ODP, 'talk.odp');
        const { path, summary } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        expect([path.type, path.name, summary]).toEqual(['slides', 'talk.eigenslides', null]);
        const deck = await readDeck(path.id);
        expect(deck.meta).toMatchObject({ slideWidth: 720, slideHeight: 540 });
        expect(deck.frames.map((frame) => frame.name)).toEqual(['Welcome']);
        expect(typesIn(deck, deck.frames[0]?.id)).toEqual(SHOWN);
        expect((await mediaNames(path.id)).length).toBe(1);
    });

    test('is inserted after the slides of an open deck', async () => {
        const deck = await seededDeck('odp-insert');
        expect(await assertJson<ImportResult>(await importRequest(deck.id, ODP, 'mode=insert', 'odp'))).toEqual({
            success: true,
            summary: null,
        });
        const scene = await readDeck(deck.id);
        expect(scene.frames.map((frame) => frame.name)).toEqual(['Own slide', 'Welcome']);
        expect(scene.meta).toMatchObject({ slideWidth: 960, slideHeight: 540 });
        expect(typesIn(scene, scene.frames[1]?.id)).toEqual(SHOWN);
    });

    test('replaces an open deck, its size with it, after saving a version', async () => {
        const deck = await seededDeck('odp-replace');
        await assertJson<ImportResult>(await importRequest(deck.id, ODP, 'mode=replace', 'odp'));
        const scene = await readDeck(deck.id);
        expect(scene.frames.map((frame) => frame.name)).toEqual(['Welcome']);
        expect(scene.meta).toMatchObject({ slideWidth: 720, slideHeight: 540 });
        expect((await versionNames(deck.id)).length).toBe(1);
    });

    test('its chart is the same one after Convert, Download as and Import', async () => {
        const shape = `<draw:frame ${at(50, 50, 400, 300)}><draw:object xlink:href="./Object 1"/></draw:frame>`;
        const file = buildOdp({
            pages: odpPage(shape),
            manifest: chartEntry(),
            files: [chartFile(chartContent({ title: 'Sales' }))],
        });
        const uploaded = await upload(toTransferableBuffer(file), 'chart.odp');
        const { path: source, summary } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        const download = await exportRequest(ctx.alice.user, mountId, source.id, 'odp');
        const target = await createDeck('odp-chart-target');
        const body = await download.arrayBuffer();
        const result = await assertJson<ImportResult>(await importRequest(target.id, body, 'mode=replace', 'odp'));
        expect([summary, result]).toEqual([null, { success: true, summary: null }]);
        const chartsOf = async (id: string) =>
            (await readDeck(id)).elements.map(({ id: _id, frameId: _frameId, seed: _seed, ...element }) => element);
        const charts = await chartsOf(source.id);
        expect(charts).toMatchObject([{ type: 'chart' }]);
        expect(await chartsOf(target.id)).toEqual(charts);
    });

    test('that is a .pptx by its content is refused, and the deck left as it was', async () => {
        const deck = await seededDeck('odp-garbage');
        const before = await readDeck(deck.id);
        const res = await importRequest(deck.id, PPTX, 'mode=insert', 'odp');
        expect([res.status, await res.text()]).toEqual([400, 'Not a valid odp file']);
        expect(await readDeck(deck.id)).toEqual(before);
    });
});

describe('Convert to Slides', () => {
    test('makes a deck beside the .pptx with its slides, shapes and pictures, and answers what did not come over', async () => {
        const uploaded = await upload(PPTX, 'pitch.pptx');
        const { path: result, summary } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        expect(result.type).toBe('slides');
        expect(result.name).toBe('pitch.eigenslides');
        expect(result.parentId).toBe(rootId);
        expect(summary).toBe('1 table was not imported.');

        const deck = await readDeck(result.id);
        expect(deck.frames.map((frame) => frame.name)).toEqual(['Welcome', '']);
        const [first, second] = deck.frames;
        const on = (frameId: string | undefined) => deck.elements.filter((el) => el.frameId === frameId);
        const kinds = (frameId: string | undefined) =>
            on(frameId).map((el) => (el.type === 'rectangle' && el.autoFit ? 'text' : el.type));
        expect(kinds(first?.id)).toEqual(['text', 'rectangle']);
        // The table's placeholder box, saying what was there, sits above the picture.
        expect(kinds(second?.id)).toEqual(['image', 'text']);

        const [image] = on(second?.id);
        if (image?.type !== 'image') throw new Error('picture missing');
        expect(await mediaNames(result.id)).toEqual([image.mediaName]);
    });

    test('a 4:3 .pptx makes a 4:3 deck, its slides filling the frame', async () => {
        const uploaded = await upload(STANDARD_PPTX, 'standard.pptx');
        const { path } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        const deck = await readDeck(path.id);
        expect(deck.meta).toMatchObject({ slideWidth: 720, slideHeight: 540 });
        expect(deck.frames.map((frame) => [frame.width, frame.height])).toEqual([[1920, 1440]]);
        expect(deck.elements[0]).toMatchObject({ x: 0, y: 0, width: 1920, height: 1440 });
    });

    test('a .pptx with no slides makes a deck with no slides, which the editor seeds as it does a new one', async () => {
        const uploaded = await upload(EMPTY_PPTX, 'empty.pptx');
        const { path, summary } = await assertJson<ConvertResult>(await convertRequest(uploaded.id));
        expect(summary).toBeNull();
        const deck = await readDeck(path.id);
        expect(deck.frames).toEqual([]);
        expect(deck.elements).toEqual([]);
    });

    test('a .pptm is refused on its name before anything is created', async () => {
        const parent = await folder('convert-pptm');
        const uploaded = await upload(PPTX, 'macros.pptm', parent.id);
        const res = await convertRequest(uploaded.id);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Only .pptx and .odp files can be converted to Slides');
        expect(await listing(parent.id)).toEqual(['macros.pptm']);
    });

    test('a folder the caller only reads refuses the convert before the file is transformed', async () => {
        const parent = await folder('convert-read-only');
        const uploaded = await upload(PPTX, 'shared.pptx', parent.id);
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${parent.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: false }],
        });
        const runSpy = spyOn(documentTransformRunner, 'run');
        try {
            const res = await authedRequest(
                ctx.bob.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigenslides`,
                { method: 'POST' },
            );
            expect(res.status).toBe(403);
            expect(runSpy).not.toHaveBeenCalled();
        } finally {
            runSpy.mockRestore();
        }
        expect(await listing(parent.id)).toEqual(['shared.pptx']);
    });

    test('a picture that fails to save trashes the new deck and answers the failure', async () => {
        const parent = await folder('convert-media-fails');
        const uploaded = await upload(PPTX, 'pictures.pptx', parent.id);
        const alice = present(await getUserById(ctx.alice.user.id), 'alice');
        const drive = await getSharedDrive(ctx.alice.user.id, alice);
        const { mount, path } = await drive.resolveFile(mountId, uploaded.id);
        const failure = new ApiError(409, 'media/taken.png is not a file');
        const createSpy = spyOn(drive, 'createFileFromData').mockRejectedValue(failure);
        try {
            expect(await rejectionOf(convertToDocument(drive, mount, path, 'eigenslides', alice, Infinity))).toBe(
                failure,
            );
        } finally {
            createSpy.mockRestore();
        }
        expect(await listing(parent.id)).toEqual(['pictures.pptx']);
    });

    test("a source larger than its row's size claim is read no further than the upload limit and refused", async () => {
        const parent = await folder('convert-understated');
        const uploaded = await upload(PPTX, 'understated.pptx', parent.id);
        const alice = present(await getUserById(ctx.alice.user.id), 'alice');
        const drive = await getSharedDrive(ctx.alice.user.id, alice);
        const { mount, path } = await drive.resolveFile(mountId, uploaded.id);
        // The stored object grew past the upload limit out of band; the row still claims its upload's size.
        const maxBytes = path.size + 1024;
        const readSpy = spyOn(mount, 'readBytes').mockImplementation(
            async (_id, limit) =>
                new ArrayBuffer(Math.min(limit ?? Number.MAX_SAFE_INTEGER, MAX_DECOMPRESSED_BYTES + 1)),
        );
        try {
            expect(
                await rejectionOf(convertToDocument(drive, mount, path, 'eigenslides', alice, maxBytes)),
            ).toMatchObject({
                status: 413,
                message: 'Upload too large',
            });
            expect(readSpy).toHaveBeenCalledWith(path.id, maxBytes + 1);
        } finally {
            readSpy.mockRestore();
        }
        expect(await listing(parent.id)).toEqual(['understated.pptx']);
    });

    test('a source past the byte cap under a smaller size claim is refused before the transform', async () => {
        const parent = await folder('convert-past-cap');
        const uploaded = await upload(PPTX, 'past-cap.pptx', parent.id);
        const alice = present(await getUserById(ctx.alice.user.id), 'alice');
        const drive = await getSharedDrive(ctx.alice.user.id, alice);
        const { mount, path } = await drive.resolveFile(mountId, uploaded.id);
        const readSpy = spyOn(mount, 'readBytes').mockImplementation(
            async (_id, limit) =>
                new ArrayBuffer(Math.min(limit ?? Number.MAX_SAFE_INTEGER, MAX_DECOMPRESSED_BYTES + 1)),
        );
        const runSpy = spyOn(documentTransformRunner, 'run');
        try {
            expect(
                await rejectionOf(convertToDocument(drive, mount, path, 'eigenslides', alice, Infinity)),
            ).toMatchObject({
                status: 413,
                message: 'This presentation is too large to import',
            });
            expect(runSpy).not.toHaveBeenCalled();
        } finally {
            readSpy.mockRestore();
            runSpy.mockRestore();
        }
    });

    test('a .pptx that is no zip is refused before anything is created', async () => {
        const parent = await folder('convert-garbage');
        const uploaded = await upload('not a presentation', 'garbage.pptx', parent.id);
        const res = await convertRequest(uploaded.id);
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Not a valid pptx file');
        expect(await listing(parent.id)).toEqual(['garbage.pptx']);
    });
});

describe('Import… into a deck', () => {
    test("appends the file's slides after the deck's own and leaves its slides and meta alone", async () => {
        const deck = await seededDeck('import-target');
        const result = await assertJson<ImportResult>(await importRequest(deck.id, PPTX));
        expect(result).toEqual({ success: true, summary: '1 table was not imported.' });

        const scene = await readDeck(deck.id);
        expect(scene.frames.map((frame) => frame.name)).toEqual(['Own slide', 'Welcome', '']);
        expect(scene.frames[0]?.id).toBe('fr-own');
        expect(scene.elements[0]?.id).toBe('el-own');
        expect(scene.elements).toHaveLength(5);
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, deck.id);
        expect(doc.getMap('meta').toJSON()).toEqual({ own: 'kept' });
        expect(await mediaNames(deck.id)).toHaveLength(1);
    });

    test("a 4:3 file is letterboxed into a 16:9 deck's frame, the deck's meta left alone", async () => {
        const deck = await seededDeck('import-standard');
        await assertJson<ImportResult>(await importRequest(deck.id, STANDARD_PPTX));
        const scene = await readDeck(deck.id);
        expect(scene.meta).toMatchObject({ slideWidth: 960, slideHeight: 540 });
        expect(scene.elements.find((el) => el.frameId === scene.frames[1]?.id)).toMatchObject({
            x: 240,
            y: 0,
            width: 1440,
            height: 1080,
        });
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, deck.id);
        expect(doc.getMap('meta').toJSON()).toEqual({ own: 'kept' });
    });

    test("a 16:9 file is letterboxed into a 4:3 deck's frame, the deck staying 4:3", async () => {
        const deck = await seededDeck('import-into-standard', { slideSize: '4:3' });
        await assertJson<ImportResult>(await importRequest(deck.id, WIDE_PPTX));
        const scene = await readDeck(deck.id);
        expect(scene.meta).toMatchObject({ slideWidth: 960, slideHeight: 720 });
        expect(scene.elements.find((el) => el.frameId === scene.frames[1]?.id)).toMatchObject({
            x: 0,
            y: 180,
            width: 1920,
            height: 1080,
        });
    });

    test('a second import of the same file appends again, its pictures under names of their own', async () => {
        const deck = await seededDeck('import-twice');
        await assertJson<ImportResult>(await importRequest(deck.id, PPTX));
        await assertJson<ImportResult>(await importRequest(deck.id, PPTX));
        expect((await readDeck(deck.id)).frames).toHaveLength(5);
        expect(new Set(await mediaNames(deck.id)).size).toBe(2);
    });

    test('inserts after the slide the request names, before the slides that follow it', async () => {
        const deck = await seededDeck('import-after-current');
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, deck.id);
        writeFrameInDoc(doc, { id: 'fr-last', index: 'a5', name: 'Last slide' });
        await assertJson<ImportResult>(await importRequest(deck.id, PPTX, 'mode=insert&afterFrameId=fr-own'));
        const scene = await readDeck(deck.id);
        expect(scene.frames.map((frame) => frame.name)).toEqual(['Own slide', 'Welcome', '', 'Last slide']);
        expect(await versionNames(deck.id)).toEqual([]);
    });

    test('a Drive pick inserts after the slide its body names, as an upload does', async () => {
        const deck = await seededDeck('import-from-drive-after-current');
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, deck.id);
        writeFrameInDoc(doc, { id: 'fr-last', index: 'a5', name: 'Last slide' });
        const source = await upload(PPTX, 'import-from-drive-after-current.pptx');
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${deck.id}/import-from-drive`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sourceOwnerId: ctx.alice.user.id,
                    sourceMountId: mountId,
                    sourcePathId: source.id,
                    mode: 'insert',
                    afterFrameId: 'fr-own',
                }),
            },
        );
        await assertJson<ImportResult>(res);
        const scene = await readDeck(deck.id);
        expect(scene.frames.map((frame) => frame.name)).toEqual(['Own slide', 'Welcome', '', 'Last slide']);
    });

    test("a replace swaps the deck's slides and page for the file's, after saving a version that restores them", async () => {
        // A deck of a build that stored no height.
        const deck = await seededDeck('import-replace', { slideSize: '4:3' });
        const result = await assertJson<ImportResult>(await importRequest(deck.id, PORTRAIT_PPTX, 'mode=replace'));
        expect(result).toEqual({ success: true, summary: null });

        const scene = await readDeck(deck.id);
        expect(scene.meta).toMatchObject({ slideWidth: 540, slideHeight: 960 });
        expect(scene.frames).toHaveLength(1);
        expect(scene.frames[0]?.id).not.toBe('fr-own');
        expect(scene.elements).toHaveLength(1);
        expect(scene.elements[0]).toMatchObject({ x: 0, y: 0, width: 1920 });
        expect(scene.elements[0]?.height).toBeCloseTo((1920 * 16) / 9, 6);

        const versions = await versionNames(deck.id);
        expect(versions).toHaveLength(1);
        await restoreVersion(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, deck.id, versions[0]);
        const restored = await readDeck(deck.id);
        expect(restored.frames.map((frame) => frame.id)).toEqual(['fr-own']);
        expect(restored.elements.map((el) => el.id)).toEqual(['el-own']);
        expect(restored.meta).toMatchObject({ slideWidth: 960, slideHeight: 720 });
    });

    test('what a colleague adds while the pictures are saved is in the version a replace keeps', async () => {
        const deck = await seededDeck('import-replace-peer');
        const alice = present(await getUserById(ctx.alice.user.id), 'alice');
        const { drive } = await getHome(alice.id);
        const { path } = await drive.resolveFile(mountId, deck.id);
        const { doc } = await drive.getCollabDocument(mountId, deck.id);
        const realCreate = drive.createFileFromData.bind(drive);
        const createSpy = spyOn(drive, 'createFileFromData').mockImplementation(
            async (...args: Parameters<Drive['createFileFromData']>) => {
                const created = await realCreate(...args);
                writeFrameInDoc(doc, { id: 'fr-peer', index: 'a1', name: 'Slide of a colleague' });
                return created;
            },
        );
        try {
            await importIntoDocument(drive, path, Buffer.from(PPTX), 'pptx', { mode: 'replace' }, alice, 'foreground');
        } finally {
            createSpy.mockRestore();
        }
        expect((await readDeck(deck.id)).frames.map((frame) => frame.id)).not.toContain('fr-peer');

        const [newest] = await versionNames(deck.id);
        await restoreVersion(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, deck.id, newest);
        expect((await readDeck(deck.id)).frames.map((frame) => frame.id)).toEqual(['fr-own', 'fr-peer']);
    });

    test('a replace with a .pptx with no slides says so, leaves the deck untouched and saves no version', async () => {
        const deck = await seededDeck('import-replace-empty');
        const before = await readDeck(deck.id);
        const result = await assertJson<ImportResult>(await importRequest(deck.id, EMPTY_PPTX, 'mode=replace'));
        expect(result).toEqual({ success: true, summary: 'This presentation has no slides' });
        expect(await readDeck(deck.id)).toEqual(before);
        expect(await versionNames(deck.id)).toEqual([]);
    });

    test('a mode the route does not know is refused', async () => {
        const deck = await seededDeck('import-unknown-mode');
        expect((await importRequest(deck.id, PPTX, 'mode=merge')).status).toBe(422);
        expect((await importRequest(deck.id, PPTX, '')).status).toBe(422);
    });

    test('a .pptx with no slides says so and leaves the deck untouched', async () => {
        const deck = await seededDeck('import-empty');
        const before = await readDeck(deck.id);
        const result = await assertJson<ImportResult>(await importRequest(deck.id, EMPTY_PPTX));
        expect(result).toEqual({ success: true, summary: 'This presentation has no slides' });
        expect(await readDeck(deck.id)).toEqual(before);
    });

    test('a body that is no zip is a 400 and leaves the deck untouched', async () => {
        const deck = await seededDeck('import-garbage');
        const before = await readDeck(deck.id);
        const res = await importRequest(deck.id, toTransferableBuffer(new TextEncoder().encode('not a presentation')));
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Not a valid pptx file');
        expect(await readDeck(deck.id)).toEqual(before);
    });

    test('a deck closed while the file is transformed still gets its slides, saved', async () => {
        const deck = await seededDeck('import-closed-meanwhile');
        const alice = present(await getUserById(ctx.alice.user.id), 'alice');
        const drive = await getSharedDrive(ctx.alice.user.id, alice);
        const { path } = await drive.resolveFile(mountId, deck.id);
        const home = await getHome(ctx.alice.user.id);

        // The last tab leaving during a long queue and transform: the linger closes the deck before the commit.
        const realRun = documentTransformRunner.run.bind(documentTransformRunner);
        const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
            const response = await realRun(request, opts);
            if (request.kind === 'import') await home.drive.closeCollabDocument(mountId, deck.id);
            return response;
        });
        try {
            expect(await importIntoDocument(drive, path, Buffer.from(PPTX), 'pptx', INSERT, alice, 'foreground')).toBe(
                '1 table was not imported.',
            );
        } finally {
            runSpy.mockRestore();
        }
        await home.drive.closeCollabDocument(mountId, deck.id);
        expect((await readDeck(deck.id)).frames.map((frame) => frame.name)).toEqual(['Own slide', 'Welcome', '']);
    });

    test.each(['insert', 'replace'] as const)(
        'a deck trashed while the file is transformed answers 404 on %s',
        async (mode) => {
            const deck = await seededDeck(`import-trashed-${mode}`);
            const alice = present(await getUserById(ctx.alice.user.id), 'alice');
            const { drive } = await getHome(alice.id);
            const { path } = await drive.resolveFile(mountId, deck.id);
            const realRun = documentTransformRunner.run.bind(documentTransformRunner);
            const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
                const response = await realRun(request, opts);
                if (request.kind === 'import') await drive.deletePath(mountId, deck.id, alice);
                return response;
            });
            try {
                const refusal = await rejectionOf(
                    importIntoDocument(drive, path, Buffer.from(PPTX), 'pptx', { mode }, alice, 'foreground'),
                );
                expect(refusal).toMatchObject({ status: 404 });
            } finally {
                runSpy.mockRestore();
            }
        },
    );

    test('write revoked while the pictures are saved blocks the slides', async () => {
        const deck = await seededDeck('import-acl-race-media');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${deck.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        const bob = present(await getUserById(ctx.bob.user.id), 'bob');
        const bobDrive = await getSharedDrive(ctx.alice.user.id, bob);
        const { path } = await bobDrive.resolveFile(mountId, deck.id);

        const realCreate = bobDrive.createFileFromData.bind(bobDrive);
        const createSpy = spyOn(bobDrive, 'createFileFromData').mockImplementation(
            async (...args: Parameters<Drive['createFileFromData']>) => {
                const created = await realCreate(...args);
                await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${deck.id}/acl`, {
                    add: [{ id: ctx.bob.user.id, read: true, write: false }],
                });
                return created;
            },
        );

        const before = await readDeck(deck.id);
        try {
            expect(
                await rejectionOf(
                    importIntoDocument(bobDrive, path, Buffer.from(PPTX), 'pptx', INSERT, bob, 'foreground'),
                ),
            ).toEqual(new ApiError(403, 'No write permission'));
        } finally {
            createSpy.mockRestore();
        }
        expect(await readDeck(deck.id)).toEqual(before);
    });

    test('write revoked during the deck lookup blocks the commit', async () => {
        const deck = await seededDeck('import-acl-race');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${deck.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });
        const bob = present(await getUserById(ctx.bob.user.id), 'bob');
        const bobDrive = await getSharedDrive(ctx.alice.user.id, bob);
        const { path } = await bobDrive.resolveFile(mountId, deck.id);

        const realGet = bobDrive.getCollabDocument.bind(bobDrive);
        const getSpy = spyOn(bobDrive, 'getCollabDocument').mockImplementation(async (id, pathId) => {
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${deck.id}/acl`, {
                add: [{ id: ctx.bob.user.id, read: true, write: false }],
            });
            return realGet(id, pathId);
        });

        const before = await readDeck(deck.id);
        try {
            expect(
                await rejectionOf(
                    importIntoDocument(bobDrive, path, Buffer.from(TEXT_PPTX), 'pptx', INSERT, bob, 'foreground'),
                ),
            ).toEqual(new ApiError(403, 'No write permission'));
        } finally {
            getSpy.mockRestore();
        }
        expect(await readDeck(deck.id)).toEqual(before);
    });
});
