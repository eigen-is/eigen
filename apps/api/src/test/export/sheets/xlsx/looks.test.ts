import { describe, expect, test } from 'bun:test';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import { engineBook } from '@workspace/sheet/engine';
import { readBook } from '../../../../lib/document/sheets';
import { renderEigensheetsExport } from '../../../../lib/export/sheets/transform';
import { lookLayout } from '../../../../lib/export/sheets/xlsx/looks';
import { cellAt, importedSheets, lookAt } from '../../../fixtures/imported-sheets';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../../../fixtures/sheets-book';
import { excelLooks, exportXlsx, writtenSheet } from '../../../fixtures/xlsx';

const LAST_ROW = 1_048_575;
const LAST_COLUMN = 16_383;
const red = { bg: '#FF0000' };

// Every corner, edge and middle of the grid and of the look's rectangle reads back as the book has it: the look's
// format inside, the default outside.
function readsBack(spec: SheetSpec, [top, left, bottom, right]: readonly number[]) {
    const book = bookOf(spec);
    const reader = excelLooks(writtenSheet(exportXlsx(book)));
    const sheet = book.sheets()[0];
    const rows = [0, 1, top, bottom, Math.floor((top + bottom) / 2), bottom + 1, LAST_ROW - 1, LAST_ROW];
    const columns = [0, 1, left, right, Math.floor((left + right) / 2), right + 1, LAST_COLUMN - 1, LAST_COLUMN];
    for (const r of rows.filter((row) => row <= LAST_ROW)) {
        for (const c of columns.filter((column) => column <= LAST_COLUMN)) {
            const styled = Object.keys(sheet.look(r, c)).length > 0;
            expect({ r, c, styled: reader.xfAt(r, c) !== 0 }).toEqual({ r, c, styled });
        }
    }
    return reader;
}

