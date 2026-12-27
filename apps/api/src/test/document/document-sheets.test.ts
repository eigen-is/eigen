import { beforeAll, describe, expect, test } from 'bun:test';
import { readSheetsSnapshotJson } from '@workspace/lib/sheets';
import { decodeBook } from '@workspace/lib/sheets/book-codec';
import { listedBook } from '@workspace/lib/test/sheet-runs';
import type { DrivePath } from '@workspace/lib/types/drive';
import { getHome } from '../../lib/home/get-home';
import { importIntoDocument } from '../../lib/import/import-document';
import { readPersistedDoc } from '../fixtures/transform-results';
import { rowsXml, xlsxFixture } from '../fixtures/xlsx';
import type { TestContext } from '../setup';
import { driveGet, drivePost, getTestContext } from '../setup';

describe('document/sheets', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;
    });

    test('xlsx import e2e: formula-only cells are computed once at the import, a clock cell at its time', async () => {
        // A generator writes formula-only cells (no cached result). Driven through the real import seam
        // (importIntoDocument, the same call the drive route's /import makes).
        const buffer = Buffer.from(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Sheet1',
                        data: rowsXml([
                            ['A1', 10],
                            ['A2', 32],
                            ['B1', { formula: 'A1+A2' }],
                            ['B2', { formula: 'SUM(A1:A2)*2' }],
                            ['C1', { formula: 'NOW()' }],
                        ]),
                    },
                ],
            }),
        );

        const sheetsPath = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/sheets`,
            { fileName: 'recalc-import-e2e' },
        );

        const home = await getHome(ctx.alice.user.id);
        const { mount, path } = await home.drive.resolveFile(mountId, sheetsPath.id);
        const before = (Date.now() - Date.UTC(1899, 11, 30)) / 86_400_000;
        await importIntoDocument(home.drive, path, buffer, 'xlsx', { mode: 'replace' }, home.user, 'foreground');

        const book = decodeBook(readSheetsSnapshotJson(await readPersistedDoc(mount, path)) ?? '');
        expect(book?.computed).toBe(true);
        const cells = new Map(
            book && listedBook(book).sheets[0].cells.map(([row, column, cell]) => [`${row}_${column}`, cell]),
        );
        expect(cells.get('0_1')).toEqual({ f: '=RC[-1]+R[1]C[-1]', v: 42 });
        expect(cells.get('1_1')).toEqual({ f: '=SUM(R[-1]C[-1]:RC[-1])*2', v: 84 });
        const now = cells.get('0_2')?.v;
        expect(cells.get('0_2')?.f).toBe('=NOW()');
        expect(typeof now === 'number' && now >= before && now < before + 1).toBe(true);
    });
});
