import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { numberDisplay } from '@workspace/formula/format';
import { ODS_MIME, XLSX_MIME } from '@workspace/lib/constants/mime';
import type { CellLink } from '@workspace/lib/sheets';
import { batchLog, readEntry, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { ListedCell, ListedSheet } from '@workspace/lib/test/sheet-runs';
import { listedBook } from '@workspace/lib/test/sheet-runs';
import type { DrivePath } from '@workspace/lib/types/drive';
import { DRIVE_MIME_SHEETS } from '@workspace/lib/types/drive';
import type { ConvertResult, ImportResult } from '@workspace/lib/types/drive-convert';
import { escapeXml } from '@workspace/lib/xml';
import * as engine from '@workspace/sheet/engine';
import JSZip from 'jszip';
import * as Y from 'yjs';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';
import { COLLAB_DB_CONFIG } from '../../lib/collab/db-config';
import * as collabSchema from '../../lib/collab/schema';
import { loadYjsState } from '../../lib/collab/yjs-loader';
import { ApiError } from '../../lib/core';
import { MAX_DECOMPRESSED_BYTES, openZip, writeZip } from '../../lib/core/zip';
import { toTransferableBuffer } from '../../lib/document/transform/protocol';
import { documentTransformRunner } from '../../lib/document/transform/runner';
import { getSharedDrive } from '../../lib/drive/get-drive';
import { getHome } from '../../lib/home/get-home';
import { convertToDocument, importIntoDocument } from '../../lib/import/import-document';
import { TOO_MANY_CELLS } from '../../lib/import/messages';
import { importSheetsBook } from '../../lib/import/sheets/transform';
import { readLooks } from '../../lib/import/sheets/xlsx/styles';
import { parseOoxml } from '../../lib/ooxml/ooxml';
import { getUserById } from '../../lib/user';
import { cellAt, formulaAt, importedSheets, lineAt, linksOf, placesOf } from '../fixtures/imported-sheets';
import { manifestPart } from '../fixtures/odf';
import { chartContent, chartEntry, chartFile, series } from '../fixtures/odf-charts';
import { buildOds, float, row, table } from '../fixtures/ods';
import { PIXEL_PNG } from '../fixtures/pptx';
import { build, deflated } from '../fixtures/raw-zip';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf } from '../fixtures/sheets-book';
import { exportXlsx, linkRels, rowsXml, SML, sheetXml, styleSheet, xlsxFixture } from '../fixtures/xlsx';
import { buildDeclaredSizeBombZip } from '../fixtures/zip-bomb';
import { rejectionOf } from '../rejection-test-helpers';
import type { TestContext } from '../setup';
import {
    assertJson,
    authedRequest,
    driveGet,
    drivePut,
    driveUpload,
    exportRequest,
    getTestContext,
    listVersions,
    setMaxUploadSizeMB,
} from '../setup';
import { present } from '../wait-test-helpers';

// Transitional OOXML, then Strict, which uses the same package relationships namespace.
const TRANSITIONAL = {
    spreadsheetml: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    relationships: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    drawingml: 'http://schemas.openxmlformats.org/drawingml/2006/main',
};
const STRICT = {
    spreadsheetml: 'http://purl.oclc.org/ooxml/spreadsheetml/main',
    relationships: 'http://purl.oclc.org/ooxml/officeDocument/relationships',
    drawingml: 'http://purl.oclc.org/ooxml/drawingml/main',
};
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';

// A one-sheet workbook of plain cells, for the tests that only need their values.
function buildXlsxBuffer(
    cells: { a1: string; value: string | number | { formula: string; result?: string | number } }[],
    sheetName = 'Sheet1',
): ArrayBuffer {
    return toTransferableBuffer(
        xlsxFixture({ sheets: [{ name: sheetName, data: rowsXml(cells.map(({ a1, value }) => [a1, value])) }] }),
    );
}

// dk1 and lt1 as system colours, the way Excel writes them; the slots left out read as black.
function themeXml(prefix: string, ns: string): string {
    const p = prefix ? `${prefix}:` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${p}theme ${prefix ? `xmlns:${prefix}` : 'xmlns'}="${ns}" name="Custom"><${p}themeElements><${p}clrScheme name="Custom"><${p}dk1><${p}sysClr val="windowText" lastClr="101010"/></${p}dk1><${p}lt1><${p}sysClr val="window" lastClr="fafafa"/></${p}lt1><${p}accent1><${p}srgbClr val="123456"/></${p}accent1></${p}clrScheme></${p}themeElements></${p}theme>`;
}

// A cellXfs entry from the ids it names.
function xf(ids: { numFmt?: number; font?: number; fill?: number; border?: number }, alignment = ''): string {
    const { numFmt = 0, font = 0, fill = 0, border = 0 } = ids;
    return `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}">${alignment}</xf>`;
}

const WRAP = xf({}, '<alignment wrapText="1"/>');
const NARROW_COLUMN = '<cols><col min="1" max="1" width="4" customWidth="1"/></cols>';

// A sheet of one cell per font name, each in its own font.
function fontSheet(names: string[]): Uint8Array {
    return xlsxFixture({
        styles: styleSheet({
            fonts: names.map((name) => `<font><sz val="11"/><name val="${escapeXml(name)}"/></font>`),
            xfs: names.map((_, index) => xf({ font: index + 1 })),
        }),
        sheets: [{ name: 'Fonts', data: rowsXml(names.map((name, index) => [`A${index + 1}`, name, index + 1])) }],
    });
}

// A workbook in Calibri whose first column is that many characters wide.
function widthOf(width: number): Uint8Array {
    return xlsxFixture({
        styles: styleSheet({}),
        sheets: [
            {
                before: `<cols><col min="1" max="1" width="${width}" customWidth="1"/></cols>`,
                data: rowsXml([['A1', 'x']]),
            },
        ],
    });
}

// Five cells a million rows down their columns in a ~2 KB file: the book holds each column to its last cell, 5M slots.
function hugeGrid(): Uint8Array {
    return xlsxFixture({
        sheets: [{ name: 'Huge', data: rowsXml(['A', 'B', 'C', 'D', 'E'].map((column) => [`${column}1000000`, 'x'])) }],
    });
}

// A <hyperlinks> block of rel-backed cells, rId1 onwards, then the sheet's relationships.
function externalLinks(refs: string[]): string {
    return `<hyperlinks>${refs.map((ref, index) => `<hyperlink ref="${ref}" r:id="rId${index + 1}"/>`).join('')}</hyperlinks>`;
}

async function readSnapshot(ownerId: string, mountId: string, pathId: string): Promise<ListedSheet[]> {
    const home = await getHome(ownerId);
    const dataDbPath = present(await home.drive.getChildByName(mountId, pathId, 'data.db'), 'the data.db');
    const doc = new Y.Doc();
    await home.drive.withDatabase(mountId, COLLAB_DB_CONFIG, dataDbPath.id, async (managedDb) => {
        loadYjsState(managedDb, doc);
    });
    const snapshot = doc.getMap('state').get('snapshot');
    doc.destroy();
    const book = present(typeof snapshot === 'string' ? decodeBook(snapshot) : null, 'the snapshot');
    return listedBook(book).sheets;
}

// /convert and /import commit the transform's snapshot verbatim, so decoding it here yields the sheets a route
// round-trip would read back, computed — without a transform process.
function parseXlsx(xlsx: ArrayBuffer | Uint8Array): ListedSheet[] {
    const data = xlsx instanceof Uint8Array ? toTransferableBuffer(xlsx) : xlsx;
    const job = {
        kind: 'import',
        sourceFormat: 'xlsx',
        targetType: 'eigensheets',
        maxMediaBytes: MAX_DECOMPRESSED_BYTES,
        current: undefined,
    } as const;
    const book = present(
        decodeBook(new TextDecoder().decode(importSheetsBook(data, job, Date.now() + 60_000).snapshotJson)),
        'a book',
    );
    return listedBook(book).sheets;
}

// The places of a sheet keyed "r:c", each its look's keys and its content's.
const byCoordOf = (sheet: ListedSheet) => placesOf(sheet);

// What a cell shows: its value through its look's number format.
function shown(cell: (CellAttrs & ListedCell) | undefined): string | undefined {
    if (cell?.s) return cell.s.map((run) => run.v).join('');
    return cell?.v === undefined ? undefined : numberDisplay(cell.v, cell.fa);
}

test('a tab named with a ! comes in under its name, and a formula naming it reads it', () => {
    const [q1, uses] = parseXlsx(
        xlsxFixture({
            sheets: [
                { name: 'Q1!', data: rowsXml([['A1', 5]]) },
                { name: 'Uses', data: rowsXml([['A1', { formula: "'Q1!'!A1*2" }]]) },
            ],
        }),
    );
    expect(cellAt(uses, 'A1')?.v).toBe(10);
    expect(formulaAt(uses, 'A1', [q1, uses])).toBe("='Q1!'!A1*2");
});

