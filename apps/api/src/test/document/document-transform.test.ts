import { beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { DEFAULT_NORMAL_STYLE, PAGE_ROOT, pageRecord, STYLE_ROOT } from '@workspace/lib/docs/eigendoc';
import type { Sheet } from '@workspace/lib/sheets';
import { decodeSheetsSnapshot, encodeSheetsSnapshot } from '@workspace/lib/sheets';
import type { DrivePath } from '@workspace/lib/types/drive';
import {
    DRIVE_MIME_DOC,
    DRIVE_MIME_SHEETS,
    DRIVE_MIME_SLIDES,
    DRIVE_TYPE_DOC,
    DRIVE_TYPE_SHEETS,
    DRIVE_TYPE_SLIDES,
    stripEigenExtension,
} from '@workspace/lib/types/drive';
import * as engine from '@workspace/sheet/engine';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import * as Y from 'yjs';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import * as collabSchema from '../../lib/collab/schema';
import { getPublicOrigin } from '../../lib/config/server-config';
import { ApiError } from '../../lib/core/errors';
import { parseXml } from '../../lib/core/xml';
import {
    commitEigendocImport,
    readEigendocBands,
    readEigendocFromDoc,
    readEigendocPage,
    readEigendocStyle,
} from '../../lib/document/doc';
import { docSchema } from '../../lib/document/doc-schema';
import { buildPreviewUrlMap } from '../../lib/document/media';
import { readSheetsFromDoc, SERVER_RECALC_BUDGET } from '../../lib/document/sheets';
import { captureCollabSource } from '../../lib/document/transform/collab-source';
import type {
    DocumentTransformRequest,
    DocumentTransformResponse,
    TransformError,
} from '../../lib/document/transform/protocol';
import { toTransferableBuffer, toTransferableText } from '../../lib/document/transform/protocol';
import { runTransformToBytes, runTransformToExtractedText } from '../../lib/document/transform/run-transform';
import { documentTransformRunner, TRANSFORM_LIMITS } from '../../lib/document/transform/runner';
import type { Drive } from '../../lib/drive';
import { writeDocx } from '../../lib/export/doc/docx/to-docx';
import { exportDocument, runDocumentExport } from '../../lib/export/export-document';
import { collectExportMedia } from '../../lib/export/media';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import { getHome } from '../../lib/home/get-home';
import { docxToPmJson } from '../../lib/import/doc/from-docx';
import type { ImportedMedia } from '../../lib/import/image-types';
import { convertToDocument, importIntoDocument } from '../../lib/import/import-document';
import { IMPORT_MESSAGES } from '../../lib/import/messages';
import { xlsxToSheets } from '../../lib/import/sheets/from-xlsx';
import { importXlsxToSheetsSnapshot } from '../../lib/import/sheets/transform';
import type { Mount } from '../../lib/mount';
import { MAX_DECOMPRESSED_BYTES, openZip } from '../../lib/ooxml/zip';
import { renderEigendocPreviewBody } from '../../lib/preview/eigendoc-render';
import { renderEigensheetsPreviewBody } from '../../lib/preview/eigensheets-render';
import { renderEigenslidesPreviewBody } from '../../lib/preview/eigenslides-render';
import { renderEigenvectorPreviewBody } from '../../lib/preview/eigenvector-render';
import * as previewCache from '../../lib/preview/preview-cache';
import * as thumbnails from '../../lib/shared/thumbnails';
import type { User } from '../../lib/user';
import {
    buildAllFeaturesDocJson,
    buildGoldenDeckScene,
    buildGoldenDocJson,
    buildGoldenVectorScene,
    editGoldenDeckTitle,
    GOLDEN_BEYOND_CAP,
    GOLDEN_MEDIA_NAME,
    seedDeckDoc,
    seedDocumentMedia,
    seedEigendoc,
    seedVectorDoc,
} from '../fixtures/golden-documents';
import { buildGoldenDocx, GOLDEN_DOCX_IMAGE_NAME, unprefixed } from '../fixtures/golden-docx';
import { buildGoldenOps, buildGoldenSheets, GOLDEN_ROW1_TOTAL, seedSheetsDoc } from '../fixtures/heavy-sheets';
import {
    exportBytes,
    importDocUpdate,
    importSnapshot,
    previewBody,
    readPersistedDoc,
} from '../fixtures/transform-results';
import { linkRels, OFFICE_COLORS, rowsXml, styleSheet, xlsxFixture } from '../fixtures/xlsx';
import { seedFile } from '../mount-test-helpers';
import {
    authedRequest,
    driveGet,
    driveGetList,
    drivePost,
    driveUpload,
    eventually,
    getTestContext,
    NO_MEDIA,
    TEST_PNG_BYTES,
} from '../setup';

// End-to-end validation of the off-thread eigensheets preview and exports: Worker
// output must equal the same pipeline executed on the main thread, corruption and
// recalc failures surface as warnings (never as a failed preview/export), and the
// preview cache keeps its dedupe/stale-while-revalidate contract on top of the runner.

const GARBAGE = Buffer.from([0xde, 0xad, 0xbe, 0xef, 1, 2, 3, 4, 5, 6, 7, 8]);

// The production limits for the runner calls this suite makes directly, in place of
// the route seams.
const PREVIEW_OPTIONS = { ...TRANSFORM_LIMITS.preview, priority: 'foreground' } as const;
const EXPORT_OPTIONS = { ...TRANSFORM_LIMITS.export, priority: 'foreground' } as const;

function sha256(data: ArrayBuffer | Buffer | string): string {
    return new Bun.CryptoHasher('sha256').update(data).digest('hex');
}

// The runner is a process-wide singleton that background search reindexes also drive, so
// a bare mock can be consumed by an unrelated extract job. Intercept the FIRST job of the
// kind under test and let every other job run for real.
function interceptRunOnce(kind: DocumentTransformRequest['kind'], handler: () => Promise<DocumentTransformResponse>) {
    const real = documentTransformRunner.run.bind(documentTransformRunner);
    let used = false;
    return spyOn(documentTransformRunner, 'run').mockImplementation((request, opts) => {
        if (used || request.kind !== kind) return real(request, opts);
        used = true;
        return handler();
    });
}

// Same reason, one admission refusal only: a concurrent background reindex must not
// be caught in the window.
function refuseAdmissionOnce() {
    const real = documentTransformRunner.assertAdmissible.bind(documentTransformRunner);
    let used = false;
    return spyOn(documentTransformRunner, 'assertAdmissible').mockImplementation((priority) => {
        if (used) return real(priority);
        used = true;
        throw new ApiError(503, 'The server is busy, please try again in a moment');
    });
}

// Same reason, for the tests that count runner calls instead of replacing them.
function callsOfKind(
    spy: ReturnType<typeof spyOn<typeof documentTransformRunner, 'run'>>,
    kind: DocumentTransformRequest['kind'],
) {
    return spy.mock.calls.filter(([request]) => request.kind === kind);
}

let ctx: Awaited<ReturnType<typeof getTestContext>>;
let rootId: string;
const mountId = 'default';

beforeAll(async () => {
    ctx = await getTestContext();
    const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
    rootId = root.id;
});

// Corrupt only the newest update — the base write must survive so the transform
// still has content to render. Returns the repair: the home is the whole suite's, and
// a server backup in a later file fails a home holding a document it cannot read.
async function corruptNewestUpdate(mount: Mount, drivePath: DrivePath): Promise<() => Promise<void>> {
    const setNewestUpdate = async (updateData: Buffer): Promise<Buffer> => {
        const dataDbPath = await mount.getChildByName(drivePath.id, 'data.db');
        return mount.withDatabase(COLLAB_DB_CONFIG, dataDbPath!.id, async (managedDb) => {
            const last = managedDb.db.select().from(collabSchema.docUpdates).all().at(-1);
            if (!last) throw new Error(`${drivePath.name}: no update to corrupt`);
            managedDb.db
                .update(collabSchema.docUpdates)
                .set({ updateData })
                .where(eq(collabSchema.docUpdates.id, last.id))
                .run();
            return last.updateData;
        });
    };
    const original = await setNewestUpdate(GARBAGE);
    return async () => {
        await setNewestUpdate(original);
    };
}

async function seedDoc(fileName: string): Promise<DrivePath> {
    const sheetsPath = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/sheets`,
        { fileName },
    );
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
    seedSheetsDoc(collab.doc, buildGoldenSheets(), buildGoldenOps());
    return sheetsPath;
}

describe('document transform (eigensheets preview)', () => {
    async function previewRequest(pathId: string) {
        return authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/text-preview`,
        );
    }

    // updatedAt has second granularity, so a same-second touch would keep the cache stamp and the "new version" would be
    // served as current: the touch moves it a whole second on.
    async function bumpUpdatedAt(pathId: string): Promise<void> {
        const home = await getHome(ctx.alice.user.id);
        const before = (await home.drive.resolveFile(mountId, pathId)).path.updatedAt.getTime();
        await home.drive.touchUpdatedAt(mountId, pathId, new Date(before + 1000));
    }

    // A transform spawns a child, so its background job gets a longer budget than eventually's default.
    const TRANSFORM_SETTLE_MS = 4_000;

    function backgroundPreviewRun(runSpy: ReturnType<typeof spyOn<typeof documentTransformRunner, 'run'>>) {
        return eventually(
            async () => callsOfKind(runSpy, 'preview')[0],
            'the background regeneration',
            TRANSFORM_SETTLE_MS,
        );
    }

    test('Worker preview equals the same pipeline run on the main thread', async () => {
        const sheetsPath = await seedDoc('worker-equivalence');
        const home = await getHome(ctx.alice.user.id);
        const { mount, path } = await home.drive.resolveFile(mountId, sheetsPath.id);

        // Main-thread execution of the exact Worker pipeline (capture → materialize
        // → render/sanitize), against the Worker execution via the real runner.
        const mediaUrls = await buildPreviewUrlMap(mount, path);
        const persisted = await readPersistedDoc(mount, path);
        const direct = renderEigensheetsPreviewBody(persisted, mediaUrls);
        persisted.destroy();

        const response = await documentTransformRunner.run(
            { kind: 'preview', documentType: 'eigensheets', mediaUrls, source: await captureCollabSource(mount, path) },
            PREVIEW_OPTIONS,
        );
        expect(previewBody(response)).toBe(direct.body);
        expect(response.ok && response.warnings).toEqual(direct.warnings);
    }, 60_000);

    test('a corrupt update blob surfaces as a warning, not a failed preview', async () => {
        // Every documentType skips corrupt blobs on one shared worker.ts path — this
        // covers the preview side of it, the eigenslides export test the export side.
        const sheetsPath = await seedDoc('worker-corrupt-update');
        const home = await getHome(ctx.alice.user.id);
        const { mount, path } = await home.drive.resolveFile(mountId, sheetsPath.id);

        const repair = await corruptNewestUpdate(mount, path);

        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const response = await documentTransformRunner.run(
                {
                    kind: 'preview',
                    documentType: 'eigensheets',
                    mediaUrls: NO_MEDIA,
                    source: await captureCollabSource(mount, path),
                },
                PREVIEW_OPTIONS,
            );
            expect(response.ok && response.warnings).toContainEqual({ code: 'corrupt-blobs-skipped', count: 1 });
            expect(previewBody(response).length).toBeGreaterThan(0);
        } finally {
            errorSpy.mockRestore();
            await repair();
        }
    }, 60_000);

    test('recalc policy: only the export read recalcs; its failure serves replayed values with a warning', async () => {
        const original = { ...engine };
        mock.module('@workspace/sheet/engine', () => ({
            ...original,
            recalcSheets: () => {
                throw new Error('forced recalc failure');
            },
        }));
        try {
            const doc = new Y.Doc();
            const sheets: Sheet[] = [
                {
                    id: 'sheet-1',
                    name: 'Sheet1',
                    order: 0,
                    config: {},
                    celldata: [
                        { r: 0, c: 0, v: { v: 'replayed-value', m: 'replayed-value', ct: { fa: 'General', t: 'g' } } },
                        { r: 0, c: 1, v: { f: '=A1' } },
                    ],
                },
            ];
            doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));

            // Default read (the export path) attempts recalc and falls back.
            const fromDoc = readSheetsFromDoc(doc);
            expect(fromDoc.recalcError).toBe('forced recalc failure');
            expect(fromDoc.sheets[0].celldata?.[0]?.v?.v).toBe('replayed-value');

            const exported = await renderEigensheetsExport(doc, 'html', 'Warned', async () => []);
            expect(exported.warnings).toContainEqual({ code: 'recalc-failed', message: 'forced recalc failure' });
            expect(new TextDecoder().decode(exported.data)).toContain('replayed-value');

            // The preview read never invokes recalc, so the forced failure is unreachable.
            const { body, warnings } = renderEigensheetsPreviewBody(doc, NO_MEDIA);
            expect(warnings).toEqual([]);
            expect(body).toContain('replayed-value');
        } finally {
            mock.module('@workspace/sheet/engine', () => original);
        }
    });

    test("the export's recalc runs under the server's budget", () => {
        const original = { ...engine };
        const budgets: unknown[] = [];
        mock.module('@workspace/sheet/engine', () => ({
            ...original,
            recalcSheets: (sheets: Sheet[], options?: Parameters<typeof original.recalcSheets>[1]) => {
                budgets.push(options);
                return original.recalcSheets(sheets, options);
            },
        }));
        try {
            const doc = new Y.Doc();
            const sheets: Sheet[] = [
                { id: 'sheet-1', name: 'Sheet1', order: 0, config: {}, celldata: [{ r: 0, c: 0, v: { f: '=1+1' } }] },
            ];
            doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));
            expect(readSheetsFromDoc(doc).sheets[0].celldata?.[0]?.v?.v).toBe(2);
            expect(budgets).toEqual([SERVER_RECALC_BUDGET]);
        } finally {
            mock.module('@workspace/sheet/engine', () => original);
        }
    });

    test('byte guard replaces an oversized body with the truncated notice, never a sliced string', async () => {
        // The budget counts cells, not bytes — one enormous cell sails through
        // 200×50/10k and only the byte guard stands between it and the cache.
        const doc = new Y.Doc();
        const huge = 'x'.repeat(9_000_000);
        const sheets: Sheet[] = [
            {
                id: 'sheet-1',
                name: 'Sheet1',
                order: 0,
                config: {},
                celldata: [{ r: 0, c: 0, v: { v: huge, m: huge, ct: { fa: 'General', t: 'g' } } }],
            },
        ];
        doc.getMap('state').set('snapshot', encodeSheetsSnapshot(sheets, { computed: false }));

        const { body, warnings } = renderEigensheetsPreviewBody(doc, NO_MEDIA);
        expect(warnings.some((warning) => warning.code === 'byte-guard-truncated')).toBe(true);
        expect(body).toContain('Preview truncated');
        expect(body.length).toBeLessThan(1000);
    }, 60_000);

    test('concurrent first-miss previews share one transform job', async () => {
        const sheetsPath = await seedDoc('cache-shared-generation');
        const runSpy = spyOn(documentTransformRunner, 'run');
        try {
            const [a, b] = await Promise.all([previewRequest(sheetsPath.id), previewRequest(sheetsPath.id)]);
            expect(a.status).toBe(200);
            expect(b.status).toBe(200);
            const [bodyA, bodyB] = [await a.json(), await b.json()];
            expect(bodyA.body).toBe(bodyB.body);
            expect(callsOfKind(runSpy, 'preview')).toHaveLength(1);
        } finally {
            runSpy.mockRestore();
        }
    }, 60_000);

    test('concurrent stale previews serve immediately and share one background regeneration', async () => {
        const sheetsPath = await seedDoc('cache-stale-regen');
        const first = await previewRequest(sheetsPath.id);
        expect(first.status).toBe(200);
        await bumpUpdatedAt(sheetsPath.id);

        // The regeneration is held until all three have answered, so none can find it already landed.
        const real = documentTransformRunner.run.bind(documentTransformRunner);
        const regeneration = Promise.withResolvers<void>();
        const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
            if (request.kind === 'preview') await regeneration.promise;
            return real(request, opts);
        });
        try {
            // Three tiles of one stale document arrive together: all served stale, and the
            // in-flight map folds them into ONE background regeneration.
            const staleResponses = await Promise.all([
                previewRequest(sheetsPath.id),
                previewRequest(sheetsPath.id),
                previewRequest(sheetsPath.id),
            ]);
            for (const stale of staleResponses) {
                expect(stale.status).toBe(200);
                expect(stale.headers.get('cache-control')).toBe('no-store');
            }

            // The regeneration is enqueued off the response path, so wait for it rather than
            // asserting on how many ticks the capture takes before the runner sees the job.
            const [, opts] = await backgroundPreviewRun(runSpy);
            expect(opts.priority).toBe('background');
            regeneration.resolve();

            // It converges: a later request serves the fresh current version.
            const fresh = await eventually(
                async () => {
                    const res = await previewRequest(sheetsPath.id);
                    return res.headers.get('cache-control') === 'no-store' ? undefined : res;
                },
                'the regenerated preview',
                TRANSFORM_SETTLE_MS,
            );
            expect(fresh.status).toBe(200);
            // Exactly one — not "at least one" — once everything has settled.
            expect(callsOfKind(runSpy, 'preview')).toHaveLength(1);
        } finally {
            regeneration.resolve();
            runSpy.mockRestore();
        }
    }, 60_000);

    test("an owner's request that finds no previous version builds in the foreground beside the background regeneration", async () => {
        const sheetsPath = await seedDoc('cache-regen-landed');
        const first = await previewRequest(sheetsPath.id);
        expect(first.status).toBe(200);
        await bumpUpdatedAt(sheetsPath.id);
        const home = await getHome(ctx.alice.user.id);
        const { mount } = await home.drive.resolveFile(mountId, sheetsPath.id);

        // Hold the background regeneration open so the second request arrives while it is
        // in flight — the moment a landing regeneration's prune can take the previous version.
        const real = documentTransformRunner.run.bind(documentTransformRunner);
        const held = Promise.withResolvers<void>();
        const runSpy = spyOn(documentTransformRunner, 'run').mockImplementation(async (request, opts) => {
            if (request.kind === 'preview' && opts.priority === 'background') await held.promise;
            return real(request, opts);
        });
        try {
            const stale = await previewRequest(sheetsPath.id);
            expect(stale.headers.get('cache-control')).toBe('no-store');
            await backgroundPreviewRun(runSpy);

            // The previous version is gone (as after a prune), so nothing is left to serve stale.
            for (const name of await fs.promises.readdir(mount.previewsDir)) {
                if (name.startsWith(`${sheetsPath.id}-`)) await fs.promises.unlink(path.join(mount.previewsDir, name));
            }
            const fresh = await previewRequest(sheetsPath.id);
            expect(fresh.status).toBe(200);
            expect(fresh.headers.get('cache-control')).not.toBe('no-store');
            expect(callsOfKind(runSpy, 'preview').map(([, opts]) => opts.priority)).toEqual([
                'background',
                'foreground',
            ]);
        } finally {
            held.resolve();
            runSpy.mockRestore();
        }
    }, 60_000);

    test('a failed background regeneration leaves the stale version served', async () => {
        const sheetsPath = await seedDoc('cache-failed-regen');
        const first = await previewRequest(sheetsPath.id);
        expect(first.status).toBe(200);
        const firstBody = (await first.json()).body;
        await bumpUpdatedAt(sheetsPath.id);

        const runSpy = interceptRunOnce('preview', async () => ({
            ok: false as const,
            error: { code: 'crashed' as const, message: 'forced failure' },
        }));
        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const stale = await previewRequest(sheetsPath.id);
            expect(stale.status).toBe(200);
            expect(stale.headers.get('cache-control')).toBe('no-store');
            // Wait for the failure itself, or a late regeneration makes the assertion below vacuous.
            await eventually(
                async () => errorSpy.mock.calls.find(([line]) => String(line).includes('Failed to generate')),
                'the failed regeneration',
                TRANSFORM_SETTLE_MS,
            );

            // Still served (from the prior version), no corrupt current entry.
            const again = await previewRequest(sheetsPath.id);
            expect(again.status).toBe(200);
            expect((await again.json()).body).toBe(firstBody);
        } finally {
            errorSpy.mockRestore();
            runSpy.mockRestore();
        }
    }, 60_000);

    test('runner overload surfaces as 503 on a first-miss preview, not a 404', async () => {
        const sheetsPath = await seedDoc('cache-overload-503');
        const runSpy = interceptRunOnce('preview', () => {
            throw new ApiError(503, 'The server is busy, please try again in a moment');
        });
        try {
            const res = await previewRequest(sheetsPath.id);
            expect(res.status).toBe(503);
            expect(await res.text()).toContain('busy');
        } finally {
            runSpy.mockRestore();
        }
    }, 60_000);
});