describe('a look over whole rows or columns', () => {
    test('a whole column is its <col> style, with no cell written for it', () => {
        const reader = readsBack({ looks: [['B1:C1048576', red]] }, [0, 1, LAST_ROW, 2]);
        expect(reader).toMatchObject({ rows: 0, cells: 0 });
    });

    test('a whole row is its <row> style, with no cell written for it', () => {
        const reader = readsBack({ looks: [['A5:XFD5', red]] }, [4, 0, 4, LAST_COLUMN]);
        expect(reader).toMatchObject({ rows: 1, cells: 0 });
    });

    test("all rows but the last are the columns' style, and the last row a plain one", () => {
        const reader = readsBack({ looks: [['A1:XFD1048575', red]] }, [0, 0, LAST_ROW - 1, LAST_COLUMN]);
        expect(reader).toMatchObject({ rows: 1, cells: 0 });
    });

    test('all columns but the last are their own style, the last none', () => {
        const reader = readsBack({ looks: [['A1:XFC1048576', red]] }, [0, 0, LAST_ROW, LAST_COLUMN - 1]);
        expect(reader).toMatchObject({ rows: 0, cells: 0 });
    });

    test('nine columns down all rows but the last write one plain row', () => {
        const reader = readsBack({ looks: [['A1:I1048575', red]] }, [0, 0, LAST_ROW - 1, 8]);
        expect(reader).toMatchObject({ rows: 1, cells: 0 });
    });

    test('a styled row with one cell of its own writes that cell alone', () => {
        const xml = writtenSheet(
            exportXlsx(
                bookOf({
                    looks: [
                        ['A1:XFD1', { bl: 1 }],
                        ['C1', red],
                    ],
                }),
            ),
        );
        expect(xml).toContain('<row r="1" s="1" customFormat="1"><c r="C1" s="2"/></row>');
    });

    test('a value in a styled column carries its style, and a plain gap is a plain row', () => {
        const xml = writtenSheet(exportXlsx(bookOf({ looks: [['A1:A1048576', red]], cells: { A3: 'x' } })));
        expect(xml).toContain('<col min="1" max="1" width="11.109375" style="1"/>');
        expect(xml).toContain('<sheetData><row r="3"><c r="A3" s="1" t="s"><v>0</v></c></row></sheetData>');
        const gap = writtenSheet(
            exportXlsx(
                bookOf({
                    looks: [
                        ['A1', red],
                        ['A3:A1048576', red],
                    ],
                }),
            ),
        );
        expect(gap).toContain('<sheetData><row r="2" s="0" customFormat="1"></row></sheetData>');
    });

    test('a single look writes its cell alone, its column and row unstyled', () => {
        const xml = writtenSheet(exportXlsx(bookOf({ looks: [['B2', red]] })));
        expect(xml).not.toContain('<cols>');
        expect(xml).toContain('<sheetData><row r="2"><c r="B2" s="1"/></row></sheetData>');
        expect(xml).toContain('<dimension ref="B2"/>');
    });

    test('a styled column keeps its width and hidden flag, split where either changes', () => {
        const xml = writtenSheet(
            exportXlsx(bookOf({ looks: [['A1:C1048576', red]], columns: [[[1, 3], { size: 90, hidden: 1 }]] })),
        );
        expect(xml).toContain(
            [
                '<cols>',
                '<col min="1" max="1" width="11.109375" style="1"/>',
                '<col min="2" max="3" width="10" customWidth="1" style="1" hidden="1"/>',
                '<col min="4" max="4" width="10" customWidth="1" hidden="1"/>',
                '</cols>',
            ].join(''),
        );
    });

    // A row style only where it leaves fewer cells than none would, and between two looks over as many columns, the
    // leftmost.
    test('a row half one look writes its cells; a row half one look and half another takes the left as its style', () => {
        const half = writtenSheet(exportXlsx(bookOf({ looks: [['A5:LCB5', red]] })));
        expect(half).not.toContain('customFormat');
        expect(excelLooks(half)).toMatchObject({ rows: 1, cells: 8_192 });
        const halves = writtenSheet(
            exportXlsx(
                bookOf({
                    looks: [
                        ['A5:LCB5', red],
                        ['LCC5:XFD5', { bg: '#0000FF' }],
                    ],
                }),
            ),
        );
        expect(halves).toContain('<row r="5" s="1" customFormat="1"><c r="LCC5" s="2"/>');
        expect(excelLooks(halves)).toMatchObject({ rows: 1, cells: 8_192 });
    });

    // Excel's precedence: a cell's own style, then its row's, then its column's. A cell is written where its look is
    // neither, such as a column's look a later whole-row look didn't cover.
    test('whole rows over styled columns write a cell only where a column look stays on top', () => {
        const blue = { bg: '#0000FF' };
        const book = bookOf({
            cells: { A1: 'x', B2: 2, D4: 'own', F9: 9 },
            looks: [
                ['B1:C1048576', red],
                ['A4:XFD5', blue],
                ['D4', { bg: '#00FF00' }],
                ['F1:F1048576', { bl: 1 }],
            ],
        });
        const reader = excelLooks(writtenSheet(exportXlsx(book)));
        expect(reader).toMatchObject({ rows: 5, cells: 6 });
        const sheet = book.sheets()[0];
        const xfs = new Map<string, number>();
        for (const r of [0, 1, 3, 4, 5, 8, LAST_ROW]) {
            for (const c of [0, 1, 2, 3, 5, 6, LAST_COLUMN]) {
                const look = JSON.stringify(sheet.look(r, c));
                const xf = xfs.get(look) ?? reader.xfAt(r, c);
                xfs.set(look, xf);
                expect({ r, c, xf: reader.xfAt(r, c) }).toEqual({ r, c, xf });
            }
        }
        expect(new Set(xfs.values()).size).toBe(xfs.size);
    });

    // ECMA reads a cell without `s` as style 0 and LibreOffice and our import as its row's or column's style, so a
    // plain cell under a styled row or column carries s="0" and every reader agrees.
    test('a plain cell in a styled row or column reads back plain, a value and an empty one alike', () => {
        const blue = { bg: '#0000FF' };
        const book = bookOf({
            cells: { B3: 'x', C7: 7 },
            looks: [
                ['A3', blue],
                ['C3:E3', blue],
                ['G3:XFD3', blue],
                ['C1:D2', red],
                ['C4:D6', red],
                ['D7', red],
                ['C8:D8', red],
                ['C9', red],
                ['C10:D1048576', red],
            ],
        });
        const xml = writtenSheet(exportXlsx(book));
        expect(xml).toContain(
            '<row r="3" s="2" customFormat="1"><c r="B3" s="0" t="s"><v>0</v></c><c r="F3" s="0"/></row>',
        );
        expect(xml).toContain('<row r="7"><c r="C7" s="0"><v>7</v></c></row><row r="9"><c r="D9" s="0"/></row>');
        const [sheet] = importedSheets(exportXlsx(book));
        for (const ref of ['B3', 'F3', 'C7', 'D9'])
            expect({ ref, look: lookAt(sheet, ref) }).toEqual({ ref, look: {} });
        expect(lookAt(sheet, 'A3')).toMatchObject(blue);
        expect(lookAt(sheet, 'D3')).toMatchObject(blue);
        expect(lookAt(sheet, 'C8')).toMatchObject(red);
        expect(lookAt(sheet, 'D7')).toMatchObject(red);
        expect([cellAt(sheet, 'B3')?.v, cellAt(sheet, 'C7')?.v]).toEqual(['x', 7]);
    });

    // One format op over all the grid but its last row and column, a doc of a few hundred bytes, once filled memory.
    test("a forged doc's look over the whole grid writes a column style and a plain row, through the reader", async () => {
        const doc = sheetsDocOf([{ cells: { A1: 'x' } }], {
            batches: [[{ kind: 'format', sheet: 's1', ranges: [[0, 0, LAST_ROW - 1, LAST_COLUMN - 1]], set: red }]],
        });
        const { data } = await renderEigensheetsExport(doc, 'xlsx', 'Book', async () => []);
        const xml = writtenSheet(new Uint8Array(data));
        const reader = excelLooks(xml);
        expect(reader).toMatchObject({ rows: 2, cells: 1 });
        const workbook = readBook(doc);
        if (typeof workbook === 'string') throw new Error(workbook);
        const sheet = engineBook(workbook).sheets()[0];
        for (const [r, c] of [
            [0, 0],
            [LAST_ROW - 1, LAST_COLUMN - 1],
            [LAST_ROW, 0],
            [0, LAST_COLUMN],
            [LAST_ROW, LAST_COLUMN],
        ]) {
            expect(reader.xfAt(r, c) !== 0).toBe(Object.keys(sheet.look(r, c)).length > 0);
        }
        expect(data.byteLength).toBeLessThan(10_000);
    });
});