describe('Sheets xlsx import/convert', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
    });

    async function convertUpload(buffer: ArrayBuffer, filename: string, type = XLSX_MIME): Promise<ConvertResult> {
        const xlsxFile = new File([buffer], filename, { type });
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            xlsxFile,
        );
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigensheets`,
            { method: 'POST' },
        );
        return assertJson<ConvertResult>(res);
    }

    async function uploadAndConvert(buffer: ArrayBuffer, filename: string): Promise<DrivePath> {
        return (await convertUpload(buffer, filename)).path;
    }

    test('convert completes even when the client has disconnected (aborted request signal)', async () => {
        // A page reload aborts every in-flight fetch, and a large workbook needs
        // 40-70s of transform time — the conversion must detach from the connection
        // and finish anyway (the new sheet surfaces via the drive SSE refresh).
        const buffer = buildXlsxBuffer([{ a1: 'A1', value: 'survives' }]);
        const xlsxFile = new File([buffer], 'detached.xlsx', { type: XLSX_MIME });
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            xlsxFile,
        );

        const controller = new AbortController();
        controller.abort();
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigensheets`,
            { method: 'POST', signal: controller.signal },
        );

        expect(res.status).toBe(200);
        const { path: converted } = await assertJson<ConvertResult>(res);
        expect(converted.name).toBe('detached.eigensheets');
    });

    test('convert .xlsx to eigensheets replicates the workbook content', async () => {
        const buffer = buildXlsxBuffer([
            { a1: 'A1', value: 'Name' },
            { a1: 'B1', value: 'Count' },
            { a1: 'A2', value: 'Apples' },
            { a1: 'B2', value: 42 },
        ]);
        const converted = await uploadAndConvert(buffer, 'inventory.xlsx');
        expect(converted.type).toBe('sheets');
        expect(converted.name).toBe('inventory.eigensheets');
        expect(converted.parentId).toBe(rootId);

        const sheets = await readSnapshot(ctx.alice.user.id, mountId, converted.id);
        expect(sheets).toHaveLength(1);
        expect(sheets[0].fields.name).toBe('Sheet1');
        const cellMap = Object.fromEntries(sheets[0].cells.map(([r, c, cell]) => [`${r}:${c}`, cell.v]));
        expect(cellMap['0:0']).toBe('Name');
        expect(cellMap['0:1']).toBe('Count');
        expect(cellMap['1:0']).toBe('Apples');
        expect(cellMap['1:1']).toBe(42);
    });

    test('import .xlsx replaces an existing eigensheets document content', async () => {
        const initial = buildXlsxBuffer([
            { a1: 'A1', value: 'Old' },
            { a1: 'B1', value: 1 },
        ]);
        const sheetsDoc = await uploadAndConvert(initial, 'initial.xlsx');

        const replacement = buildXlsxBuffer(
            [
                { a1: 'A1', value: 'New' },
                { a1: 'B1', value: 99 },
                { a1: 'A2', value: 'Row2' },
            ],
            'Replaced',
        );
        const importRes = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: replacement },
        );
        const importBody = await assertJson<{ success: boolean }>(importRes);
        expect(importBody.success).toBe(true);

        const sheets = await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id);
        expect(sheets).toHaveLength(1);
        expect(sheets[0].fields.name).toBe('Replaced');
        const cellMap = Object.fromEntries(sheets[0].cells.map(([r, c, cell]) => [`${r}:${c}`, cell.v]));
        expect(cellMap['0:0']).toBe('New');
        expect(cellMap['0:1']).toBe(99);
        expect(cellMap['1:0']).toBe('Row2');
    });

    function importRequest(
        pathId: string,
        body: ArrayBuffer,
        mode: 'insert' | 'replace',
        format = 'xlsx',
    ): Promise<Response> {
        return authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${pathId}/import?format=${format}&mode=${mode}`,
            { method: 'POST', body },
        );
    }

    // The live workbook as every reader loads it, its log landed and its formulas computed.
    async function readLive(pathId: string): Promise<ListedSheet[]> {
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, pathId);
        const book = engine.loadBook(readSheetsSnapshotJson(doc), batchLog(doc).toArray().map(readEntry));
        if (typeof book === 'string') throw new Error(book);
        book.engine.recalc();
        return listedBook(book.content()).sheets;
    }

    const names = (sheets: ListedSheet[]) => sheets.map(({ fields }) => fields.name);

    // "Data" holds 5, and "Summary" doubles it across sheets.
    function dataAndSummary(): ArrayBuffer {
        return toTransferableBuffer(
            xlsxFixture({
                sheets: [
                    { name: 'Data', data: rowsXml([['A1', 5]]) },
                    { name: 'Summary', data: rowsXml([['A1', { formula: 'Data!A1*2', result: 10 }]]) },
                ],
            }),
        );
    }

    test("an insert adds the file's sheets after the workbook's own, renaming a taken name and the refs to it", async () => {
        const sheetsDoc = await uploadAndConvert(
            buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }], 'Data'),
            'insert-target.xlsx',
        );
        await assertJson<ImportResult>(await importRequest(sheetsDoc.id, dataAndSummary(), 'insert'));

        const sheets = await readLive(sheetsDoc.id);
        expect(names(sheets)).toEqual(['Data', 'Data (2)', 'Summary']);
        expect(new Set(sheets.map((sheet) => sheet.id)).size).toBe(3);
        expect(cellAt(sheets[0], 'A1')?.v).toBe('Mine');
        expect(cellAt(sheets[2], 'A1')?.v).toBe(10);
        expect(formulaAt(sheets[2], 'A1', sheets)).toBe("='Data (2)'!A1*2");
        expect(await listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, sheetsDoc.id)).toEqual([]);
    });

    describe('an ods takes the path an xlsx takes', () => {
        const dataAndSummaryOds = () =>
            toTransferableBuffer(
                buildOds({
                    body:
                        table(row(float(5)), 'Data') +
                        table(
                            row(float(10, 'table:formula="of:=[Data.A1]*2"') + float(1, 'table:formula="of:=[."')),
                            'Summary',
                        ),
                }),
            );

        test('converted, its sheets are the document’s, and what it lost is told', async () => {
            const { path, summary } = await convertUpload(dataAndSummaryOds(), 'budget.ods', ODS_MIME);
            expect(path.name).toBe('budget.eigensheets');
            const sheets = await readLive(path.id);
            expect(names(sheets)).toEqual(['Data', 'Summary']);
            expect(formulaAt(sheets[1], 'A1', sheets)).toBe('=Data!A1*2');
            expect(summary).toContain('1 formula');
        });

        test('imported, its sheets join the workbook’s own or take their place', async () => {
            const target = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }], 'Data'), 'ods.xlsx');
            await assertJson<ImportResult>(await importRequest(target.id, dataAndSummaryOds(), 'insert', 'ods'));
            const joined = await readLive(target.id);
            expect(names(joined)).toEqual(['Data', 'Data (2)', 'Summary']);
            expect(formulaAt(joined[2], 'A1', joined)).toBe("='Data (2)'!A1*2");

            await assertJson<ImportResult>(await importRequest(target.id, dataAndSummaryOds(), 'replace', 'ods'));
            expect(names(await readLive(target.id))).toEqual(['Data', 'Summary']);
        });

        test('its chart is the same one after Convert, Download as and Import', async () => {
            const frame =
                '<table:shapes><draw:frame svg:x="75pt" svg:y="30pt" svg:width="300pt" svg:height="150pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes>';
            const plot = series('chart:values-cell-range-address="Data.$A$1:.$B$1"');
            const files = [
                { name: 'META-INF/manifest.xml', data: manifestPart(chartEntry()) },
                chartFile(chartContent({ plot, table: '' })),
            ];
            const file = toTransferableBuffer(
                buildOds({ body: table(frame + row(float(5) + float(6)), 'Data'), files }),
            );
            const { path: source, summary } = await convertUpload(file, 'chart.ods', ODS_MIME);
            const download = await exportRequest(ctx.alice.user, mountId, source.id, 'ods');
            const target = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }]), 'chart-target.xlsx');
            const body = await download.arrayBuffer();
            const result = await assertJson<ImportResult>(await importRequest(target.id, body, 'replace', 'ods'));
            expect([summary, result]).toEqual([null, { success: true, summary: null }]);
            const chartsOf = async (id: string) => {
                const [sheet] = await readLive(id);
                // A sheet's id is its own in each document.
                return JSON.parse(
                    JSON.stringify(Object.values(sheet.records.chart ?? {})).replaceAll(sheet.id, 'data'),
                );
            };
            const charts = await chartsOf(source.id);
            expect(charts).toMatchObject([{ x: 100, y: 40, width: 400, height: 200 }]);
            expect(await chartsOf(target.id)).toEqual(charts);
        });

        test('an xlsx under its name is refused, and the document stays', async () => {
            const target = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }], 'Data'), 'kept.xlsx');
            const res = await importRequest(target.id, dataAndSummary(), 'replace', 'ods');
            expect([res.status, await res.text()]).toEqual([400, 'Not a valid ods file']);
            expect(names(await readLive(target.id))).toEqual(['Data']);
        });
    });

    test('an insert into a workbook whose log holds an entry that is no text adds its sheets', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }], 'Data'), 'forged.xlsx');
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, sheetsDoc.id);
        batchLog(doc).push([[1]]);

        await assertJson<ImportResult>(await importRequest(sheetsDoc.id, dataAndSummary(), 'insert'));

        expect(names(await readLive(sheetsDoc.id))).toEqual(['Data', 'Data (2)', 'Summary']);
    });

    // The workbook loads and its log lands in the transform process, never on the thread that serves every app: a running
    // total of 2,000 rows behind three row inserts.
    test('an insert loads the workbook in the transform process, off the event loop', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }], 'Data'), 'totals.xlsx');
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, sheetsDoc.id);
        const cells: Record<string, number | string> = {};
        for (let row = 1; row <= 2_000; row += 1) {
            cells[`A${row}`] = 1;
            cells[`B${row}`] = `=SUM(A$1:A${row})`;
        }
        const base = readSheetsSnapshotJson(doc);
        const g = decodeBook(base ?? '')?.g ?? 0;
        const book = workbookOf(
            { id: 'own', name: 'Data', cells: { A1: 'Mine' } },
            { id: 'totals', name: 'Totals', cells },
        );
        expect(writeBookSnapshot(doc, encodeBook({ ...book.content(), g }), base, null)).toBe(true);
        const insertRow = JSON.stringify({
            g,
            now: 0,
            seed: 0,
            ops: [{ kind: 'lines', sheet: 'totals', rows: true, insert: true, spans: [[1, 1]] }],
        });
        batchLog(doc).push([insertRow, insertRow, insertRow]);

        // The spies see this process alone.
        const loadSpy = spyOn(engine, 'loadBook');
        const applySpy = spyOn(engine, 'applyOps');
        try {
            await assertJson<ImportResult>(await importRequest(sheetsDoc.id, dataAndSummary(), 'insert'));
            expect(loadSpy).not.toHaveBeenCalled();
            expect(applySpy).not.toHaveBeenCalled();
        } finally {
            loadSpy.mockRestore();
            applySpy.mockRestore();
        }
        expect(names(await readLive(sheetsDoc.id))).toEqual(['Data', 'Totals', 'Data (2)', 'Summary']);
    });

    // A rule Eigen has no kind for, and a total over a span of sheets, which stays as the file saved it.
    function lossyWorkbook(): ArrayBuffer {
        const iconSet = '<cfRule type="iconSet" priority="1"><iconSet iconSet="3Arrows"/></cfRule>';
        const data = rowsXml([
            ['A1', 5],
            ['B1', { formula: 'SUM(Jan:Mar!A1)', result: 60 }],
        ]);
        const after = `<conditionalFormatting sqref="A1">${iconSet}</conditionalFormatting>`;
        return toTransferableBuffer(xlsxFixture({ sheets: [{ data, after }] }));
    }
    const LOSSES = "1 conditional format was not imported; 1 formula result is a saved value and won't update.";

    test.each(['insert', 'replace'] as const)(
        'an %s answers with what the file held that did not come over',
        async (mode) => {
            const target = await uploadAndConvert(
                buildXlsxBuffer([{ a1: 'A1', value: 'Mine' }]),
                `${mode}-summary.xlsx`,
            );
            const result = await assertJson<ImportResult>(await importRequest(target.id, lossyWorkbook(), mode));
            expect(result).toEqual({ success: true, summary: LOSSES });
        },
    );

    test('a convert answers with what did not come over beside its path, and with none for a file that lost nothing', async () => {
        const lossy = await convertUpload(lossyWorkbook(), 'lossy.xlsx');
        expect([lossy.path.name, lossy.summary]).toEqual(['lossy.eigensheets', LOSSES]);
        const whole = await convertUpload(buildXlsxBuffer([{ a1: 'A1', value: 1 }]), 'whole.xlsx');
        expect([whole.path.name, whole.summary]).toEqual(['whole.eigensheets', null]);
    });

    test('a replace saves a version first, which a restore brings back', async () => {
        const sheetsDoc = await uploadAndConvert(
            buildXlsxBuffer([{ a1: 'A1', value: 'Before' }], 'Old'),
            'replace-target.xlsx',
        );
        await assertJson<ImportResult>(await importRequest(sheetsDoc.id, dataAndSummary(), 'replace'));
        expect(names(await readLive(sheetsDoc.id))).toEqual(['Data', 'Summary']);

        const versions = await listVersions(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, sheetsDoc.id);
        expect(versions).toHaveLength(1);
        const home = await getHome(ctx.alice.user.id);
        await home.drive.restoreContainer(mountId, sheetsDoc.id, versions[0].name, home.user);
        const restored = await readLive(sheetsDoc.id);
        expect(names(restored)).toEqual(['Old']);
        expect(cellAt(restored[0], 'A1')?.v).toBe('Before');
    });

    // The replace reads the snapshot before the transform and writes only over the one it read. `meanwhile` changes
    // the open document between the read and the write, as the version is saved.
    async function replaceWhile(name: string, meanwhile: (doc: Y.Doc, g: number) => void) {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Old' }], 'Old'), name);
        const home = await getHome(ctx.alice.user.id);
        const { path } = await home.drive.resolveFile(mountId, sheetsDoc.id);
        const { doc } = await home.drive.getCollabDocument(mountId, sheetsDoc.id);
        const realSave = home.drive.saveVersion.bind(home.drive);
        const saveSpy = spyOn(home.drive, 'saveVersion').mockImplementation(async (id, containerId) => {
            const version = await realSave(id, containerId);
            meanwhile(doc, decodeBook(readSheetsSnapshotJson(doc) ?? '')?.g ?? 0);
            return version;
        });
        const replacement = Buffer.from(dataAndSummary());
        try {
            await importIntoDocument(
                home.drive,
                path,
                replacement,
                'xlsx',
                { mode: 'replace' },
                home.user,
                'foreground',
            );
            return { id: sheetsDoc.id, doc, error: undefined };
        } catch (error) {
            return { id: sheetsDoc.id, doc, error };
        } finally {
            saveSpy.mockRestore();
        }
    }

    test('a replace over a snapshot written since its read is refused, and the newer snapshot stays', async () => {
        let newer = '';
        const { doc, error } = await replaceWhile('replaced-meanwhile.xlsx', (open, g) => {
            const base = readSheetsSnapshotJson(open);
            newer = encodeBook({ ...workbookOf({ id: 'newer', name: 'Newer' }).content(), g: g + 1 });
            expect(writeBookSnapshot(open, newer, base, null)).toBe(true);
        });
        expect(error).toMatchObject({ status: 409, message: 'The workbook changed during the import' });
        expect(readSheetsSnapshotJson(doc)).toBe(newer);
    });

    // The replacement is one generation past the snapshot it read, so a peer's batch written since is replaced too.
    test('a replace takes a batch written since its read with the rest of the log', async () => {
        const peer = workbookOf({ id: 'peer', name: 'Peer' }).content().sheets;
        const { id, doc, error } = await replaceWhile('edited-meanwhile.xlsx', (open, g) => {
            batchLog(open).push([JSON.stringify({ g, now: 0, seed: 0, ops: [{ kind: 'sheet', add: peer }] })]);
        });
        expect(error).toBeUndefined();
        expect(batchLog(doc).length).toBe(0);
        expect(names(await readLive(id))).toEqual(['Data', 'Summary']);
    });

    // A workbook of one picture, as the export writes it: a sheet's image over B2, and the cells given.
    async function pictureWorkbook(cells: SheetSpec['cells'] = {}): Promise<ArrayBuffer> {
        const image = { index: 'a0', x: 100, y: 20, width: 40, height: 30, mediaName: 'photo.png' };
        const media = [{ name: 'photo.png', contentType: 'image/png', data: toTransferableBuffer(PIXEL_PNG) }];
        return toTransferableBuffer(
            exportXlsx(bookOf({ name: 'Pictures', cells, records: { image: { photo: image } } }), { media }),
        );
    }

    async function mediaFiles(pathId: string): Promise<Map<string, Uint8Array>> {
        const home = await getHome(ctx.alice.user.id);
        const { mount } = await home.drive.resolveFile(mountId, pathId);
        const media = present(await mount.getChildByName(pathId, 'media'), 'the media folder');
        const files = new Map<string, Uint8Array>();
        for (const child of await mount.listFolder(media.id))
            files.set(child.name, new Uint8Array((await mount.readBytes(child.id)) ?? new ArrayBuffer(0)));
        return files;
    }

    test("convert brings a workbook's pictures in as files of the new sheet's media folder", async () => {
        const converted = await uploadAndConvert(await pictureWorkbook(), 'pictures.xlsx');
        const [sheet] = await readSnapshot(ctx.alice.user.id, mountId, converted.id);
        const [image] = Object.values(sheet.records.image ?? {});
        expect(image).toMatchObject({ x: 100, y: 20, width: 40, height: 30 });
        const files = await mediaFiles(converted.id);
        expect([...files.keys()]).toEqual([image.mediaName]);
        expect([...(files.get(image.mediaName) ?? [])]).toEqual([...PIXEL_PNG]);
    });

    test('each insert names its pictures apart, so a second never overwrites the first', async () => {
        const sheetsDoc = await uploadAndConvert(await pictureWorkbook(), 'pictures-twice.xlsx');
        await assertJson<ImportResult>(await importRequest(sheetsDoc.id, await pictureWorkbook(), 'insert'));
        const sheets = await readLive(sheetsDoc.id);
        const media = sheets.flatMap((sheet) =>
            Object.values(sheet.records.image ?? {}).map((image) => image.mediaName),
        );
        expect(new Set(media).size).toBe(2);
        expect(new Set((await mediaFiles(sheetsDoc.id)).keys())).toEqual(new Set(media));
    });

    // A workbook at the value slots: four columns held to their millionth row, so a file's one label passes them.
    function fill(doc: Y.Doc): void {
        const base = readSheetsSnapshotJson(doc);
        const cells = { A1000000: 1, B1000000: 1, C1000000: 1, D1000000: 1 };
        const full = workbookOf({ id: 'full', name: 'Full', cells }).content();
        if (!writeBookSnapshot(doc, encodeBook({ ...full, g: decodeBook(base ?? '')?.g ?? 0 }), base, null))
            throw new Error('not filled');
    }
    const labelled = () => pictureWorkbook({ A1: 'x' });

    test('an insert refused against the workbook saves none of its pictures', async () => {
        const sheetsDoc = await uploadAndConvert(await pictureWorkbook(), 'pictures-full.xlsx');
        const before = await mediaFiles(sheetsDoc.id);
        const home = await getHome(ctx.alice.user.id);
        const { doc } = await home.drive.getCollabDocument(mountId, sheetsDoc.id);
        fill(doc);
        const res = await importRequest(sheetsDoc.id, await labelled(), 'insert');
        expect(res.status).toBe(413);
        expect(await res.text()).toContain(TOO_MANY_CELLS);
        expect([...(await mediaFiles(sheetsDoc.id)).keys()]).toEqual([...before.keys()]);
        expect(batchLog(doc)).toHaveLength(0);
    });

    // The owner's ruling: the weigh is the transform's, so a batch landed in the meantime can leave the import's batch
    // one that every reader skips.
    test('an insert pushes the tabs the transform built, though a peer grew the workbook while its pictures were saved', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Own' }]), 'grown-meanwhile.xlsx');
        const home = await getHome(ctx.alice.user.id);
        const { path } = await home.drive.resolveFile(mountId, sheetsDoc.id);
        const user = present(await getUserById(ctx.alice.user.id), 'alice');
        const { doc } = await home.drive.getCollabDocument(mountId, sheetsDoc.id);
        const g = decodeBook(readSheetsSnapshotJson(doc) ?? '')?.g ?? 0;
        const full = workbookOf({ id: 'full', name: 'Full' }).content().sheets;
        const grown = JSON.stringify({ g, now: 0, seed: 0, ops: [{ kind: 'sheet', add: full }] });
        // The first open reads the workbook for the transform; it grows before the write opens it again.
        const realGet = home.drive.getCollabDocument.bind(home.drive);
        let opens = 0;
        const getSpy = spyOn(home.drive, 'getCollabDocument').mockImplementation(async (id, pathId) => {
            if (++opens === 2) batchLog(doc).push([grown]);
            return realGet(id, pathId);
        });
        try {
            await importIntoDocument(
                home.drive,
                path,
                Buffer.from(await labelled()),
                'xlsx',
                { mode: 'insert' },
                user,
                'foreground',
            );
        } finally {
            getSpy.mockRestore();
        }
        expect(opens).toBe(2);
        const added = batchLog(doc)
            .toArray()
            .map((entry) =>
                readEntry(entry)?.ops.flatMap((op) => ('add' in op ? op.add.map(({ fields }) => fields.name) : [])),
            );
        expect(added).toEqual([['Full'], ['Pictures']]);
    });

    test('convert rejects non-.xlsx files', async () => {
        const textFile = new File(['not a spreadsheet'], 'notes.txt', { type: 'text/plain' });
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            textFile,
        );
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigensheets`,
            { method: 'POST' },
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Only .xlsx and .ods files can be converted to Sheets');
    });

    test('convert rejects an .xlsx for a target that reads another format', async () => {
        const buffer = buildXlsxBuffer([{ a1: 'A1', value: 'x' }]);
        const xlsxFile = new File([buffer], 'any.xlsx', { type: XLSX_MIME });
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            xlsxFile,
        );
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigendoc`,
            { method: 'POST' },
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Only .docx and .odt files can be converted to Docs');
    });

    test('import rejects upload into non-sheets documents', async () => {
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(['hello'], 'note.txt', { type: 'text/plain' }),
        );
        const buffer = buildXlsxBuffer([{ a1: 'A1', value: 'x' }]);
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: buffer },
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Import into text/plain is not supported');
    });

    test('large sheet import stores a zstd-compressed blob and reads back intact', async () => {
        const cells = Array.from({ length: 300 }, (_, i) => ({ a1: `A${i + 1}`, value: `value-${i}` }));
        const buffer = buildXlsxBuffer(cells);
        const converted = await uploadAndConvert(buffer, 'large.xlsx');

        // Write path: at least one stored blob (update or snapshot) must be a zstd frame.
        const home = await getHome(ctx.alice.user.id);
        const dataDbPath = present(await home.drive.getChildByName(mountId, converted.id, 'data.db'), 'the data.db');
        const allBlobs = await home.drive.withDatabase(mountId, COLLAB_DB_CONFIG, dataDbPath.id, async (managedDb) => [
            ...managedDb.db
                .select()
                .from(collabSchema.docUpdates)
                .all()
                .map((r) => r.updateData),
            ...managedDb.db
                .select()
                .from(collabSchema.docSnapshots)
                .all()
                .map((r) => r.stateData),
        ]);
        expect(allBlobs.length).toBeGreaterThan(0);
        const anyZstd = allBlobs.some(
            (b) => b.byteLength >= 4 && b[0] === 0x28 && b[1] === 0xb5 && b[2] === 0x2f && b[3] === 0xfd,
        );
        expect(anyZstd).toBe(true);

        // Read path: content round-trips through decompression.
        const sheets = await readSnapshot(ctx.alice.user.id, mountId, converted.id);
        const cellMap = Object.fromEntries(sheets[0].cells.map(([r, c, cell]) => [`${r}:${c}`, cell.v]));
        expect(cellMap['0:0']).toBe('value-0');
        expect(cellMap['299:0']).toBe('value-299');
    });

    test('import with a non-xlsx body returns 400, not 500', async () => {
        // Create a target sheet to import into
        const buffer = buildXlsxBuffer([{ a1: 'A1', value: 'seed' }]);
        const sheetsDoc = await uploadAndConvert(buffer, 'target.xlsx');

        const notXlsx = new TextEncoder().encode('this is not a valid xlsx file');
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: notXlsx },
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Not a valid xlsx file');
    });

    test('import of a password-protected workbook says so', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'seed' }]), 'locked.xlsx');
        // An OLE compound file: its signature, then a directory entry naming the encrypted package's stream.
        const locked = new Uint8Array(4096);
        locked.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        locked.set(Buffer.from('EncryptedPackage', 'utf16le'), 1024);
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: locked },
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe(
            'This spreadsheet is password-protected. Remove the password in Excel and import it again.',
        );
    });

    test('convert of a garbage .xlsx returns 400 Not a valid xlsx file', async () => {
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(['not a spreadsheet at all'], 'garbage.xlsx', { type: XLSX_MIME }),
        );
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigensheets`,
            { method: 'POST' },
        );
        expect(res.status).toBe(400);
        expect(await res.text()).toBe('Not a valid xlsx file');
    });

    test('import route surfaces the decompression-bomb guard as 413 This spreadsheet is too large to import', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'seed' }]), 'bomb-target.xlsx');
        const bomb = buildDeclaredSizeBombZip('xl/worksheets/sheet1.xml', 201 * 1024 * 1024);

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: new Uint8Array(bomb) },
        );
        expect(res.status).toBe(413);
        expect(await res.text()).toBe('This spreadsheet is too large to import');
    });

    test('import route surfaces the cell-count guard as 413 Spreadsheet has too many cells', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'seed' }]), 'cells-target.xlsx');
        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: toTransferableBuffer(hugeGrid()) },
        );
        expect(res.status).toBe(413);
        expect(await res.text()).toBe('Spreadsheet has too many cells');
    });

    test('convert rejects a stored source file over the upload limit with 413', async () => {
        // /convert buffers an already-stored file, so it needs its own bound — the
        // upload-time limit can have been raised since the file landed.
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(['x'.repeat(2 * 1024 * 1024)], 'oversized.xlsx', { type: XLSX_MIME }),
        );
        await setMaxUploadSizeMB(ctx.alice.user.sessionToken, 1);
        try {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/file/${uploaded.id}/convert/eigensheets`,
                { method: 'POST' },
            );
            expect(res.status).toBe(413);
            expect(await res.text()).toBe('Upload too large');
        } finally {
            await setMaxUploadSizeMB(ctx.alice.user.sessionToken, 35);
        }
    });

    test('import route rejects an over-quota upload with 413 Upload too large', async () => {
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'seed' }]), 'quota-target.xlsx');
        await setMaxUploadSizeMB(ctx.alice.user.sessionToken, 1);
        try {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
                { method: 'POST', body: new Uint8Array(2 * 1024 * 1024) },
            );
            expect(res.status).toBe(413);
            expect(await res.text()).toBe('Upload too large');
        } finally {
            await setMaxUploadSizeMB(ctx.alice.user.sessionToken, 35);
        }
    });

    test('import into a plain file wearing an eigen mime is refused before the transform', async () => {
        // mimeType is caller-controlled on upload (the multipart part's Content-Type lands in the row
        // verbatim), so the container TYPE gates the dispatch, exactly as it does for export and
        // extraction: without it the xlsx transform runs over the caller's bytes before the collab
        // lookup can 404 on the missing data.db.
        const spoofed = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            new File(['not a container'], 'spoof-import.txt', { type: DRIVE_MIME_SHEETS }),
        );
        expect(spoofed.type).toBe('file');

        const runSpy = spyOn(documentTransformRunner, 'run');
        try {
            const res = await authedRequest(
                ctx.alice.user.sessionToken,
                `/drive/${ctx.alice.user.id}/${mountId}/file/${spoofed.id}/import?format=xlsx&mode=replace`,
                { method: 'POST', body: buildXlsxBuffer([{ a1: 'A1', value: 'payload' }]) },
            );
            expect(res.status).toBe(400);
            expect(await res.text()).toBe(`Import into ${DRIVE_MIME_SHEETS} is not supported`);
            expect(runSpy).not.toHaveBeenCalled();
        } finally {
            runSpy.mockRestore();
        }
    });

    test("import into another user's document the caller can't read returns 403", async () => {
        const initial = buildXlsxBuffer([{ a1: 'A1', value: 'Alice' }]);
        const sheetsDoc = await uploadAndConvert(initial, 'alice.xlsx');

        const before = await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id);
        const replacement = buildXlsxBuffer([{ a1: 'A1', value: 'Bob was here' }]);
        const res = await authedRequest(
            ctx.bob.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsDoc.id}/import?format=xlsx&mode=replace`,
            { method: 'POST', body: replacement },
        );
        expect(res.status).toBe(403);
        expect(await res.text()).toBe('No read permission');
        expect(await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id)).toEqual(before);
    });

    test('write revoked while the transform ran blocks the commit', async () => {
        // The route checks write before buffering, then the job queues and transforms
        // for up to minutes. Calling the commit seam directly with a writer whose
        // permission was revoked in that window is exactly the race: read still
        // resolves the collab document, only the write recheck stands in the way.
        const sheetsDoc = await uploadAndConvert(buildXlsxBuffer([{ a1: 'A1', value: 'Alice' }]), 'acl-race.xlsx');
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${sheetsDoc.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });

        const bob = present(await getUserById(ctx.bob.user.id), 'bob');
        const bobDrive = await getSharedDrive(ctx.alice.user.id, bob);
        const { path } = await bobDrive.resolveFile(mountId, sheetsDoc.id);

        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${sheetsDoc.id}/acl`, {
            add: [{ id: ctx.bob.user.id, read: true, write: false }],
        });

        const before = await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id);
        const replacement = Buffer.from(buildXlsxBuffer([{ a1: 'A1', value: 'Bob was here' }]));
        expect(
            await rejectionOf(
                importIntoDocument(bobDrive, path, replacement, 'xlsx', { mode: 'replace' }, bob, 'foreground'),
            ),
        ).toEqual(new ApiError(403, 'No write permission'));
        expect(await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id)).toEqual(before);
    });

    test('write revoked during the version blocks the commit', async () => {
        // The recheck closes the race only if it comes after every slow await before the write, the version included.
        const sheetsDoc = await uploadAndConvert(
            buildXlsxBuffer([{ a1: 'A1', value: 'Alice' }]),
            'acl-race-version.xlsx',
        );
        await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${sheetsDoc.id}/acl`, {
            add: [{ id: ctx.bob.user.email, read: true, write: true }],
        });

        const bob = present(await getUserById(ctx.bob.user.id), 'bob');
        const bobDrive = await getSharedDrive(ctx.alice.user.id, bob);
        const { path } = await bobDrive.resolveFile(mountId, sheetsDoc.id);

        const realSave = bobDrive.saveVersion.bind(bobDrive);
        const saveSpy = spyOn(bobDrive, 'saveVersion').mockImplementation(async (id, containerId) => {
            const version = await realSave(id, containerId);
            await drivePut(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, `path/${sheetsDoc.id}/acl`, {
                add: [{ id: ctx.bob.user.id, read: true, write: false }],
            });
            return version;
        });

        const before = await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id);
        const replacement = Buffer.from(buildXlsxBuffer([{ a1: 'A1', value: 'Bob was here' }]));
        try {
            expect(
                await rejectionOf(
                    importIntoDocument(bobDrive, path, replacement, 'xlsx', { mode: 'replace' }, bob, 'foreground'),
                ),
            ).toEqual(new ApiError(403, 'No write permission'));
        } finally {
            saveSpy.mockRestore();
        }
        expect(await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id)).toEqual(before);
    });

    // A compaction that ends while the import waits closes the document, and a write into a closed one is lost.
    test('an import writes into the document open at the write, not one that closed during the commit', async () => {
        const sheetsDoc = await uploadAndConvert(
            buildXlsxBuffer([{ a1: 'A1', value: 'Old' }]),
            'closed-meanwhile.xlsx',
        );
        const home = await getHome(ctx.alice.user.id);
        const { path } = await home.drive.resolveFile(mountId, sheetsDoc.id);
        const user = present(await getUserById(ctx.alice.user.id), 'alice');
        await home.drive.getCollabDocument(mountId, sheetsDoc.id);
        const realCanWrite = home.drive.canWrite.bind(home.drive);
        const canWriteSpy = spyOn(home.drive, 'canWrite').mockImplementation(async (...args) => {
            await home.drive.closeCollabDocument(mountId, sheetsDoc.id);
            return realCanWrite(...args);
        });
        try {
            const replacement = Buffer.from(buildXlsxBuffer([{ a1: 'A1', value: 'New' }], 'Replaced'));
            await importIntoDocument(home.drive, path, replacement, 'xlsx', { mode: 'replace' }, user, 'foreground');
        } finally {
            canWriteSpy.mockRestore();
        }
        await home.drive.closeCollabDocument(mountId, sheetsDoc.id);
        const [sheet] = await readSnapshot(ctx.alice.user.id, mountId, sheetsDoc.id);
        expect(sheet.fields.name).toBe('Replaced');
    });

    test('a convert writes into the new document open at the write, not one that closed while its pictures were saved', async () => {
        const xlsxFile = new File([await pictureWorkbook()], 'closed-convert.xlsx', { type: XLSX_MIME });
        const uploaded = await driveUpload<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            rootId,
            xlsxFile,
        );
        const home = await getHome(ctx.alice.user.id);
        const { mount, path } = await home.drive.resolveFile(mountId, uploaded.id);
        const user = present(await getUserById(ctx.alice.user.id), 'alice');
        const realCreate = home.drive.createFileFromData.bind(home.drive);
        const createSpy = spyOn(home.drive, 'createFileFromData').mockImplementation(async (...args) => {
            const created = await realCreate(...args);
            const docId = (await mount.getPath(args[1]))?.parentId;
            if (docId) await home.drive.closeCollabDocument(mountId, docId);
            return created;
        });
        let converted: DrivePath;
        try {
            ({ path: converted } = await convertToDocument(home.drive, mount, path, 'eigensheets', user, Infinity));
        } finally {
            createSpy.mockRestore();
        }
        await home.drive.closeCollabDocument(mountId, converted.id);
        const [sheet] = await readSnapshot(ctx.alice.user.id, mountId, converted.id);
        expect(Object.keys(sheet.records.image ?? {})).toHaveLength(1);
    });
});