// The golden workbook's HTML download and the document fed to WeasyPrint, its @page fit to the widest and tallest
// sheet, pinned byte for byte: a hash moves only with an intentional renderer change (last moved when it embedded
// only the font slices its text touches and its stacks took the emoji and CJK faces).
const GOLDEN_EXPORT_HTML_SHA256 = 'a7d1ebe83789b87ccd5cb32301eefb99125b59c43431cdece3696b8e99ba9bbf';
const GOLDEN_EXPORT_PDF_HTML_SHA256 = '3ff130079f709fdabba354497d6705a7f3a94c9f060e446eb79ba34e6563c688';

describe('document transform (eigensheets export)', () => {
    let golden: { mount: Mount; path: DrivePath };

    beforeAll(async () => {
        const sheetsPath = await seedDoc('golden-export');
        const home = await getHome(ctx.alice.user.id);
        golden = await home.drive.resolveFile(mountId, sheetsPath.id);
    });

    test('html export through the Worker matches the pinned golden bytes', async () => {
        const result = await exportDocument(golden.mount, golden.path, 'html', 'foreground');
        expect(sha256(result.data)).toBe(GOLDEN_EXPORT_HTML_SHA256);
    }, 120_000);

    test('pdf-html export through the Worker matches the pinned golden bytes', async () => {
        // The stage before htmlToPdf: the wrapped document WeasyPrint renders, with
        // the @page size derived from the widest/tallest sheet.
        const job = {
            kind: 'export',
            documentType: 'eigensheets',
            format: 'pdf-html',
            title: 'golden-export',
        } as const;
        const { data: html } = await runTransformToBytes(golden.mount, golden.path, job, {});
        expect(sha256(html)).toBe(GOLDEN_EXPORT_PDF_HTML_SHA256);
    }, 120_000);

    test('xlsx export through the Worker returns a parseable workbook', async () => {
        const result = await exportDocument(golden.mount, golden.path, 'xlsx', 'foreground');
        const sheets = xlsxToSheets(result.data);
        expect(sheets.map((sheet) => sheet.name)).toEqual(['Dashboard', 'Data', 'Empty']);
        const cell = (r: number, c: number) => sheets[0].celldata?.find((d) => d.r === r && d.c === c)?.v;
        expect(cell(1, 1)).toMatchObject({ v: 48 });
        // Recalc ran in the Worker before the workbook was written.
        expect(cell(1, 5)).toMatchObject({ f: '=SUM(B2:E2)', v: GOLDEN_ROW1_TOTAL });
    }, 120_000);

    test("a PDF export's render queues at the export's priority", async () => {
        const hold = spyOn(documentTransformRunner, 'hold').mockImplementation(() => Promise.reject(new Error('held')));
        try {
            await expect(exportDocument(golden.mount, golden.path, 'pdf', 'background')).rejects.toThrow('held');
            expect(hold.mock.calls[0][1].priority).toBe('background');
        } finally {
            hold.mockRestore();
        }
    }, 120_000);
});