describe("the layout's work", () => {
    // Every step of the layout's bookkeeping is a Map or Set operation, so their count bounds its work without a
    // clock. A diagonal of single cells is one column band and one exception per cell.
    test('grows with the exceptions, not with the exceptions times the column bands', () => {
        const n = 2_048;
        const diagonal = Array.from({ length: n }, (_, i) => [`${columnIndexToLabel(i)}${i + 1}`, red] as const);
        const sheet = bookOf({ looks: diagonal }).sheets()[0];
        const { get, set } = Map.prototype;
        const { add, delete: remove } = Set.prototype;
        let steps = 0;
        Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
            steps += 1;
            return get.call(this, key);
        };
        Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
            steps += 1;
            return set.call(this, key, value);
        };
        Set.prototype.add = function (this: Set<unknown>, value: unknown) {
            steps += 1;
            return add.call(this, value);
        };
        Set.prototype.delete = function (this: Set<unknown>, value: unknown) {
            steps += 1;
            return remove.call(this, value);
        };
        let segments = 0;
        try {
            for (const { cells } of lookLayout(sheet).rows()) segments += cells.length;
        } finally {
            Object.assign(Map.prototype, { get, set });
            Object.assign(Set.prototype, { add, delete: remove });
        }
        expect(segments).toBe(n);
        expect(steps).toBeLessThan(100 * n);
    });
});

describe('a stored size no sheet has', () => {
    test('is written as no size, as the anchors read it', () => {
        const xml = writtenSheet(
            exportXlsx(
                bookOf({
                    cells: { A1: 1, A2: 2, A3: 3 },
                    columns: [
                        [[0, 0], { size: 1e9 }],
                        [[1, 1], { size: 19_201 }],
                        [[2, 2], { size: 19_200 }],
                    ],
                    rows: [
                        [[0, 0], { size: 19_201 }],
                        [[1, 1], { size: 0.25 }],
                        [[2, 2], { size: 19_200 }],
                    ],
                }),
            ),
        );
        // The largest a sheet has is the largest PDF page, 19,200 px.
        expect(xml).toContain('<cols><col min="3" max="3" width="2133.33203125" customWidth="1"/></cols>');
        expect(xml).toContain(
            '<row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row><row r="3" ht="14400" customHeight="1">',
        );
    });
});