describe('Sheets xlsx conversion fidelity', () => {
    test('wrapped numbers and dates in a narrow column count as one line for the row height', async () => {
        const sheets = parseXlsx(
            xlsxFixture({
                styles: styleSheet({
                    numFmts: { 164: 'yyyy-mm-dd' },
                    xfs: [WRAP, xf({ numFmt: 164 }, '<alignment wrapText="1"/>')],
                }),
                sheets: [
                    {
                        name: 'Wrap',
                        before: NARROW_COLUMN,
                        data: rowsXml([
                            ['A1', 282547512345.75, 1],
                            ['A2', { formula: '1/3', result: 0.333333333333333 }, 1],
                            ['A3', 45000, 2], // 2023-03-15
                            ['A4', 'wrapped text long enough to need lines', 1],
                        ]),
                    },
                ],
            }),
        );
        const { rows } = sheets[0];
        expect(lineAt(rows, 0)).toBeUndefined();
        expect(lineAt(rows, 1)).toBeUndefined();
        expect(lineAt(rows, 2)).toBeUndefined();
        expect(lineAt(rows, 3)?.size).toBeGreaterThan(100);
    });

    test('wrapped text sizes its row the same whether plain, rich, hyperlinked or a formula result', async () => {
        const text = 'wrapped text long enough to need lines';
        const bytes = xlsxFixture({
            styles: styleSheet({ xfs: [WRAP] }),
            parts: [linkRels(1, ['https://example.com'])],
            sheets: [
                {
                    name: 'Wrap',
                    before: NARROW_COLUMN,
                    data: rowsXml([
                        ['A1', text, 1],
                        [
                            'A2',
                            {
                                rich: '<r><t xml:space="preserve">wrapped text </t></r><r><t>long enough to need lines</t></r>',
                            },
                            1,
                        ],
                        ['A3', text, 1],
                        ['A4', { formula: 'LOWER(B4)', result: text }, 1],
                        ['A5', 'one\ntwo\nthree', 1],
                        ['A6', true, 1],
                    ]),
                    after: externalLinks(['A3']),
                },
            ],
        });
        // Width 4 is 28 px at Calibri's 7 px digit, 24 px of room for Inter 11 pt: broken between words and inside
        // the longer ones, the 38 characters take 16 of Google's 18 px lines and a pixel. TRUE never wraps, as a number
        // doesn't.
        expect(parseXlsx(bytes)[0].rows).toEqual([
            [[0, 3], { size: 289 }],
            [[4, 4], { size: 109 }],
        ]);
    });

    test('convert renders custom date number formats via numfmt, not literal format tokens', async () => {
        // Excel date formats use lowercase month tokens (m/mm/mmm) and "…" literal-text escapes.
        // The old hand-rolled formatter leaked both — e.g. d"-"m rendered as 15"-"m, mm/dd/yyyy as
        // 00/15/2024 (lowercase mm collided with minutes). Render through numfmt instead so the
        // import display matches what the engine shows live.
        // 2024-03-15 is Excel serial 45366.
        const sheets = parseXlsx(
            xlsxFixture({
                styles: styleSheet({
                    numFmts: { 164: 'd"-"m', 165: 'd"-"mmm', 166: 'mm/dd/yyyy' },
                    xfs: [xf({ numFmt: 164 }), xf({ numFmt: 165 }), xf({ numFmt: 166 })],
                }),
                sheets: [
                    {
                        name: 'Dates',
                        data: rowsXml([
                            ['A1', 45366, 1],
                            ['A2', 45366, 2],
                            ['A3', 45366, 3],
                        ]),
                    },
                ],
            }),
        );
        const byCoord = byCoordOf(sheets[0]);

        // Serial value is preserved; the stored format is canonicalised to the Google
        // month/minute convention at import — `m` after a day token is a MONTH, so it
        // uppercases to `M` (numfmt renders both identically, see import/sheets/styles.ts).
        expect(byCoord.get('0:0')?.v).toBe(45366);
        expect(byCoord.get('0:0')?.fa).toBe('d"-"M');

        expect(shown(byCoord.get('0:0'))).toBe('15-3');
        expect(shown(byCoord.get('1:0'))).toBe('15-Mar');
        expect(shown(byCoord.get('2:0'))).toBe('03/15/2024');
    });

    test('convert renders numeric display strings through numfmt, not raw floats', async () => {
        // A number's display string comes from the engine's numfmt, as a date's does, so a cell formatted as
        // "€"#,##0.00 shows the formatted value in the grid, not the raw float, before anyone touches it.
        // Built-in ids 3 (#,##0) and 10 (0.00%), then four custom formats.
        const sheets = parseXlsx(
            xlsxFixture({
                styles: styleSheet({
                    numFmts: {
                        164: '[$€]#,##0',
                        165: '0.0',
                        166: '"€"#,##0.00',
                        167: '_-"€" * #,##0.00_-;_-"€" * #,##0.00-;_-"€" * "-"??_-;_-@',
                    },
                    xfs: [3, 10, 164, 165, 166, 167].map((numFmt) => xf({ numFmt })),
                }),
                sheets: [
                    {
                        name: 'Numbers',
                        data: rowsXml([
                            ['A1', 14207.82, 1],
                            ['A2', 0.4072175408, 2],
                            ['A3', 90, 3],
                            ['A4', 1, 4],
                            ['A5', 495083.6, 5],
                            ['A6', 145.2, 6],
                            ['B1', 100.5], // General/missing format
                            ['B2', 0.1 + 0.2], // float noise General hides, as in Excel
                            ['C1', 'hello', 5], // a string cell with a currency numFmt stays the string
                            ['D1', { formula: 'A3*2', result: 90 }, 3],
                        ]),
                    },
                ],
            }),
        );
        const byCoord = byCoordOf(sheets[0]);

        // Raw value and format are preserved; only the cached display changes.
        expect(byCoord.get('0:0')?.v).toBe(14207.82);
        expect(byCoord.get('0:0')?.fa).toBe('#,##0');

        expect(shown(byCoord.get('0:0'))).toBe('14,208');
        expect(shown(byCoord.get('1:0'))).toBe('40.72%');
        expect(shown(byCoord.get('2:0'))).toBe('€90');
        expect(shown(byCoord.get('3:0'))).toBe('1.0');
        expect(shown(byCoord.get('4:0'))).toBe('€495,083.60');
        // numfmt expands the accounting format's `*` fill char to one padding space per side.
        expect(shown(byCoord.get('5:0'))).toBe(' € 145.20 ');

        expect(shown(byCoord.get('0:1'))).toBe('100.5');
        expect(byCoord.get('1:1')?.v).toBe(0.30000000000000004);
        expect(shown(byCoord.get('1:1'))).toBe('0.3');
        expect(shown(byCoord.get('0:2'))).toBe('hello');

        // The import computes the formula, rendered through the cell's mask.
        expect(formulaAt(sheets[0], 'D1')).toBe('=A3*2');
        expect(byCoord.get('0:3')?.v).toBe(180);
        expect(shown(byCoord.get('0:3'))).toBe('€180');
    });

    test('a malformed numFmt shows the number as General', async () => {
        const sheets = parseXlsx(
            xlsxFixture({
                styles: styleSheet({ numFmts: { 164: '#,##0;;;;;' }, xfs: [xf({ numFmt: 164 })] }),
                sheets: [{ name: 'Numbers', data: rowsXml([['A1', 1234.5, 1]]) }],
            }),
        );
        expect(shown(byCoordOf(sheets[0]).get('0:0'))).toBe('1234.5');
    });

    test("convert shows General numbers as Excel's default-width General", async () => {
        const values = [123456789012, 1234567.891234, 1.5e-10, 1e21, -0.1 - 0.2];
        const sheets = parseXlsx(
            xlsxFixture({
                sheets: [{ name: 'General', data: rowsXml(values.map((value, i) => [`A${i + 1}`, value])) }],
            }),
        );
        const byRow = new Map([...byCoordOf(sheets[0])].map(([key, cell]) => [Number(key.split(':')[0]), shown(cell)]));

        expect(values.map((_, i) => byRow.get(i))).toEqual(['1.23457E+11', '1234567.891', '1.5E-10', '1E+21', '-0.3']);
    });

    test("convert displays literal booleans in the engine's uppercase TRUE/FALSE", async () => {
        // Tick boxes read the display value to decide their state, so a literal boolean and a formula's agree.
        const sheets = parseXlsx(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Bools',
                        data: rowsXml([
                            ['A1', false],
                            ['A2', true],
                            ['B1', { formula: 'NOT(A1)', result: true }],
                        ]),
                    },
                ],
            }),
        );
        const byCoord = byCoordOf(sheets[0]);

        expect(shown(byCoord.get('0:0'))).toBe('FALSE');
        expect(byCoord.get('0:0')?.v).toBe(false);
        expect(shown(byCoord.get('1:0'))).toBe('TRUE');
        expect(shown(byCoord.get('0:1'))).toBe('TRUE');
    });

    test("a width counts the file's default font: Calibri's 7 px digit beside Calibri, Inter's digit beside Inter", async () => {
        // Excel's default column, 8.43 characters and the padding, stored as 9.140625.
        expect(lineAt(parseXlsx(widthOf(9.140625))[0].columns, 0)?.size).toBe(64);
        const inter = exportXlsx(bookOf({ columns: [[[0, 0], { size: 67 }]] }));
        expect(importedSheets(inter)[0].columns).toEqual([[[0, 0], { size: 67 }]]);
    });

    test('convert resolves theme colors from a theme part under any prefix, Transitional or Strict', async () => {
        const themed = (theme: string) =>
            xlsxFixture({
                theme,
                styles: styleSheet({
                    fonts: ['<font><color theme="4"/></font>', '<font><color theme="1"/></font>'],
                    fills: ['<fill><patternFill patternType="solid"><fgColor theme="0"/></patternFill></fill>'],
                    xfs: [xf({ font: 1 }), xf({ font: 2 }), xf({ fill: 2 })],
                }),
                sheets: [
                    {
                        name: 'Themed',
                        data: rowsXml([
                            ['A1', 'accent1', 1],
                            ['B1', 'dk1', 2],
                            ['C1', 'lt1', 3],
                        ]),
                    },
                ],
            });

        for (const [prefix, ns] of [
            ['dml', TRANSITIONAL.drawingml],
            ['', STRICT.drawingml],
        ]) {
            const sheets = parseXlsx(themed(themeXml(prefix, ns)));
            const byCoord = byCoordOf(sheets[0]);
            expect(byCoord.get('0:0')?.fc).toBe('#123456');
            expect(byCoord.get('0:1')?.fc).toBe('#101010');
            expect(byCoord.get('0:2')?.bg).toBe('#FAFAFA');
        }
    });

    test('convert imports the cells of a workbook whose theme part is malformed, without theme colors', async () => {
        const valid = themeXml('a', TRANSITIONAL.drawingml);

        for (const broken of [
            valid.slice(0, valid.indexOf('</a:clrScheme>')),
            valid.replace('<a:theme', '<!DOCTYPE a:theme [<!ENTITY x "y">]><a:theme'),
            valid.replace('<a:theme', '<b:theme').replace('</a:theme>', '</b:theme>'),
        ]) {
            const sheets = parseXlsx(
                xlsxFixture({
                    theme: broken,
                    styles: styleSheet({ fonts: ['<font><color theme="4"/></font>'], xfs: [xf({ font: 1 })] }),
                    sheets: [{ name: 'Themed', data: rowsXml([['A1', 'kept', 1]]) }],
                }),
            );
            const a1 = byCoordOf(sheets[0]).get('0:0');
            expect(a1?.v).toBe('kept');
            expect(a1?.fc).toBeUndefined();
        }
    });

    test('convert preserves text rotation and font family', async () => {
        // textRotation 0-90 counts up, 91-180 is 90 less down, and 255 is vertical.
        const sheets = parseXlsx(
            xlsxFixture({
                styles: styleSheet({
                    fonts: ['<font><sz val="11"/><name val="Georgia"/></font>'],
                    xfs: [
                        ...[45, 90, 135, 180, 255].map((rotation) => xf({}, `<alignment textRotation="${rotation}"/>`)),
                        xf({ font: 1 }),
                    ],
                }),
                sheets: [
                    {
                        name: 'Styled',
                        data: rowsXml([
                            ['A1', '45-up', 1],
                            ['A2', '90-up', 2],
                            ['A3', '45-down', 3],
                            ['A4', '90-down', 4],
                            ['A5', 'vertical', 5],
                            ['B1', 'georgia', 6],
                        ]),
                    },
                ],
            }),
        );
        const byCoord = byCoordOf(sheets[0]);
        expect(byCoord.get('0:0')?.rt).toBe(45);
        expect(byCoord.get('1:0')?.rt).toBe(90);
        expect(byCoord.get('2:0')?.rt).toBe(-45);
        expect(byCoord.get('3:0')?.rt).toBe(-90);
        expect(byCoord.get('4:0')?.rt).toBe('vertical');
        // Georgia is a serif font → mapped to the bundled Source Serif 4. See bundledFont
        // in packages/lib/src/constants/fonts.ts; only the four supported faces
        // ship as embedded webfonts, so unsupported families collapse to the closest one.
        expect(byCoord.get('0:1')?.ff).toBe('Source Serif 4');
    });

    test('convert maps common xlsx fonts into the four supported families', async () => {
        const sheets = parseXlsx(fontSheet(['Calibri', 'Times New Roman', 'Courier New', 'Wingdings', 'Inter']));
        const byCoord = byCoordOf(sheets[0]);
        expect(byCoord.get('0:0')?.ff).toBe('Inter');
        expect(byCoord.get('1:0')?.ff).toBe('Source Serif 4');
        expect(byCoord.get('2:0')?.ff).toBe('JetBrains Mono');
        // Unrecognized → no ff (falls back to body default, which is Inter).
        expect(byCoord.get('3:0')?.ff).toBeUndefined();
        expect(byCoord.get('4:0')?.ff).toBe('Inter');
    });

    test('convert maps each known font by its name, in any case and padding', async () => {
        const expected: [name: string, ff: string][] = [
            ['Inter', 'Inter'],
            ['Source Serif 4', 'Source Serif 4'],
            ['Source Serif Pro', 'Source Serif 4'],
            ['JetBrains Mono', 'JetBrains Mono'],
            ['Excalifont', 'Excalifont'],
            ...[
                'Calibri',
                'Calibri Light',
                'Arial',
                'Helvetica',
                'Helvetica Neue',
                'Verdana',
                'Tahoma',
                'Segoe UI',
                'Trebuchet MS',
            ].map((name): [string, string] => [name, 'Inter']),
            ...[
                'Times New Roman',
                'Times',
                'Georgia',
                'Cambria',
                'Garamond',
                'Book Antiqua',
                'Palatino',
                'Palatino Linotype',
            ].map((name): [string, string] => [name, 'Source Serif 4']),
            ...['Courier New', 'Courier', 'Consolas', 'Monaco', 'Lucida Console', 'Menlo'].map(
                (name): [string, string] => [name, 'JetBrains Mono'],
            ),
            ['Comic Sans MS', 'Excalifont'],
            ['Comic Sans', 'Excalifont'],
            ['  TIMES NEW ROMAN ', 'Source Serif 4'],
        ];
        const sheets = parseXlsx(fontSheet(expected.map(([name]) => name)));
        const ff = new Map(
            [...byCoordOf(sheets[0])]
                .filter(([key]) => key.endsWith(':0'))
                .map(([key, cell]) => [Number(key.split(':')[0]), cell.ff]),
        );
        expect(expected.map(([name], index) => [name, ff.get(index)])).toEqual(expected);
    });

    test('convert reads the shared font map', async () => {
        const sheets = parseXlsx(fontSheet(['Lora']));
        expect(byCoordOf(sheets[0]).get('0:0')?.ff).toBe('Source Serif 4');
    });

    test('convert keeps every sheet of a workbook, in order, with its own cells', async () => {
        const sheets = parseXlsx(
            xlsxFixture({
                sheets: [
                    { name: 'Sheet A', data: rowsXml([['A1', 'Alpha']]) },
                    { name: 'Sheet B', data: rowsXml([['A1', 'Beta']]) },
                    { name: 'Sheet C', data: rowsXml([['A1', 'Gamma']]) },
                ],
            }),
        );
        expect(sheets).toHaveLength(3);
        expect(sheets.map(({ fields }) => fields.name)).toEqual(['Sheet A', 'Sheet B', 'Sheet C']);
        const getVal = (sheet: ListedSheet) => cellAt(sheet, 'A1')?.v;
        expect(getVal(sheets[0])).toBe('Alpha');
        expect(getVal(sheets[1])).toBe('Beta');
        expect(getVal(sheets[2])).toBe('Gamma');
    });

    test('convert keeps the runs of a wrapped link cell whose text is rich text', async () => {
        // Google Sheets writes a link's text as rich text, not a plain string; wrapped, the cell keeps every run and
        // the line break in them.
        const sheets = parseXlsx(
            xlsxFixture({
                styles: styleSheet({ xfs: [WRAP] }),
                parts: [linkRels(1, ['https://example.com'])],
                sheets: [
                    {
                        name: 'Links',
                        data: rowsXml([
                            ['A1', { rich: '<r><t xml:space="preserve">GSV Assets\n</t></r><r><t>Canva</t></r>' }, 1],
                        ]),
                        after: externalLinks(['A1']),
                    },
                ],
            }),
        );
        expect(
            cellAt(sheets[0], 'A1')
                ?.s?.map((run) => run.v)
                .join(''),
        ).toBe('GSV Assets\nCanva');
    });

    test('convert maps frozen panes onto the frozen rows and columns', async () => {
        const frozen = (pane: string) =>
            `<sheetViews><sheetView workbookViewId="0"><pane ${pane} state="frozen"/></sheetView></sheetViews>`;
        const sheets = parseXlsx(
            xlsxFixture({
                sheets: [
                    {
                        name: 'RowOnly',
                        before: frozen('ySplit="1" topLeftCell="A2" activePane="bottomLeft"'),
                        data: rowsXml([['A1', 'header']]),
                    },
                    {
                        name: 'ColOnly',
                        before: frozen('xSplit="1" topLeftCell="B1" activePane="topRight"'),
                        data: rowsXml([['A1', 'label']]),
                    },
                    {
                        name: 'Both',
                        before: frozen('xSplit="3" ySplit="2" topLeftCell="D3" activePane="bottomRight"'),
                        data: rowsXml([['A1', 'corner']]),
                    },
                    { name: 'Plain', data: rowsXml([['A1', 'free']]) },
                ],
            }),
        );

        // Excel semantics: ySplit=N freezes the top N rows, xSplit=M the left M columns.
        expect(sheets.map(({ fields }) => [fields.frozenRows, fields.frozenColumns])).toEqual([
            [1, undefined],
            [undefined, 1],
            [2, 3],
            [undefined, undefined],
        ]);
    });

    test("convert imports the autofilter range as the sheet's filter", async () => {
        const sheets = parseXlsx(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Filtered',
                        data: rowsXml(
                            [
                                ['B2', 'Name'],
                                ['C2', 'Count'],
                                ['D2', 'Notes'],
                                ['B3', 'Apples'],
                                ['B4', 'Bananas'],
                            ],
                            // Excel autofilter sheets routinely also carry hidden rows (a previously
                            // applied criterion hides non-matching rows); both must import together.
                            { 4: 'hidden="1"' },
                        ),
                        after: '<autoFilter ref="B2:D10"/>',
                    },
                    { name: 'Plain', data: rowsXml([['A1', 'free']]) },
                ],
            }),
        );

        expect(sheets[0].records.filter).toEqual({ 'sheet-0': { rect: [1, 1, 9, 3] } });
        // No <filterColumn> criteria → no column records, as a fresh filter in the editor holds none.
        expect(sheets[0].records.filterColumn).toBeUndefined();
        expect(sheets[0].rows).toEqual([[[3, 3], { hidden: 1 }]]);
        expect(sheets[1].records.filter).toBeUndefined();
    });

    test('convert imports webpage and mailto hyperlinks with verbatim targets on their cells', async () => {
        const sheets = parseXlsx(
            xlsxFixture({
                parts: [linkRels(1, ['https://jira.example.com/browse/PLATFORMS-1452', 'mailto:erikjan@example.com'])],
                sheets: [
                    {
                        name: 'Links',
                        data: rowsXml([
                            ['B2', 'PLATFORMS-1452'],
                            ['B3', 'Erik-Jan ten Brinke'],
                            ['B4', 'no link'],
                        ]),
                        after: externalLinks(['B2', 'B3']),
                    },
                ],
            }),
        );

        // Targets import verbatim (incl. mailto:) — fidelity at import; scheme
        // safety is enforced at navigation time by the engine's allowlist.
        expect(linksOf(sheets[0])).toEqual({
            '1_1': { type: 'webpage', address: 'https://jira.example.com/browse/PLATFORMS-1452' },
            '2_1': { type: 'webpage', address: 'mailto:erikjan@example.com' },
        });
        const byCoord = byCoordOf(sheets[0]);
        // The cell keeps its display text and holds its link.
        expect(byCoord.get('1:1')?.v).toBe('PLATFORMS-1452');
        expect(shown(byCoord.get('1:1'))).toBe('PLATFORMS-1452');
        expect(byCoord.get('1:1')?.link).toEqual({
            type: 'webpage',
            address: 'https://jira.example.com/browse/PLATFORMS-1452',
        });
        expect(byCoord.get('2:1')?.link).toEqual({ type: 'webpage', address: 'mailto:erikjan@example.com' });
        expect(byCoord.get('3:1')?.link).toBeUndefined();
    });

    test('convert maps internal #location links onto range and sheet links by sheet id', async () => {
        // A {text, hyperlink: '#…'} cell as a library writes it: a location beside a rel, both to the #-prefixed target.
        const targets = ['#Sheet2!A3', '#Sheet2', "#'My Sheet'!B2", "#'My Sheet'"];
        const links = targets
            .map(
                (target, index) =>
                    `<hyperlink ref="A${index + 1}" r:id="rId${index + 1}" location="${escapeXml(target)}"/>`,
            )
            .join('');
        const sheets = parseXlsx(
            xlsxFixture({
                parts: [linkRels(1, targets)],
                sheets: [
                    {
                        name: 'Sheet1',
                        data: rowsXml(
                            ['cell link', 'sheet link', 'quoted cell link', 'quoted sheet link'].map((text, index) => [
                                `A${index + 1}`,
                                text,
                            ]),
                        ),
                        after: `<hyperlinks>${links}</hyperlinks>`,
                    },
                    { name: 'Sheet2' },
                    { name: 'My Sheet' },
                ],
            }),
        );

        expect(linksOf(sheets[0])).toEqual({
            '0_0': { type: 'range', ref: { sheet: sheets[1].id, rect: [2, 0, 2, 0] } },
            '1_0': { type: 'sheet', sheet: sheets[1].id },
            '2_0': { type: 'range', ref: { sheet: sheets[2].id, rect: [1, 1, 1, 1] } },
            '3_0': { type: 'sheet', sheet: sheets[2].id },
        });
    });

    test('convert imports Excel-authored location-form hyperlinks without rels', async () => {
        const location = (ref: string, target: string) => `<hyperlink ref="${ref}" location="${escapeXml(target)}"/>`;
        const buffer = xlsxFixture({
            parts: [linkRels(1, ['https://example.com'])],
            sheets: [
                {
                    name: 'Sheet1',
                    data: rowsXml([
                        ['A1', 'unquoted'],
                        ['A2', 'quoted'],
                        ['A3', 'range tail'],
                        ['A4', 'entities'],
                        ['B7', 'range ref'],
                        // A rel-based external link in the same sheet must keep importing unchanged.
                        ['A5', 'web'],
                    ]),
                    after: `<hyperlinks><hyperlink ref="A5" r:id="rId1"/>${[
                        location('A1', 'Sheet2!A1'),
                        location('A2', "'My Sheet'!B2"),
                        location('A3', "'My Sheet'!A1:B2"),
                        location('A4', "'A & B'!C3"),
                        // Range refs hang the link on the anchor cell.
                        location('B7:C8', 'Sheet2!D4'),
                    ].join('')}</hyperlinks>`,
                },
                { name: 'Sheet2' },
                { name: 'My Sheet' },
                { name: 'A & B' },
            ],
        });
        const sheets = parseXlsx(buffer);

        const range = (sheet: number, rect: [number, number, number, number]): CellLink => ({
            type: 'range',
            ref: { sheet: sheets[sheet].id, rect },
        });
        expect(linksOf(sheets[0])).toEqual({
            '0_0': range(1, [0, 0, 0, 0]),
            '1_0': range(2, [1, 1, 1, 1]),
            '2_0': range(2, [0, 0, 1, 1]),
            '3_0': range(3, [2, 2, 2, 2]),
            '4_0': { type: 'webpage', address: 'https://example.com' },
            '6_1': range(1, [3, 3, 3, 3]),
        });
        const byCoord = byCoordOf(sheets[0]);
        expect(byCoord.get('0:0')?.link).toEqual(range(1, [0, 0, 0, 0]));
        expect(byCoord.get('2:0')?.v).toBe('range tail');
        expect(byCoord.get('6:1')?.link).toEqual(range(1, [3, 3, 3, 3]));
    });

    test('convert reads a prefixed hyperlinks block and decodes the references in its locations', async () => {
        const buffer = xlsxFixture({
            sheets: [
                {
                    name: 'Sheet1',
                    data: rowsXml([['A1', 'link']]),
                    after: `<x:hyperlinks xmlns:x="${TRANSITIONAL.spreadsheetml}"><x:hyperlink ref="A1" location="&apos;Q1 &#x2013; &quot;A&quot; &amp; B&apos;!C3"/></x:hyperlinks>`,
                },
                { name: 'Q1 – "A" & B' },
            ],
        });
        const sheets = parseXlsx(buffer);

        expect(sheets[1].fields.name).toBe('Q1 – "A" & B');
        expect(linksOf(sheets[0])).toEqual({
            '0_0': { type: 'range', ref: { sheet: sheets[1].id, rect: [2, 2, 2, 2] } },
        });
    });

    test('location hyperlinks follow the workbook, its rels and the sheets by namespace, not by prefix', async () => {
        for (const [prefixes, ns] of [
            [{ sml: 'x:', r: 'rel', pr: 'pr:' }, TRANSITIONAL],
            [{ sml: '', r: 'r', pr: '' }, STRICT],
        ] as const) {
            const { sml, r, pr } = prefixes;
            const smlns = sml ? `xmlns:${sml.slice(0, -1)}` : 'xmlns';
            const prns = pr ? `xmlns:${pr.slice(0, -1)}` : 'xmlns';
            const worksheet = `${ns.relationships}/worksheet`;
            // The decoy's `r:id` binds `r` to another namespace, so it names no relationship.
            const files = [
                {
                    name: 'xl/workbook.xml',
                    data: `<${sml}workbook ${smlns}="${ns.spreadsheetml}" xmlns:${r}="${ns.relationships}"><${sml}sheets><${sml}sheet name="Q1 &#x2013; &quot;A&quot; &amp; B" sheetId="1" ${r}:id="rId1"/><${sml}sheet xmlns:r="urn:decoy" name="Decoy" sheetId="2" r:id="rId2"/></${sml}sheets></${sml}workbook>`,
                },
                {
                    name: 'xl/_rels/workbook.xml.rels',
                    data: `<${pr}Relationships ${prns}="${PACKAGE_RELATIONSHIPS}"><${pr}Relationship Id="rId1" Type="${worksheet}" Target="worksheets/sheet1.xml"/><${pr}Relationship Id="rId2" Type="${worksheet}" Target="worksheets/sheet2.xml"/></${pr}Relationships>`,
                },
                ...['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml'].map((name) => ({
                    name,
                    data: `<${sml}worksheet ${smlns}="${ns.spreadsheetml}"><${sml}sheetData/><${sml}hyperlinks><${sml}hyperlink ref="B2:C3" location="D4"/></${sml}hyperlinks></${sml}worksheet>`,
                })),
            ];

            const sheets = importedSheets(writeZip(files));
            expect(sheets.map((sheet) => ({ name: sheet.fields.name, links: linksOf(sheet) }))).toEqual([
                {
                    name: 'Q1 – "A" & B',
                    links: { '1_1': { type: 'range', ref: { sheet: 'sheet-0', rect: [3, 3, 3, 3] } } },
                },
            ]);
        }
    });

    test('location hyperlinks keep all of the 66,530 Excel allows a sheet', async () => {
        const entries = Array.from(
            { length: 66_530 },
            (_, i) =>
                `<hyperlink ref="A${i + 1}" location="'Sheet 2'!B${i + 1}" display="Row ${i + 1} of the second sheet, column B" tooltip="Open the second sheet"/>`,
        ).join('');
        const bytes = xlsxFixture({
            sheets: [
                { name: 'Sheet1', data: rowsXml([['A1', 'link']]), after: `<hyperlinks>${entries}</hyperlinks>` },
                { name: 'Sheet 2' },
            ],
        });

        const links = linksOf(importedSheets(bytes)[0]);
        expect(Object.keys(links)).toHaveLength(66_530);
        expect(links['66529_0']).toEqual({ type: 'range', ref: { sheet: 'sheet-1', rect: [66529, 1, 66529, 1] } });
    });

    test('a hyperlinks opener in a comment before the sheet data leaves the real block to be read', async () => {
        const bytes = xlsxFixture({
            sheets: [
                {
                    name: 'Sheet1',
                    before: '<!-- <hyperlinks> -->',
                    data: rowsXml([['A1', 'link']]),
                    after: '<hyperlinks><hyperlink ref="A1" location="Sheet1!B2"/></hyperlinks>',
                },
            ],
        });

        expect(linksOf(importedSheets(bytes)[0])).toEqual({
            '0_0': { type: 'range', ref: { sheet: 'sheet-0', rect: [1, 1, 1, 1] } },
        });
    });

    // A DOCTYPE is refused in every part.
    test('convert refuses a sheet whose part holds a DOCTYPE', async () => {
        const xml = sheetXml({ data: rowsXml([['A1', 'kept']]) }).replace(
            '<worksheet',
            '<!DOCTYPE worksheet><worksheet',
        );
        expect(() => importedSheets(xlsxFixture({ sheets: [{ name: 'Sheet1', xml }] }))).toThrow(
            'Not a valid xlsx file',
        );
    });

    test('convert imports hyperlinks on rich-text cells, the text in their runs', async () => {
        // Benchmark shape (e.g. Project Checklist E9): the link cell's .text is a
        // CellRichTextValue, not a string.
        const sheets = parseXlsx(
            xlsxFixture({
                parts: [linkRels(1, ['https://example.com/assets'])],
                sheets: [
                    {
                        name: 'Links',
                        data: rowsXml([
                            ['E9', { rich: '<r><t xml:space="preserve">GSV Assets </t></r><r><t>Canva</t></r>' }],
                        ]),
                        after: externalLinks(['E9']),
                    },
                ],
            }),
        );

        expect(linksOf(sheets[0])).toEqual({
            '8_4': { type: 'webpage', address: 'https://example.com/assets' },
        });
        const e9 = cellAt(sheets[0], 'E9');
        expect(e9?.s?.map((run) => run.v).join('')).toBe('GSV Assets Canva');
        expect(e9?.link).toEqual({ type: 'webpage', address: 'https://example.com/assets' });
    });

    test('convert puts no link on a cell of a sheet without links and skips blank targets', async () => {
        // A whitespace-only target; a webpage entry pointing at ' ' would be navigation garbage.
        const sheets = parseXlsx(
            xlsxFixture({
                parts: [linkRels(1, [' '])],
                sheets: [
                    {
                        name: 'Plain',
                        data: rowsXml([
                            ['A1', 'text'],
                            ['A2', 'blank target'],
                        ]),
                        after: externalLinks(['A2']),
                    },
                ],
            }),
        );

        expect(linksOf(sheets[0])).toEqual({});
        const byCoord = byCoordOf(sheets[0]);
        expect(byCoord.get('1:0')?.v).toBe('blank target');
        expect(byCoord.get('1:0')?.link).toBeUndefined();
    });
});