// Recorded from the import pipeline (xlsxToSheets + recalcImportedSheets +
// encodeSheetsSnapshot) over buildImportFixture(), so the Worker and the main
// thread are proven to emit the same bytes. Regenerate only for an intentional
// converter or wire-format change (last moved when a link moved onto its cell).
const GOLDEN_IMPORT_SNAPSHOT_SHA256 = '905d934e750736c33ea94e6e4393dc9cb2685d8c6ba6883a78357d99692c67aa';

// Small but representative workbook: values, a stale cached formula result the
// import recalc must correct, styles, a date format, a merge, a column width, a
// second sheet and a hyperlink.
async function buildImportFixture(): Promise<ArrayBuffer> {
    return toTransferableBuffer(
        xlsxFixture({
            colors: OFFICE_COLORS,
            styles: styleSheet({
                numFmts: { 164: 'dd/mm/yyyy' },
                fonts: ['<font><b/><color rgb="FF0000FF"/></font>'],
                fills: ['<fill><patternFill patternType="solid"><fgColor rgb="FFEEEEEE"/></patternFill></fill>'],
                xfs: [
                    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0"/>',
                    '<xf numFmtId="0" fontId="0" fillId="2" borderId="0"/>',
                    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0"/>',
                ],
            }),
            parts: [linkRels(2, ['https://example.com/report'])],
            sheets: [
                {
                    name: 'Data',
                    before: '<cols><col min="1" max="1" width="18" customWidth="1"/></cols>',
                    data: rowsXml([
                        ['A1', 'Region', 1],
                        ['B1', 'Count', 2],
                        ['A2', 'North'],
                        ['B2', 42],
                        ['C2', 45366, 3], // 2024-03-15
                        ['A3', 'South'],
                        ['B3', 7],
                        ['B4', { formula: 'SUM(B2:B3)', result: 999 }],
                        ['A6', 'Merged footer'],
                    ]),
                    after: '<mergeCells count="1"><mergeCell ref="A6:B6"/></mergeCells>',
                },
                {
                    name: 'Notes',
                    data: rowsXml([
                        ['A1', 'Second sheet'],
                        ['A2', 'link'],
                    ]),
                    after: '<hyperlinks><hyperlink ref="A2" r:id="rId1"/></hyperlinks>',
                },
            ],
        }),
    );
}

async function importRequest(pathId: string, body: ArrayBuffer): Promise<Response> {
    return authedRequest(
        ctx.alice.user.sessionToken,
        `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/import?mode=replace`,
        {
            method: 'POST',
            body,
        },
    );
}

// The xlsx and docx import/convert failure contracts are identical — same routes, same
// statuses, the same untouched-target guarantee — so both formats run through one pair
// of helpers over their own fixture.
type ImportFormatFixture = {
    extension: 'xlsx' | 'docx';
    createType: 'sheets' | 'doc';
    targetType: 'eigensheets' | 'eigendoc';
    mimeType: string;
    build: () => Promise<ArrayBuffer>;
    readState: (pathId: string) => Promise<unknown>;
    expectSeeded: (state: unknown) => void;
    tooLarge: string;
};

async function liveState(pathId: string, read: (doc: Y.Doc) => unknown): Promise<unknown> {
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, pathId);
    return read(collab.doc);
}

const XLSX_FIXTURE: ImportFormatFixture = {
    extension: 'xlsx',
    createType: 'sheets',
    targetType: 'eigensheets',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    build: buildImportFixture,
    readState: (pathId) => liveState(pathId, (doc) => doc.getMap('state').get('snapshot')),
    expectSeeded: (state) => expect(typeof state).toBe('string'),
    tooLarge: IMPORT_MESSAGES.xlsx.tooLarge,
};

const DOCX_FIXTURE: ImportFormatFixture = {
    extension: 'docx',
    createType: 'doc',
    targetType: 'eigendoc',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    build: () => buildGoldenDocx(TEST_PNG_BYTES),
    readState: (pathId) => liveState(pathId, readEigendocFromDoc),
    expectSeeded: (state) => expect((state as JSONContent).content?.length).toBeGreaterThan(0),
    tooLarge: IMPORT_MESSAGES.docx.tooLarge,
};

// A crashed child is the server's failure; one that ran out of memory says the file was too large for it, in the
// format's words.
const FAILED_IMPORTS = [
    ['crashed', 500, () => 'Internal server error'],
    ['out-of-memory', 413, (fixture: ImportFormatFixture) => fixture.tooLarge],
] as const;

