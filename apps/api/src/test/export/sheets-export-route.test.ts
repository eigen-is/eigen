import { beforeAll, describe, expect, test } from 'bun:test';
import type { DrivePath } from '@workspace/lib/types/drive';
import type * as Y from 'yjs';
import { EXPORT_CSP } from '../../lib/export/sanitize';
import { getHome } from '../../lib/home/get-home';
import { readOds } from '../../lib/import/sheets/ods/from-ods';
import { readXlsx } from '../../lib/import/sheets/xlsx/from-xlsx';
import { buildGoldenOps, buildGoldenSheets, GOLDEN_ROW1_TOTAL, seedSheetsDoc } from '../fixtures/heavy-sheets';
import { cellAt, formulaAt, importedSheets } from '../fixtures/imported-sheets';
import { warmWeasyPrint, weasyPrintPython } from '../pdf-test-helpers';
import type { TestContext } from '../setup';
import { driveGet, drivePost, exportRequest, getTestContext } from '../setup';

// Response contract of GET /drive/:ownerId/:mountId/file/:pathId/export/:format for
// eigensheets: content types, filenames, Content-Disposition, and error statuses.
// Pinned here so moving the transforms into the document-transform Worker cannot
// change what the route hands back.

const mountId = 'default';
let ctx: TestContext;
let sheetsPath: DrivePath;

beforeAll(async () => {
    ctx = await getTestContext();
    const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
    sheetsPath = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${root.id}/create/sheets`,
        { fileName: 'Export Contract' },
    );
    const home = await getHome(ctx.alice.user.id);
    const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
    seedSheetsDoc(collab.doc, buildGoldenSheets(), buildGoldenOps());
});

async function sheetsFile(fileName: string, seed: (doc: Y.Doc) => void): Promise<DrivePath> {
    const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
    const path = await drivePost<DrivePath>(
        ctx.alice.user.sessionToken,
        ctx.alice.user.id,
        mountId,
        `folder/${root.id}/create/sheets`,
        { fileName },
    );
    const home = await getHome(ctx.alice.user.id);
    seed((await home.drive.getCollabDocument(mountId, path.id)).doc);
    return path;
}

describe('Sheets export route — response contract', () => {
    test('html export serves a standalone document as an attachment', async () => {
        const res = await exportRequest(ctx.alice.user, mountId, sheetsPath.id, 'html');
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
        expect(res.headers.get('content-disposition')).toBe('attachment; filename="Export Contract.html"');
        expect(res.headers.get('content-security-policy')).toBe(EXPORT_CSP);

        const html = await res.text();
        expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
        expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">`);
        expect(html).toContain('<title>Export Contract</title>');
        // Full workbook, not the budgeted preview: every sheet renders, computed
        // formulas included, and hostile fixture content stays sanitized.
        expect(html).toContain('Region 1');
        expect(html).toContain(`>${GOLDEN_ROW1_TOTAL}</td>`);
        expect(html).toContain('SHEET2-ONLY-CONTENT');
        expect(html).not.toMatch(/<script/i);
    });

    test.each([
        ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', readXlsx],
        ['ods', 'application/vnd.oasis.opendocument.spreadsheet', readOds],
    ])('%s export serves a workbook with its own content type', async (format, type, read) => {
        const res = await exportRequest(ctx.alice.user, mountId, sheetsPath.id, format);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe(type);
        expect(res.headers.get('content-disposition')).toBe(`attachment; filename="Export Contract.${format}"`);

        const buffer = Buffer.from(await res.arrayBuffer());
        expect(buffer.subarray(0, 2).toString()).toBe('PK');
        const sheets = importedSheets(buffer, read);
        expect(sheets.map(({ fields }) => fields.name)).toEqual(['Dashboard', 'Data', 'Empty']);
        expect(cellAt(sheets[0], 'A2')?.v).toBe('Region 1');
        expect(cellAt(sheets[0], 'B2')?.v).toBe(48);
        // The server-side recalc ran before the workbook was built.
        expect(formulaAt(sheets[0], 'F2')).toBe('=SUM(B2:E2)');
        expect(cellAt(sheets[0], 'F2')?.v).toBe(GOLDEN_ROW1_TOTAL);
    });

    test('an unsupported format is rejected with 400', async () => {
        const res = await exportRequest(ctx.alice.user, mountId, sheetsPath.id, 'docx');
        expect(res.status).toBe(400);
        expect(await res.text()).toContain('not supported');
    });
});

// A workbook no book loads from is refused with the reason, on every format: an old v2 snapshot, which no reader opens
// any more, and a snapshot that is no workbook at all.
describe('Sheets export route — a workbook the book cannot open', () => {
    const REFUSAL = 'This workbook does not open (unreadable) and cannot be exported';

    test.each(['html', 'xlsx', 'ods'])('refuses the %s export of an old v2 snapshot with 409', async (format) => {
        const old = await sheetsFile(`Old Snapshot ${format}`, (doc) =>
            doc.getMap('state').set('snapshot', '{"version":2,"computed":true,"sheets":[]}'),
        );
        const res = await exportRequest(ctx.alice.user, mountId, old.id, format);
        expect(res.status).toBe(409);
        expect(await res.text()).toBe(REFUSAL);
    });

    test('refuses a snapshot that is no workbook as it refuses an old one', async () => {
        const corrupt = await sheetsFile('Corrupt', (doc) => doc.getMap('state').set('snapshot', '{"f":"no format"}'));
        const res = await exportRequest(ctx.alice.user, mountId, corrupt.id, 'html');
        expect(res.status).toBe(409);
        expect(await res.text()).toBe(REFUSAL);
    });
});

const suite = weasyPrintPython ? describe : describe.skip;

suite('Sheets export route — PDF (WeasyPrint end-to-end)', () => {
    beforeAll(async () => {
        await warmWeasyPrint();
    });

    test('pdf export serves a rendered PDF as an attachment', async () => {
        const res = await exportRequest(ctx.alice.user, mountId, sheetsPath.id, 'pdf');
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/pdf');
        expect(res.headers.get('content-disposition')).toBe('attachment; filename="Export Contract.pdf"');
        const pdf = Buffer.from(await res.arrayBuffer());
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    });
});