describe('the reader resource guards', () => {
    // openZip refuses both before the reader parses anything: the declared total past the cap, with nothing inflated,
    // and an entry inflating past the size it declares.
    test.each([
        ['declaring more than the cap', buildDeclaredSizeBombZip('xl/worksheets/sheet1.xml', 201 * 1024 * 1024), 413],
        [
            'holding an entry that lies small',
            build([{ ...deflated('xl/worksheets/sheet1.xml', '<row/>'.repeat(100_000)), size: 64 }]),
            400,
        ],
    ])('rejects an xlsx %s', (_name, bytes, status) => {
        expect(() => importedSheets(bytes)).toThrow(
            expect.objectContaining({
                status,
                message: status === 413 ? 'This spreadsheet is too large to import' : 'Not a valid xlsx file',
            }),
        );
    });

    // JSZip names an entry by its Info-ZIP Unicode Path extra (0x7075), which openZip ignores: an entry openZip reads
    // as decoy.xml is a second sheet1.xml to JSZip, and the later one wins. The reader reads only what openZip names.
    test('the reader reads the entries openZip names, not another reading of the upload', async () => {
        const zip = openZip(xlsxFixture({ sheets: [{ name: 'S', data: rowsXml([['A1', 1]]) }] }));
        const parts = zip.names().map((name) => deflated(name, zip.read(name) ?? ''));
        const sheet = new TextDecoder().decode(zip.read('xl/worksheets/sheet1.xml'));
        const decoyName = 'xl/worksheets/decoy.xml';
        const unicodePath = new TextEncoder().encode('xl/worksheets/sheet1.xml');
        const extra = new Uint8Array(9 + unicodePath.length);
        const view = new DataView(extra.buffer);
        view.setUint16(0, 0x7075, true);
        view.setUint16(2, 5 + unicodePath.length, true);
        view.setUint8(4, 1);
        view.setUint32(5, Bun.hash.crc32(decoyName), true);
        extra.set(unicodePath, 9);
        const bytes = build([...parts, { ...deflated(decoyName, sheet.replace('<v>1</v>', '<v>2</v>')), extra }]);

        const jszip = await JSZip.loadAsync(bytes);
        expect(await jszip.file('xl/worksheets/sheet1.xml')?.async('string')).toContain('<v>2</v>');

        expect(cellAt(importedSheets(bytes)[0], 'A1')?.v).toBe(1);
    });
});