async function expectFailedImportLeavesTargetUntouched(
    fixture: ImportFormatFixture,
    code: TransformError['code'],
    status: number,
    message: string,
): Promise<void> {
    const target = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/${fixture.createType}`,
        { fileName: `${fixture.extension}-import-${code}-target` },
    );
    expect((await importRequest(target.id, await fixture.build())).status).toBe(200);
    const before = await fixture.readState(target.id);
    fixture.expectSeeded(before);

    const runSpy = interceptRunOnce('import', async () => ({
        ok: false as const,
        error: { code, message: 'forced failure' },
    }));
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
        const res = await importRequest(target.id, await fixture.build());
        expect(res.status).toBe(status);
        expect(await res.text()).toBe(message);
        expect(await fixture.readState(target.id)).toEqual(before);
    } finally {
        errorSpy.mockRestore();
        runSpy.mockRestore();
    }
}

async function expectFailedConvertCreatesNoDestination(fixture: ImportFormatFixture): Promise<void> {
    const folder = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}`,
        { folderName: `${fixture.extension}-convert-crash` },
    );
    const sourceName = `crash.${fixture.extension}`;
    const uploaded = await driveUpload<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        folder.id,
        new File([await fixture.build()], sourceName, { type: fixture.mimeType }),
    );

    const runSpy = interceptRunOnce('import', async () => ({
        ok: false as const,
        error: { code: 'crashed' as const, message: 'forced failure' },
    }));
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/${fixture.targetType}`,
            { method: 'POST' },
        );
        expect(res.status).toBe(500);
        const contents = await driveGetList(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            'folder',
            folder.id,
        );
        expect(contents.map((entry) => entry.name)).toEqual([sourceName]);
    } finally {
        errorSpy.mockRestore();
        runSpy.mockRestore();
    }
}

const XLSX_JOB = { maxMediaBytes: 35 * 1024 * 1024 };

describe('document transform (xlsx import)', () => {
    test('Worker import equals the pre-move parse + recalc pipeline', async () => {
        const response = await documentTransformRunner.run(
            {
                kind: 'import',
                sourceFormat: 'xlsx',
                targetType: 'eigensheets',
                maxMediaBytes: XLSX_JOB.maxMediaBytes,
                data: await buildImportFixture(),
            },
            EXPORT_OPTIONS,
        );
        const snapshotJson = importSnapshot(response);
        expect(sha256(snapshotJson)).toBe(GOLDEN_IMPORT_SNAPSHOT_SHA256);
        expect(response.ok && response.warnings).toEqual([]);

        // The same pure pipeline the Worker dispatches to, run on this thread.
        const direct = importXlsxToSheetsSnapshot(await buildImportFixture(), XLSX_JOB);
        expect(snapshotJson).toBe(new TextDecoder().decode(direct.snapshotJson));
        // The cached SUM(B2:B3)=999 is Excel's, so the import keeps it.
        const sheets = decodeSheetsSnapshot(snapshotJson);
        expect(sheets[0].celldata?.find((cell) => cell.r === 3 && cell.c === 1)?.v?.v).toBe(999);
    }, 120_000);

    test('the committed snapshot is stored in the v2 wire format, flagged computed', async () => {
        const target = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/sheets`,
            { fileName: 'import-snapshot-v2' },
        );
        expect((await importRequest(target.id, await buildImportFixture())).status).toBe(200);

        const snapshot = (await XLSX_FIXTURE.readState(target.id)) as string;
        expect(snapshot.startsWith('{"f":"eigensheets/2"')).toBe(true);
        // The import recalc succeeded, so no reader recalculates it.
        expect(snapshot).toContain('"computed":true');
    }, 120_000);

    test('a recalc failure keeps the parsed values and returns a warning', async () => {
        const original = { ...engine };
        mock.module('@workspace/sheet/engine', () => ({
            ...original,
            recalcSheets: () => {
                throw new Error('forced recalc failure');
            },
        }));
        try {
            const { snapshotJson, warnings } = importXlsxToSheetsSnapshot(await buildImportFixture(), XLSX_JOB);
            expect(warnings).toContainEqual({ code: 'recalc-failed', message: 'forced recalc failure' });
            const sheets = decodeSheetsSnapshot(new TextDecoder().decode(snapshotJson));
            // Parsed values survive: the xlsx's own stale cached result, not a failure.
            expect(sheets[0].celldata?.find((cell) => cell.r === 3 && cell.c === 1)?.v?.v).toBe(999);
        } finally {
            mock.module('@workspace/sheet/engine', () => original);
        }
    }, 120_000);

    test('a recalc warning from the Worker is logged by the import orchestrator', async () => {
        const target = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/sheets`,
            { fileName: 'import-recalc-warning' },
        );
        const sheets: Sheet[] = [{ id: 'sheet-1', name: 'Warned', order: 0, celldata: [], config: {} }];
        const runSpy = interceptRunOnce('import', async () => ({
            ok: true as const,
            result: {
                snapshotJson: new TextEncoder().encode(JSON.stringify(sheets)).buffer as ArrayBuffer,
                weight: { cells: 0, text: 0 },
                images: [],
            },
            warnings: [{ code: 'recalc-failed' as const, message: 'forced' }],
        }));
        const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const res = await importRequest(target.id, await buildImportFixture());
            expect(res.status).toBe(200);
            expect(warnSpy).toHaveBeenCalledWith(
                '[import] server recalc of imported sheets failed, persisting parsed values:',
                'forced',
            );
        } finally {
            warnSpy.mockRestore();
            runSpy.mockRestore();
        }
    }, 120_000);

    test.each(FAILED_IMPORTS)(
        'an import whose child %s is a %d and leaves the target untouched',
        async (code, status, message) => {
            await expectFailedImportLeavesTargetUntouched(XLSX_FIXTURE, code, status, message(XLSX_FIXTURE));
        },
        120_000,
    );

    test('a failed convert creates no destination document', async () => {
        await expectFailedConvertCreatesNoDestination(XLSX_FIXTURE);
    }, 120_000);
});

// The golden fixtures' renders through the Worker, pinned byte for byte, so a hash moves only with an intentional
// renderer change, recorded again with it. Each embeds the golden image as its pipeline encodes it, so an encoder
// change moves it too.
// The doc's preview body: its first 20 blocks, the truncation marker, media as an embed URL, sanitized.
const GOLDEN_DOC_PREVIEW_SHA256 = 'c42f198a67ecebd6671edce35decb7edf51ec295a3efaa4bf7e60e908232122b';
// The doc's HTML download and the document fed to WeasyPrint. The golden doc holds nothing that prints otherwise on
// paper, no band, note, equation or small caps, so the two differ by the page-number counters every PDF's head holds,
// and by the image: the download embeds its WebP preview, the PDF a JPEG made from its source. Both embed the prose
// stylesheet, so an edit to it moves them.
const GOLDEN_DOC_EXPORT_HTML_SHA256 = '884153e15fae77ea241cbc342648aacff8c8d2b8305baf1187a184c6683b3a0b';
const GOLDEN_DOC_EXPORT_PDF_HTML_SHA256 = 'ffefc8a398fd91421d9ee3104cf627d2ff7034eace9d6f422591c9e47f041c0c';
// The doc's docx: the writer's parts and embedded fonts, deflated by libdeflate, and the thumbnail Worker's JPEG of the
// image.
const GOLDEN_DOC_EXPORT_DOCX_SHA256 = 'af721dd21f9bc9cc7d7d7c52b9e06aaffa20d3e556738896a321e048acec2207';
// The deck's preview body, its HTML download in the .page-fit wrapper, and its slides as WeasyPrint prints them.
// The HTML download embeds canvas-text.css whole, its comments too. The preview last moved when every font stack
// took the emoji and CJK faces, and the HTML download and the PDF's when they also embedded only the slices it touches.
const GOLDEN_DECK_PREVIEW_SHA256 = 'eaa231a9db70fc95ad6c50a9001c39efa94abd7a51cdfd5f6aebb6f5facd2399';
const GOLDEN_DECK_EXPORT_HTML_SHA256 = '93cf052f69b1fda0401ee48129977413cf67725706a53c216848d5b068d308c9';
const GOLDEN_DECK_EXPORT_PDF_HTML_SHA256 = 'fc686ad1fa96200c42651a7ab9d06c9cdcfa5c45b92297ea6827ebb0c0889955';

// Preview media is embedded as an absolute API URL carrying per-run owner/path ids —
// normalize them out so the golden pins the rendering, not the fixture's uuids.
function normalizeMediaUrls(body: string): string {
    return body.replace(/http:\/\/localhost\/drive\/[^"')\s]+\/preview/g, '{media}');
}

// `edit` runs as a follow-up transaction, so data.db carries more than one update row.
async function seedGoldenDocument(
    fileName: string,
    type: 'doc' | 'slides',
    edit?: (doc: Y.Doc) => void,
): Promise<{ mount: Mount; path: DrivePath }> {
    const created = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/${type}`,
        { fileName },
    );
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, created.id);
    if (type === 'doc') seedEigendoc(collab.doc, buildGoldenDocJson());
    else seedDeckDoc(collab.doc, buildGoldenDeckScene());
    edit?.(collab.doc);

    const resolved = await home.drive.resolveFile(mountId, created.id);
    await seedDocumentMedia(resolved.mount, resolved.path, GOLDEN_MEDIA_NAME, TEST_PNG_BYTES);
    return resolved;
}

