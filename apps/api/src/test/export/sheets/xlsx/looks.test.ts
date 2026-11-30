import { describe, expect, test } from 'bun:test';
import { cellsOf } from '@workspace/sheet/engine';
import { readBook } from '../../../../lib/document/sheets';
import { renderEigensheetsExport } from '../../../../lib/export/sheets/transform';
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
        const sheet = cellsOf(workbook).sheets()[0];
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