// A cell format's number format, as the styles reader writes it.
function faOf(numFmt: string): string {
    const styles = parseOoxml(
        `<styleSheet xmlns="${SML}"><numFmts><numFmt numFmtId="164" formatCode="${escapeXml(numFmt)}"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs></styleSheet>`,
    );
    return readLooks(styles ?? undefined, [])[1].attrs.fa ?? '';
}

describe("a number format's month and minute (Excel m/M → the Google convention)", () => {
    test('a month run adjacent to day/year uppercases (the headline bug)', () => {
        expect(faOf('dd/mm/yyyy')).toBe('dd/MM/yyyy');
        expect(faOf('m/d/yyyy')).toBe('M/d/yyyy');
        expect(faOf('mm/yyyy')).toBe('MM/yyyy');
    });

    test('a minute run adjacent to hours or seconds lowercases; hour/second case stays untouched', () => {
        expect(faOf('hh:mm:ss')).toBe('hh:mm:ss');
        // Mirror bug: uppercase MM in a time position must become lowercase minutes.
        expect(faOf('HH:MM:SS')).toBe('HH:mm:SS');
        // A following seconds token resolves the deferred month back to a minute.
        expect(faOf('mm:ss')).toBe('mm:ss');
    });

    test('month and minute in the same string are classified independently', () => {
        expect(faOf('yyyy-mm-dd hh:mm')).toBe('yyyy-MM-dd hh:mm');
        expect(faOf('yyyy-mm-dd hh:mm:ss')).toBe('yyyy-MM-dd hh:mm:ss');
    });

    test('month-name runs (mmm/mmmm/mmmmm) uppercase to the Google month tokens', () => {
        expect(faOf('d-mmm-yyyy')).toBe('d-MMM-yyyy');
        expect(faOf('d"-"mmm')).toBe('d"-"MMM');
        expect(faOf('mmmm')).toBe('MMMM');
        expect(faOf('mmmmm')).toBe('MMMMM');
    });

    test('elapsed-minute bracket form is always minute (lowercased); other brackets are untouched', () => {
        expect(faOf('[mm]:ss')).toBe('[mm]:ss');
        expect(faOf('[MM]:ss')).toBe('[mm]:ss');
        // Elapsed hours before a minute run: mm follows [h] → minute.
        expect(faOf('[h]:mm:ss')).toBe('[h]:mm:ss');
        // A color bracket carries an M but is not a token — leave it alone.
        expect(faOf('[Red]mm/yyyy')).toBe('[Red]MM/yyyy');
    });

    test('quoted literals, escapes and AM/PM markers are never treated as month/minute tokens', () => {
        expect(faOf('"mm" mm/yyyy')).toBe('"mm" MM/yyyy');
        expect(faOf('h:mm AM/PM')).toBe('h:mm AM/PM');
        expect(faOf('h:mm am/pm')).toBe('h:mm am/pm');
        // Escaped m stays a literal; the real token still uppercases.
        expect(faOf('\\m mm/yyyy')).toBe('\\m MM/yyyy');
    });

    test('each section of a multi-section format is classified on its own', () => {
        expect(faOf('dd/mm/yyyy;hh:mm:ss')).toBe('dd/MM/yyyy;hh:mm:ss');
        expect(faOf('mm/dd/yyyy;@')).toBe('MM/dd/yyyy;@');
    });

    test('non-date formats are returned unchanged', () => {
        expect(faOf('#,##0.00')).toBe('#,##0.00');
        expect(faOf('0.00E+00')).toBe('0.00E+00');
        expect(faOf('"€"#,##0.00')).toBe('"€"#,##0.00');
    });

    test('re-casing never changes what numfmt renders (the renderer is case-invariant)', () => {
        // Tue 2024-03-15 13:30:45 as an Excel serial.
        const serial = 45366.56302083333;
        for (const fmt of ['dd/mm/yyyy', 'HH:MM:SS', 'yyyy-mm-dd hh:mm', 'd"-"mmm', '[MM]:ss', 'mm:ss']) {
            expect(numberDisplay(serial, faOf(fmt))).toBe(numberDisplay(serial, fmt));
        }
    });
});