describe('document transform (eigendoc)', () => {
    let golden: { mount: Mount; path: DrivePath };

    beforeAll(async () => {
        golden = await seedGoldenDocument('golden-doc', 'doc');
    });

    test('Worker preview equals the main thread and matches the pinned golden hash', async () => {
        const { mount, path } = golden;
        const mediaUrls = await buildPreviewUrlMap(mount, path);
        // Main-thread execution of the exact Worker pipeline (capture → materialize
        // → render/sanitize), against the Worker execution via the real runner.
        const persisted = await readPersistedDoc(mount, path);
        const direct = renderEigendocPreviewBody(persisted, mediaUrls);
        persisted.destroy();

        const response = await documentTransformRunner.run(
            { kind: 'preview', documentType: 'eigendoc', mediaUrls, source: await captureCollabSource(mount, path) },
            PREVIEW_OPTIONS,
        );
        const body = previewBody(response);
        expect(body).toBe(direct.body);
        expect(response.ok && response.warnings).toEqual(direct.warnings);

        // A glance, not the document: the first 20 blocks with the truncated marker,
        // media as an embed URL, hostile content defanged.
        expect(body).toContain('Quarterly Report');
        expect(body).not.toContain(GOLDEN_BEYOND_CAP);
        expect(body).toContain('Preview truncated');
        expect(body).toMatch(/<img src="http:\/\/localhost\/drive\/[^"]+\/preview"/);
        expect(body).not.toMatch(/<script/i);
        expect(body).not.toContain('javascript:alert');
        expect(sha256(normalizeMediaUrls(body))).toBe(GOLDEN_DOC_PREVIEW_SHA256);

        // The route serves exactly that body in the { body, mode } envelope.
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${golden.path.id}/text-preview`,
        );
        expect(res.status).toBe(200);
        const preview = await res.json();
        expect(preview.mode).toBe('eigendoc');
        expect(preview.body).toBe(body);
    }, 120_000);

    test('the preview carries the page the doc stores, never from a body cached before it had one', async () => {
        const letter = {
            width: 279.4,
            height: 215.9,
            margin: { top: 10, right: 10, bottom: 10, left: 10 },
            headerDistance: 8,
            footerDistance: 10,
            differentFirstPage: false,
            pageless: false,
        };
        const { mount, path: seeded } = await seedGoldenDocument('letter-doc', 'doc', (doc) => {
            const map = doc.getMap(PAGE_ROOT);
            for (const [key, value] of Object.entries(pageRecord(letter))) map.set(key, value);
        });
        const home = await getHome(ctx.alice.user.id);
        const { path: current } = await home.drive.resolveFile(mountId, seeded.id);
        fs.mkdirSync(mount.previewsDir, { recursive: true });
        fs.writeFileSync(
            path.join(mount.previewsDir, `${current.id}-${current.updatedAt.getTime()}.f6.json`),
            JSON.stringify({ body: '<p>cached before the page</p>' }),
        );

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${current.id}/text-preview`,
        );
        const preview = await res.json();
        expect(preview.body).toContain('Quarterly Report');
        expect(preview.page).toEqual(letter);
    }, 120_000);

    test('html export is byte-identical to the pre-move pipeline', async () => {
        const result = await exportDocument(golden.mount, golden.path, 'html', 'foreground');
        expect(sha256(result.data)).toBe(GOLDEN_DOC_EXPORT_HTML_SHA256);
    }, 120_000);

    test('pdf-html export is byte-identical to the pre-move pipeline', async () => {
        // The stage before htmlToPdf: the wrapped document WeasyPrint renders.
        const { data: html } = await runDocumentExport(
            { documentType: 'eigendoc', format: 'pdf-html' },
            golden.mount,
            golden.path,
            'foreground',
        );
        expect(sha256(html)).toBe(GOLDEN_DOC_EXPORT_PDF_HTML_SHA256);
    }, 120_000);

    test('a figure naming a prototype key renders without an image, not a crash', () => {
        // mediaName is document data — an unknown name must resolve to null, never to
        // something off Object.prototype.
        const doc = new Y.Doc();
        seedEigendoc(doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'figure', attrs: { mediaName: 'constructor' } }] }],
        });
        expect(renderEigendocPreviewBody(doc, new Map()).body).not.toContain('<img');
    });

    test('byte guard replaces an oversized body with the truncated notice, never a sliced string', () => {
        // The cap counts top-level blocks, not bytes — one enormous paragraph sails
        // through the 20-block limit and only the byte guard stands between it and
        // the cache.
        const doc = new Y.Doc();
        seedEigendoc(doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(9_000_000) }] }],
        });

        const { body, warnings } = renderEigendocPreviewBody(doc, new Map());
        expect(warnings.some((warning) => warning.code === 'byte-guard-truncated')).toBe(true);
        expect(body).toContain('Preview truncated');
        expect(body.length).toBeLessThan(1000);
    }, 60_000);

    test('export media crosses the boundary as copies the caller keeps', async () => {
        const { mount, path } = golden;
        const media = await collectExportMedia(mount, path, 'html', [GOLDEN_MEDIA_NAME], new AbortController().signal);
        expect(media).toHaveLength(1);
        expect(media[0].name).toBe(GOLDEN_MEDIA_NAME);

        const asked: string[][] = [];
        const response = await documentTransformRunner.run(
            {
                kind: 'export',
                documentType: 'eigendoc',
                format: 'html',
                title: path.name,
                publicOrigin: undefined,
                source: await captureCollabSource(mount, path),
            },
            {
                ...EXPORT_OPTIONS,
                prepareMedia: async (names) => {
                    asked.push(names);
                    return media;
                },
            },
        );
        // The child named the figure's media, got a copy, and the bytes came back as a data URI.
        expect(asked).toEqual([[GOLDEN_MEDIA_NAME]]);
        expect(media[0].data.byteLength).toBeGreaterThan(0);
        expect(Buffer.from(exportBytes(response)).toString('utf-8')).toContain('src="data:image/webp;base64,');
    }, 120_000);

    test("an SVG figure's own bytes are sanitized as XML inside the Worker", async () => {
        const { mount, path } = golden;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><text>a&nbsp;b</text><image href="https://example.com/beacon.png"/></svg>`;
        const response = await documentTransformRunner.run(
            {
                kind: 'export',
                documentType: 'eigendoc',
                format: 'html',
                title: path.name,
                publicOrigin: undefined,
                source: await captureCollabSource(mount, path),
            },
            {
                ...EXPORT_OPTIONS,
                prepareMedia: async () => [
                    { name: GOLDEN_MEDIA_NAME, contentType: 'image/svg+xml', data: toTransferableText(svg) },
                ],
            },
        );
        const html = Buffer.from(exportBytes(response)).toString('utf-8');
        const base64 = html.match(/src="data:image\/svg\+xml;base64,([^"]+)"/)?.[1] ?? '';
        const media = Buffer.from(base64, 'base64').toString('utf8');
        expect(parseXml(media)?.local).toBe('svg');
        expect(media).toContain('a\u00a0b');
        expect(media).not.toContain('beacon');
    }, 120_000);

    // HTML's &nbsp; in an SVG file: librsvg rejects the raw bytes, and the Worker's pass writes them as XML.
    test("a docx draws an SVG's PNG from the XML its svgBlip carries, so the docx shows what the PDF shows", async () => {
        const { mount, path } = golden;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#2563eb"/><text y="15">a&nbsp;b</text></svg>`;
        const response = await documentTransformRunner.run(
            {
                kind: 'export',
                documentType: 'eigendoc',
                format: 'docx',
                title: path.name,
                publicOrigin: undefined,
                source: await captureCollabSource(mount, path),
            },
            {
                ...EXPORT_OPTIONS,
                prepareMedia: async () => [
                    { name: GOLDEN_MEDIA_NAME, contentType: 'image/svg+xml', data: toTransferableText(svg) },
                ],
            },
        );
        const zip = openZip(new Uint8Array(exportBytes(response)));
        const part = (pattern: RegExp) =>
            Buffer.from(zip.read(zip.names().find((name) => pattern.test(name)) ?? '') ?? []);
        const xml = part(/^word\/media\/.*\.svg$/);
        const png = part(/^word\/media\/.*\.png$/);
        expect(xml.toString('utf8')).toContain('a b');
        const raw = (bytes: Buffer) => sharp(bytes).ensureAlpha().raw().toBuffer();
        expect((await raw(png)).equals(await raw(xml))).toBe(true);
    }, 120_000);

    test('a docx export whose client is gone re-encodes none of its media', async () => {
        const controller = new AbortController();
        controller.abort();
        const spy = spyOn(thumbnails, 'generateImagePreview');
        let calls = -1;
        try {
            await runDocumentExport(
                { documentType: 'eigendoc', format: 'docx' },
                golden.mount,
                golden.path,
                'foreground',
                controller.signal,
            ).catch(() => {});
            calls = spy.mock.calls.length;
        } finally {
            spy.mockRestore();
        }
        expect(calls).toBe(0);
    }, 120_000);

    // A doc whose body holds one figure per name, beside its media folder.
    async function seedFigureDoc(fileName: string, names: string[]): Promise<{ mount: Mount; path: DrivePath }> {
        const created = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/doc`,
            { fileName },
        );
        const home = await getHome(ctx.alice.user.id);
        seedEigendoc((await home.drive.getCollabDocument(mountId, created.id)).doc, {
            type: 'doc',
            content: names.map((mediaName) => ({
                type: 'paragraph',
                content: [{ type: 'figure', attrs: { mediaName } }],
            })),
        });
        return home.drive.resolveFile(mountId, created.id);
    }

    // A deleted or replaced image stays in media/, and an import that failed leaves its pictures there.
    test('an export reads only the media its document names', async () => {
        const doc = await seedFigureDoc('named-media', ['shown.png']);
        await seedDocumentMedia(doc.mount, doc.path, 'shown.png', TEST_PNG_BYTES);
        const unused = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(1024 * 1024)}</svg>`);
        for (let i = 0; i < 8; i++) {
            await seedDocumentMedia(doc.mount, doc.path, `unused-${i}.svg`, unused, 'image/svg+xml');
        }
        const read = spyOn(previewCache, 'getScreenPreview');
        let names: string[] = [];
        try {
            const { data: html } = await runDocumentExport(
                { documentType: 'eigendoc', format: 'html' },
                doc.mount,
                doc.path,
                'foreground',
            );
            names = read.mock.calls.map(([, file]) => file.name);
            expect(html.toString('utf-8')).toContain('src="data:image/webp;base64,');
        } finally {
            read.mockRestore();
        }
        expect(names).toEqual(['shown.png']);
    }, 120_000);

    // Declared sizes, the bytes stored are a small PNG or SVG: what a row says is all the cap reads before a file. The
    // doc is deleted after, since its declared sizes count against the user's quota.
    async function withDeclaredMedia(
        fileName: string,
        files: [name: string, mime: string, size: number][],
        run: (doc: { mount: Mount; path: DrivePath }) => Promise<void>,
    ): Promise<void> {
        const doc = await seedFigureDoc(
            fileName,
            files.map(([name]) => name),
        );
        try {
            const mediaFolder = await doc.mount.getChildByName(doc.path.id, 'media');
            if (!mediaFolder) throw new Error('no media folder');
            const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
            for (const [name, mime, size] of files) {
                const bytes = mime === 'image/svg+xml' ? svg : TEST_PNG_BYTES;
                await seedFile(doc.mount, mediaFolder.id, name, mime, size, bytes);
            }
            await run(doc);
        } finally {
            await doc.mount.deletePath(doc.path.id);
        }
    }

    // HTML and PDF send each raster's screen preview, at most 2560 px of WebP, whatever the photo weighs.
    test('photos past MAX_DECOMPRESSED_BYTES in all export as their previews', async () => {
        const half = MAX_DECOMPRESSED_BYTES / 2 + 1;
        const photos: [string, string, number][] = [
            ['a.png', 'image/png', half],
            ['b.png', 'image/png', half],
        ];
        await withDeclaredMedia('heavy-photos', photos, async (doc) => {
            const { data: html } = await runDocumentExport(
                { documentType: 'eigendoc', format: 'html' },
                doc.mount,
                doc.path,
                'foreground',
            );
            expect(html.toString('utf-8').match(/src="data:image\/webp;base64,/g)).toHaveLength(2);
        });
    }, 120_000);

    // An SVG travels as its own bytes, so its row's size is what the export would hold.
    test('SVGs past MAX_DECOMPRESSED_BYTES in all are a 413 before any read', async () => {
        const half = MAX_DECOMPRESSED_BYTES / 2 + 1;
        const svgs: [string, string, number][] = [
            ['a.svg', 'image/svg+xml', half],
            ['b.svg', 'image/svg+xml', half],
        ];
        await withDeclaredMedia('heavy-svgs', svgs, async (doc) => {
            const read = spyOn(previewCache, 'getScreenPreview');
            try {
                const failure = await exportDocument(doc.mount, doc.path, 'pdf', 'foreground').catch(
                    (err: unknown) => err,
                );
                expect(read).not.toHaveBeenCalled();
                expect(failure).toMatchObject({ status: 413 });
            } finally {
                read.mockRestore();
            }
        });
    }, 120_000);

    // A docx or a PDF re-encodes each image from its source, read whole: one source past the cap is left out unread, as
    // an unreadable one is, and the export goes on with the rest.
    test('a docx leaves out a source past MAX_DECOMPRESSED_BYTES unread and counts it as dropped', async () => {
        const photos: [string, string, number][] = [
            ['heavy.png', 'image/png', MAX_DECOMPRESSED_BYTES + 1],
            ['light.png', 'image/png', TEST_PNG_BYTES.length],
        ];
        await withDeclaredMedia('heavy-source', photos, async (doc) => {
            const encode = spyOn(thumbnails, 'generateImagePreview');
            try {
                const { warnings } = await runDocumentExport(
                    { documentType: 'eigendoc', format: 'docx' },
                    doc.mount,
                    doc.path,
                    'foreground',
                );
                expect(encode.mock.calls.map(([, , fileName]) => fileName)).toEqual(['light.png']);
                expect(warnings).toContainEqual({ code: 'images-dropped', count: 1 });
            } finally {
                encode.mockRestore();
            }
        });
    }, 120_000);

    test.each(['html', 'docx'] as const)(
        'a %s export canceled during its media prep reads no more',
        async (format) => {
            const doc = await seedFigureDoc(`canceled-prep-${format}`, ['a.png', 'b.png', 'c.png']);
            for (const name of ['a.png', 'b.png', 'c.png'])
                await seedDocumentMedia(doc.mount, doc.path, name, TEST_PNG_BYTES);
            const controller = new AbortController();
            const encode = spyOn(thumbnails, 'generateImagePreview').mockImplementation(async () => {
                controller.abort();
                return null;
            });
            let calls = -1;
            try {
                await runDocumentExport(
                    { documentType: 'eigendoc', format },
                    doc.mount,
                    doc.path,
                    'foreground',
                    controller.signal,
                ).catch(() => {});
                calls = encode.mock.calls.length;
            } finally {
                encode.mockRestore();
            }
            expect(calls).toBe(1);
        },
        120_000,
    );

    // The prep runs inside the job, under its deadline, dialed down here so no test waits out 120 s. The first encode is
    // held until the job has timed out, so a loaded machine that is slow to start the child cannot reorder the two.
    test("a docx's media prep spends from the export's deadline, and once it is spent queues no more media and times out", async () => {
        const doc = await seedFigureDoc('deadline-doc', ['a.png', 'b.png']);
        for (const name of ['a.png', 'b.png']) await seedDocumentMedia(doc.mount, doc.path, name, TEST_PNG_BYTES);
        const limits = TRANSFORM_LIMITS.export;
        const { deadlineMs } = limits;
        limits.deadlineMs = 15_000;
        const timedOut = Promise.withResolvers<void>();
        const encode = spyOn(thumbnails, 'generateImagePreview').mockImplementation(async () => {
            await timedOut.promise;
            return null;
        });
        let failure: unknown;
        let calls = -1;
        try {
            failure = await runDocumentExport(
                { documentType: 'eigendoc', format: 'docx' },
                doc.mount,
                doc.path,
                'foreground',
            ).catch((err: unknown) => err);
            timedOut.resolve();
            await Bun.sleep(600);
            calls = encode.mock.calls.length;
        } finally {
            limits.deadlineMs = deadlineMs;
            encode.mockRestore();
        }
        expect(calls).toBe(1);
        expect(failure).toMatchObject({
            status: 413,
            message: 'Export failed: the document is too big, or it used too much memory',
        });
    }, 120_000);

    test('docx export through the Worker equals the writer on the main thread and matches the pinned golden hash', async () => {
        const { mount, path } = golden;
        const response = await documentTransformRunner.run(
            {
                kind: 'export',
                documentType: 'eigendoc',
                format: 'docx',
                title: path.name,
                publicOrigin: undefined,
                source: await captureCollabSource(mount, path),
            },
            {
                ...EXPORT_OPTIONS,
                prepareMedia: (names, signal) => collectExportMedia(mount, path, 'docx', names, signal),
            },
        );
        const docx = Buffer.from(exportBytes(response));
        const persisted = await readPersistedDoc(mount, path);
        const media = await collectExportMedia(mount, path, 'docx', [GOLDEN_MEDIA_NAME], new AbortController().signal);
        const direct = writeDocx(
            {
                json: readEigendocFromDoc(persisted),
                bands: readEigendocBands(persisted),
                page: readEigendocPage(persisted),
                style: readEigendocStyle(persisted),
            },
            { title: path.name, media, lost: () => {} },
        );
        persisted.destroy();
        expect(docx.equals(Buffer.from(direct))).toBe(true);
        expect(sha256(docx)).toBe(GOLDEN_DOC_EXPORT_DOCX_SHA256);
    }, 120_000);
});

describe('document transform (docx round trip)', () => {
    // The docx export as the Download menu runs it (the media prep, the Worker), read back as an import reads it.
    async function roundTrip(
        fileName: string,
        json: JSONContent,
    ): Promise<{ json: JSONContent; media: ImportedMedia[] }> {
        const created = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/doc`,
            { fileName },
        );
        const home = await getHome(ctx.alice.user.id);
        seedEigendoc((await home.drive.getCollabDocument(mountId, created.id)).doc, json);
        const { mount, path } = await home.drive.resolveFile(mountId, created.id);
        const solid = (width: number, height: number) =>
            sharp({ create: { width, height, channels: 3, background: '#2563eb' } });
        await seedDocumentMedia(mount, path, 'chart.png', await solid(800, 500).png().toBuffer());
        await seedDocumentMedia(mount, path, 'photo.jpeg', await solid(400, 300).jpeg().toBuffer(), 'image/jpeg');
        const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><circle cx="75" cy="75" r="70"/></svg>';
        await seedDocumentMedia(mount, path, 'diagram.svg', Buffer.from(svg), 'image/svg+xml');
        const { data: docx } = await runDocumentExport(
            { documentType: 'eigendoc', format: 'docx' },
            mount,
            path,
            'foreground',
        );
        return docxToPmJson(docx, { publicOrigin: getPublicOrigin() });
    }

    // The importer names media image-N.ext beside an empty src, the doc its own, so both are numbered as they appear.
    function numberMedia(json: JSONContent): JSONContent {
        let index = 0;
        const walk = (node: JSONContent): JSONContent => ({
            ...node,
            ...(node.type === 'figure' && { attrs: { ...node.attrs, mediaName: `media-${index++}`, src: null } }),
            ...(node.content && { content: node.content.map(walk) }),
        });
        return walk(json);
    }

    // Each attr's values across the doc's nodes and marks.
    function attrValues(json: JSONContent, name: string, values = new Set<unknown>()): unknown[] {
        for (const { attrs } of [json, ...(json.marks ?? [])]) if (attrs && name in attrs) values.add(attrs[name]);
        for (const node of json.content ?? []) attrValues(node, name, values);
        return [...values];
    }

    // The words of every text block and caption, in no order: a floating figure's caption moves before its paragraph.
    // A break or an equation ends a word; a page number is its field's cached 1, which the reader keeps as text.
    function words(json: JSONContent): string[] {
        const chunks: string[] = [];
        const walk = (node: JSONContent) => {
            const caption = node.attrs?.['caption'];
            if (node.type === 'figure' && typeof caption === 'string') chunks.push(caption);
            const inline =
                node.content?.filter((child) =>
                    ['text', 'hardBreak', 'equation', 'pageNumber'].includes(child.type ?? ''),
                ) ?? [];
            const textOf = (child: JSONContent) => (child.type === 'pageNumber' ? '1' : (child.text ?? ' '));
            if (inline.length > 0) chunks.push(inline.map(textOf).join(''));
            for (const child of node.content ?? []) walk(child);
        };
        walk(json);
        return chunks.join(' ').split(/\s+/).filter(Boolean).sort();
    }

    test('what the importer keeps comes back as it was', async () => {
        const text = (value: string, ...marks: string[]) => ({
            type: 'text',
            text: value,
            ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
        });
        const p = (...content: JSONContent[]) => ({ type: 'paragraph', content });
        const half = { colwidth: [321] };
        const item = (...content: JSONContent[]) => ({ type: 'listItem', content });
        // The writer gives every column and image its width, and an image the height its ratio draws, which the import
        // keeps, so the source names the sizes it would fill in.
        const cell = (type: string, attrs: Record<string, unknown>, value: string) => ({
            type,
            attrs,
            content: [p(text(value))],
        });
        const json = docSchema()
            .nodeFromJSON({
                type: 'doc',
                content: [
                    { type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
                    { type: 'heading', attrs: { level: 4 }, content: [text('Section')] },
                    p(
                        text('bold', 'bold'),
                        text(' italic', 'italic'),
                        text(' strike', 'strike'),
                        text(' H'),
                        text('2', 'subscript'),
                        text('O, mc'),
                        text('2', 'superscript'),
                        text(' and '),
                        {
                            type: 'text',
                            text: 'a link',
                            marks: [{ type: 'link', attrs: { href: 'https://example.com/report?q=1#top' } }],
                        },
                    ),
                    {
                        type: 'bulletList',
                        content: [
                            item(p(text('One')), {
                                type: 'orderedList',
                                content: [item(p(text('One a'))), item(p(text('One b')))],
                            }),
                            item(p(text('Two'))),
                        ],
                    },
                    {
                        type: 'table',
                        content: [
                            {
                                type: 'tableRow',
                                content: [cell('tableHeader', half, 'Region'), cell('tableHeader', half, 'Q1')],
                            },
                            {
                                type: 'tableRow',
                                content: [cell('tableCell', { colspan: 2, colwidth: [321, 321] }, 'Both columns')],
                            },
                            {
                                type: 'tableRow',
                                content: [
                                    cell('tableCell', { ...half, rowspan: 2 }, 'Two rows'),
                                    cell('tableCell', half, 'x'),
                                ],
                            },
                            { type: 'tableRow', content: [cell('tableCell', half, 'y')] },
                        ],
                    },
                    p({ type: 'figure', attrs: { mediaName: 'chart.png', width: 642, height: 401 } }),
                    { type: 'pageBreak' },
                    p(text('After the break.')),
                ],
            })
            .toJSON();
        const imported = await roundTrip('kept', json);
        expect(numberMedia(imported.json)).toEqual(numberMedia(json));
        // An opaque PNG goes into the docx as a JPEG.
        expect(imported.media.map((image) => image.contentType)).toEqual(['image/jpeg']);
    }, 120_000);

    // test/import/doc/round-trip.test.ts pins every node; this is the Download path, its media prep and Worker.
    test('the all-features doc comes back with all its text, its links into Eigen root-relative', async () => {
        const original = buildAllFeaturesDocJson();
        const { json, media } = await roundTrip('all-features', original);
        expect(words(json)).toEqual(words(original));
        expect(attrValues(json, 'href')).toEqual(['https://example.com/a%20b', '/contacts/team/x?contactId=a%40b']);
        // One media file per image part, an opaque PNG as the JPEG the docx holds, and an SVG as itself rather than its
        // PNG fallback. The chart is a Word chart, so it brings no media file.
        expect(media.map((image) => image.contentType)).toEqual(['image/jpeg', 'image/jpeg', 'image/svg+xml']);
    }, 120_000);
});

describe('document transform (eigenslides)', () => {
    let golden: { mount: Mount; path: DrivePath };

    beforeAll(async () => {
        golden = await seedGoldenDocument('golden-deck', 'slides');
    });

    test('Worker preview equals the main thread and matches the pinned golden hash', async () => {
        const { mount, path } = golden;
        const mediaUrls = await buildPreviewUrlMap(mount, path);
        const persisted = await readPersistedDoc(mount, path);
        const direct = renderEigenslidesPreviewBody(persisted, mediaUrls);
        persisted.destroy();

        const response = await documentTransformRunner.run(
            { kind: 'preview', documentType: 'eigenslides', mediaUrls, source: await captureCollabSource(mount, path) },
            PREVIEW_OPTIONS,
        );
        const body = previewBody(response);
        expect(body).toBe(direct.body);
        expect(response.ok && response.warnings).toEqual(direct.warnings);

        // First 8 slides as compositor pages, with the truncated marker and media as an embed URL.
        expect(body.match(/class="canvas-page"/g)).toHaveLength(8);
        expect(body).toContain('Deck <strong>title</strong>');
        expect(body).not.toContain(GOLDEN_BEYOND_CAP);
        expect(body).toContain('Preview truncated');
        expect(body).toMatch(/href="http:\/\/localhost\/drive\/[^"]+\/preview"/);
        expect(body).not.toMatch(/<script/i);
        expect(body).not.toMatch(/"\s*onload/i);
        expect(sha256(normalizeMediaUrls(body))).toBe(GOLDEN_DECK_PREVIEW_SHA256);

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${golden.path.id}/text-preview`,
        );
        expect(res.status).toBe(200);
        const preview = await res.json();
        expect(preview.mode).toBe('eigenslides');
        expect(preview.body).toBe(body);
    }, 120_000);

    test('html export matches the pinned golden bytes', async () => {
        const result = await exportDocument(golden.mount, golden.path, 'html', 'foreground');
        expect(sha256(result.data)).toBe(GOLDEN_DECK_EXPORT_HTML_SHA256);
    }, 120_000);

    test('pdf-html export matches the pinned golden bytes', async () => {
        // The PDF arm lays each page out at 1:1 on its own sheet; only the screen arm wraps a page
        // in the container-query fit box.
        const { data: html } = await runDocumentExport(
            { documentType: 'eigenslides', format: 'pdf-html' },
            golden.mount,
            golden.path,
            'foreground',
        );
        expect(sha256(html)).toBe(GOLDEN_DECK_EXPORT_PDF_HTML_SHA256);
    }, 120_000);

    test('a corrupt update blob surfaces as a warning, never a failed export', async () => {
        // The export side of the shared worker.ts blob-skip path (preview side: the
        // eigensheets preview test).
        const { mount, path } = await seedGoldenDocument('worker-deck-corrupt', 'slides', (doc) =>
            editGoldenDeckTitle(doc, 'a later edit'),
        );
        const repair = await corruptNewestUpdate(mount, path);

        const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
        try {
            const response = await documentTransformRunner.run(
                {
                    kind: 'export',
                    documentType: 'eigenslides',
                    format: 'html',
                    title: stripEigenExtension(path.name),
                    source: await captureCollabSource(mount, path),
                },
                {
                    ...EXPORT_OPTIONS,
                    prepareMedia: (names, signal) => collectExportMedia(mount, path, 'html', names, signal),
                },
            );
            expect(response.ok && response.warnings).toContainEqual({ code: 'corrupt-blobs-skipped', count: 1 });
            // The skipped edit is gone, the base write still renders.
            const html = Buffer.from(exportBytes(response)).toString('utf-8');
            expect(html).toContain('Deck <strong>title</strong>');
            expect(html).not.toContain('a later edit');
        } finally {
            errorSpy.mockRestore();
            await repair();
        }
    }, 120_000);
});

// Vector's preview body is one compositor page of HTML, the same markup the PDF export prints,
// so this suite proves the page round-trip (Worker == main thread) and the /preview media URL the
// main thread resolved.
async function seedGoldenVector(fileName: string): Promise<{ mount: Mount; path: DrivePath }> {
    const created = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${rootId}/create/vector`,
        { fileName },
    );
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, created.id);
    seedVectorDoc(collab.doc, buildGoldenVectorScene());

    const resolved = await home.drive.resolveFile(mountId, created.id);
    await seedDocumentMedia(resolved.mount, resolved.path, GOLDEN_MEDIA_NAME, TEST_PNG_BYTES);
    return resolved;
}

describe('document transform (eigenvector)', () => {
    let golden: { mount: Mount; path: DrivePath };

    beforeAll(async () => {
        golden = await seedGoldenVector('golden-vector');
    });

    test('Worker preview equals the main thread', async () => {
        const { mount, path } = golden;
        const mediaUrls = await buildPreviewUrlMap(mount, path);
        // Main-thread execution of the exact Worker pipeline against the Worker run.
        const persisted = await readPersistedDoc(mount, path);
        const direct = renderEigenvectorPreviewBody(persisted, mediaUrls);
        persisted.destroy();

        const response = await documentTransformRunner.run(
            { kind: 'preview', documentType: 'eigenvector', mediaUrls, source: await captureCollabSource(mount, path) },
            PREVIEW_OPTIONS,
        );
        const body = previewBody(response);
        expect(body).toBe(direct.body);
        expect(response.ok && response.warnings).toEqual(direct.warnings);

        // The body is a compositor page — the same HTML the PDF export prints, not an SVG
        // document. Its image rides the /preview URL the main thread prepared, and hostile text
        // stays escaped through DOMPurify and the serializer.
        expect(body.startsWith('<div class="page-fit"')).toBe(true);
        expect(body).toContain('Vector &lt;sketch&gt;');
        expect(body).not.toContain('<sketch>');
        expect(body).toMatch(/<image[^>]+href="https?:\/\/[^"]+\/file\/[^"]+\/preview"/);
        expect(body).not.toContain('eigen-media:');
    }, 120_000);
});

describe('document transform (export failure)', () => {
    test.each([
        ['doc', ['docx', 'pdf', 'html']],
        ['sheets', ['xlsx', 'pdf', 'html']],
        ['slides', ['pptx', 'pdf', 'html']],
        ['vector', ['pdf']],
    ] as const)(
        'a %s export that times out or runs out of memory is a 413 that says so plainly',
        async (type, formats) => {
            const created = await drivePost<DrivePath>(
                ctx.alice.user.sessionToken,
                ctx.alice.user.id,
                mountId,
                `folder/${rootId}/create/${type}`,
                { fileName: `${type}-export-failure` },
            );
            for (const format of formats) {
                for (const code of ['timeout', 'out-of-memory'] as const) {
                    const runSpy = interceptRunOnce('export', async () => ({
                        ok: false as const,
                        error: { code, message: 'forced failure' },
                    }));
                    try {
                        const res = await authedRequest(
                            ctx.alice.user.sessionToken,
                            `/drive/${ctx.alice.user.id}/${mountId}/file/${created.id}/export/${format}`,
                        );
                        expect([format, code, res.status, await res.text()]).toEqual([
                            format,
                            code,
                            413,
                            'Export failed: the document is too big, or it used too much memory',
                        ]);
                    } finally {
                        runSpy.mockRestore();
                    }
                }
            }
        },
        120_000,
    );
});

// Recorded from the pre-Worker docx import pipeline (docxToPmJson, then
// a Yjs commit into a fresh document) over buildGoldenDocx(), so the move
// off-thread is proven equivalent: the Worker must hand back a Yjs update whose
// applied document reads back identically, and the extracted image bytes must
// survive the boundary untouched. Regenerate only for an intentional converter change. Hashed with the media prefix
// dropped, as each import draws its own.
// The JSON hash moved when prose textblocks gained the six paragraph format attributes: each null on every paragraph,
// heading, title and subtitle, as the golden docx sets no spacing or indent apart from its Normal, and nothing else (the
// old hash comes back with them stripped). It moved again when the figure gained its offsets for in front of and behind
// the text: both null on the golden image, which the Yjs commit drops, so the document's hash stayed. Both moved when the
// import kept a picture's height off its extent: the golden image's 40, and nothing else (the old hashes come back with
// it stripped).
const GOLDEN_DOCX_PM_JSON_SHA256 = '70c996d006143417f21995ff709e88f2caad8a8c4fac5e29b482ceacab130d02';
const GOLDEN_DOCX_DOCUMENT_SHA256 = 'eaba760e3a619afb9a1bbe4b63dbe1d91f5d26d44a778be108b7a9de5630841b';

describe('document transform (docx import)', () => {
    async function runDocxImport(data: ArrayBuffer): Promise<DocumentTransformResponse> {
        return documentTransformRunner.run(
            {
                kind: 'import',
                sourceFormat: 'docx',
                targetType: 'eigendoc',
                publicOrigin: undefined,
                maxMediaBytes: MAX_DECOMPRESSED_BYTES,
                data,
            },
            EXPORT_OPTIONS,
        );
    }

    // The document the pre-move pipeline produced: parse on this thread, commit into
    // a fresh Y.Doc, read back. The Worker must reproduce it exactly.
    async function referenceDocument(): Promise<JSONContent> {
        const { json } = docxToPmJson(Buffer.from(await buildGoldenDocx(TEST_PNG_BYTES)));
        const doc = new Y.Doc();
        seedEigendoc(doc, json);
        const read = readEigendocFromDoc(doc);
        doc.destroy();
        return read;
    }

    test('the reference parse + Yjs commit pipeline matches the pinned goldens', async () => {
        const { json, media } = docxToPmJson(Buffer.from(await buildGoldenDocx(TEST_PNG_BYTES)));
        expect(sha256(unprefixed(JSON.stringify(json)))).toBe(GOLDEN_DOCX_PM_JSON_SHA256);
        expect(media.map(({ name, contentType }) => ({ name, contentType }))).toEqual([
            { name: expect.stringMatching(GOLDEN_DOCX_IMAGE_NAME), contentType: 'image/png' },
        ]);
        expect(media[0].data).toEqual(Buffer.from(TEST_PNG_BYTES));

        const doc = new Y.Doc();
        seedEigendoc(doc, json);
        expect(sha256(unprefixed(JSON.stringify(readEigendocFromDoc(doc))))).toBe(GOLDEN_DOCX_DOCUMENT_SHA256);
        doc.destroy();
    }, 120_000);

    test('Worker import returns a Yjs update that commits to the golden document', async () => {
        const response = await runDocxImport(await buildGoldenDocx(TEST_PNG_BYTES));
        const { update, page, style, images } = importDocUpdate(response);
        expect(response.ok && response.warnings).toEqual([]);
        // The golden docx sets no docDefaults: Word's 10 pt, single, nothing after.
        expect(style).toEqual({ ...DEFAULT_NORMAL_STYLE, size: 10, lineSpacing: 1, spaceAfter: 0 });

        // The page and the Normal travel beside the update, never in it: commitEigendocImport sets their keys on the
        // live doc.
        const updateOnly = new Y.Doc();
        Y.applyUpdate(updateOnly, new Uint8Array(update));
        expect(updateOnly.share.has(PAGE_ROOT)).toBe(false);
        expect(updateOnly.share.has(STYLE_ROOT)).toBe(false);
        updateOnly.destroy();

        const doc = new Y.Doc();
        commitEigendocImport(doc, { update: new Uint8Array(update), page, style });
        const committed = readEigendocFromDoc(doc);
        doc.destroy();
        expect(unprefixed(JSON.stringify(committed))).toBe(unprefixed(JSON.stringify(await referenceDocument())));
        expect(sha256(unprefixed(JSON.stringify(committed)))).toBe(GOLDEN_DOCX_DOCUMENT_SHA256);

        // The extracted image crossed the boundary byte-intact.
        expect(images.map(({ name, contentType }) => ({ name, contentType }))).toEqual([
            { name: expect.stringMatching(GOLDEN_DOCX_IMAGE_NAME), contentType: 'image/png' },
        ]);
        expect(Buffer.from(images[0].data)).toEqual(Buffer.from(TEST_PNG_BYTES));
    }, 120_000);

    test('garbage bytes keep their 400 across the Worker boundary', async () => {
        const response = await runDocxImport(toTransferableBuffer(GARBAGE));
        expect(response.ok).toBe(false);
        expect(!response.ok && response.error).toMatchObject({ status: 400, message: 'Not a valid docx file' });
    }, 120_000);

    test.each(FAILED_IMPORTS)(
        'an import whose child %s is a %d and leaves the target untouched',
        async (code, status, message) => {
            await expectFailedImportLeavesTargetUntouched(DOCX_FIXTURE, code, status, message(DOCX_FIXTURE));
        },
        120_000,
    );

    test('a failed convert creates no destination document', async () => {
        await expectFailedConvertCreatesNoDestination(DOCX_FIXTURE);
    }, 120_000);
});

// openZip refuses an archive past the byte cap anyway, so a file that large is refused before it is read or copied
// to the transform process, in its format's words.
// A convert checks write on the destination folder before anything else it pays for.
const WRITABLE_DRIVE = {
    canWrite: async () => true,
    readerAccess: async () => ({ canRead: true, canWrite: true, live: true, priority: 'foreground' }),
} as unknown as Drive;
// An insert into a deck opens it for its frame, which a refused import must not pay for either.
const UNOPENED_DRIVE = {
    getCollabDocument: () => {
        throw new Error('a refused import opened the document');
    },
} as unknown as Drive;

describe('document transform (input bound)', () => {
    test.each([
        [DRIVE_TYPE_SHEETS, DRIVE_MIME_SHEETS, IMPORT_MESSAGES.xlsx.tooLarge],
        [DRIVE_TYPE_DOC, DRIVE_MIME_DOC, IMPORT_MESSAGES.docx.tooLarge],
        [DRIVE_TYPE_SLIDES, DRIVE_MIME_SLIDES, IMPORT_MESSAGES.pptx.tooLarge],
    ])('an import past the byte cap into a %s is 413 and never runs', async (type, mimeType, message) => {
        const runSpy = spyOn(documentTransformRunner, 'run');
        try {
            const upload = Buffer.allocUnsafe(MAX_DECOMPRESSED_BYTES + 1);
            const path = { id: 'too-large', type, mimeType } as DrivePath;
            const error = await importIntoDocument(
                UNOPENED_DRIVE,
                path,
                upload,
                { mode: 'replace' },
                {} as unknown as User,
                'foreground',
            ).catch((reason: unknown) => reason);
            expect(error).toMatchObject({ status: 413, message });
            expect(runSpy.mock.calls.filter(([request]) => request.kind === 'import')).toHaveLength(0);
        } finally {
            runSpy.mockRestore();
        }
    });

    test.each([
        ['eigensheets', 'large.xlsx', IMPORT_MESSAGES.xlsx.tooLarge],
        ['eigendoc', 'large.docx', IMPORT_MESSAGES.docx.tooLarge],
    ] as const)(
        'a convert to %s of a stored file past the byte cap is 413 and never reads it',
        async (target, name, message) => {
            const mount = {
                readBytes: () => {
                    throw new Error('a convert read a stored file past the byte cap');
                },
            } as unknown as Mount;
            const path = { id: 'too-large', parentId: 'parent', name, size: MAX_DECOMPRESSED_BYTES + 1 } as DrivePath;
            const error = await convertToDocument(
                WRITABLE_DRIVE,
                mount,
                path,
                target,
                {} as unknown as User,
                Infinity,
            ).catch((reason: unknown) => reason);
            expect(error).toMatchObject({ status: 413, message });
        },
    );

    test('a convert of a large file of another type is the 400 its type answers, not a 413', async () => {
        const path = {
            id: 'too-large',
            parentId: 'parent',
            name: 'large.txt',
            size: MAX_DECOMPRESSED_BYTES + 1,
        } as DrivePath;
        const error = await convertToDocument(
            {} as unknown as Drive,
            {} as unknown as Mount,
            path,
            'eigensheets',
            {} as unknown as User,
            Infinity,
        ).catch((reason: unknown) => reason);
        expect(error).toMatchObject({ status: 400, message: 'Only .xlsx files can be converted to Sheets' });
    });
});

describe('document transform (admission)', () => {
    test('a refused job never reads the source document', async () => {
        // Admission is checked before captureCollabSource, so a 503'd job pays nothing:
        // a reindex drain under load was reading every dirty row's blobs to be refused.
        const mount = {
            getChildByName: () => {
                throw new Error('a refused job captured its source');
            },
        } as unknown as Mount;
        const path = { id: 'refused', name: 'refused.eigendoc' } as DrivePath;

        const refuse = refuseAdmissionOnce();
        let error: unknown;
        try {
            await runTransformToExtractedText(
                mount,
                path,
                { kind: 'extract-text', documentType: 'eigendoc' },
                { priority: 'background' },
            );
        } catch (err) {
            error = err;
        } finally {
            refuse.mockRestore();
        }
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(503);
    });

    test('a refused export never collects its media', async () => {
        // Doc and slides exports pay Mount I/O plus a screen preview per image before
        // the transform seam is reached — a 503'd export must pay for neither.
        const mount = {
            getChildByName: () => {
                throw new Error('a refused export collected its media');
            },
        } as unknown as Mount;
        const path = { id: 'refused', name: 'refused.eigendoc' } as DrivePath;

        const refuse = refuseAdmissionOnce();
        let error: unknown;
        try {
            await runDocumentExport({ documentType: 'eigendoc', format: 'html' }, mount, path, 'foreground');
        } catch (err) {
            error = err;
        } finally {
            refuse.mockRestore();
        }
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(503);
    });

    test('a refused import never copies the upload', async () => {
        // Any read of the upload means toTransferableBuffer copied it before admission.
        const upload = new Proxy(Buffer.alloc(0), {
            get: () => {
                throw new Error('a refused import copied the upload');
            },
        });
        const user = {} as unknown as User;

        for (const target of [
            { type: DRIVE_TYPE_SHEETS, mimeType: DRIVE_MIME_SHEETS },
            { type: DRIVE_TYPE_DOC, mimeType: DRIVE_MIME_DOC },
            { type: DRIVE_TYPE_SLIDES, mimeType: DRIVE_MIME_SLIDES },
        ]) {
            const refuse = refuseAdmissionOnce();
            let error: unknown;
            try {
                await importIntoDocument(
                    UNOPENED_DRIVE,
                    { id: 'refused', ...target } as DrivePath,
                    upload,
                    { mode: 'replace' },
                    user,
                    'foreground',
                );
            } catch (err) {
                error = err;
            } finally {
                refuse.mockRestore();
            }
            expect(error).toBeInstanceOf(ApiError);
            expect((error as ApiError).status).toBe(503);
        }
    });

    test('a refused convert never reads the stored file', async () => {
        const mount = {
            readFile: () => {
                throw new Error('a refused convert read the stored file');
            },
        } as unknown as Mount;
        const path = { id: 'refused', parentId: 'parent', name: 'refused.xlsx' } as DrivePath;
        const user = {} as unknown as User;

        const refuse = refuseAdmissionOnce();
        let error: unknown;
        try {
            await convertToDocument(WRITABLE_DRIVE, mount, path, 'eigensheets', user, Infinity);
        } catch (err) {
            error = err;
        } finally {
            refuse.mockRestore();
        }
        expect(error).toBeInstanceOf(ApiError);
        expect((error as ApiError).status).toBe(503);
    });
});
