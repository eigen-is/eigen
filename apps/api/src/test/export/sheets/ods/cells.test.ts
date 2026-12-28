import { describe, expect, test } from 'bun:test';
import { fittedRowHeight, SHEET_DEFAULT_FONT_SIZE } from '@workspace/lib/sheets';
import { BATCH_CHARS } from '../../../../lib/export/sheets/book';
import { lookLayout } from '../../../../lib/export/sheets/looks';
import { rowsXml } from '../../../../lib/export/sheets/ods/cells';
import { styleRegistry } from '../../../../lib/export/sheets/ods/styles';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { importedBook, lineAt } from '../../../fixtures/imported-sheets';
import { exportOds, writtenContent } from '../../../fixtures/ods';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';

const COLUMNS = 16_384;
const ROWS = 1_048_576;

// The rows a sheet is written as, each run of alike rows once, without the names of their styles.
function rowsOf(spec: SheetSpec): string[] {
    const content = writtenContent(bookOf(spec)).replace(/ table:style-name="[^"]*"/g, '');
    return [...content.matchAll(/<table:table-row.*?<\/table:table-row>/g)].map(([row]) => row);
}

// How many lines the elements of an axis cover, their repeats counted.
function covered(xml: string, axis: 'rows' | 'columns', element: RegExp): number {
    return [...xml.matchAll(element)].reduce(
        (sum, [tag]) => sum + Number(tag.match(new RegExp(`${axis}-repeated="(\\d+)"`))?.[1] ?? 1),
        0,
    );
}

describe('the rows of a sheet', () => {
    test('cover the grid, in few elements where rows are alike', () => {
        const rows = rowsOf({ cells: { B2: 1, B900000: 2 }, looks: [['C5:D800000', { bg: '#FF0000' }]] });
        expect(rows.length).toBeLessThan(10);
        expect(covered(rows.join(''), 'rows', /<table:table-row[^>]*>/g)).toBe(ROWS);
    });

    test('a look over the whole grid is a few hundred characters', () => {
        const rows = rowsOf({ cells: { A1: 1 }, looks: [['A1:XFD1048576', { bg: '#FF0000' }]] });
        expect(rows.join('').length).toBeLessThan(1000);
    });

    test('a look that ends at a column is worn past the values, and one of a whole row to its end', () => {
        const [first, second] = rowsOf({
            cells: { A1: 1, A2: 1 },
            looks: [
                ['C1', { bg: '#FF0000' }],
                ['A2:XFD2', { bg: '#00FF00' }],
            ],
        });
        expect(covered(first, 'columns', /<table:table-cell[^>]*>/g)).toBe(3);
        expect(covered(second, 'columns', /<table:table-cell[^>]*>/g)).toBe(COLUMNS);
    });

    test('a merge states its size once, and covers the cells under it', () => {
        const rows = rowsOf({ cells: { A1: 1 }, merges: ['B2:D4'] });
        expect(rows.slice(1, 3)).toEqual([
            '<table:table-row><table:table-cell/><table:table-cell table:number-columns-spanned="3" table:number-rows-spanned="3"/><table:covered-table-cell table:number-columns-repeated="2"/></table:table-row>',
            '<table:table-row table:number-rows-repeated="2"><table:table-cell/><table:covered-table-cell table:number-columns-repeated="3"/></table:table-row>',
        ]);
    });

    test('the cells under merges side by side are one element', () => {
        const rows = rowsOf({ cells: { F1: 1 }, merges: ['A1:A4', 'B2:B5', 'C3:C6'] });
        expect(rows.slice(2, 4)).toEqual([
            '<table:table-row><table:covered-table-cell table:number-columns-repeated="2"/><table:table-cell table:number-columns-spanned="1" table:number-rows-spanned="4"/></table:table-row>',
            '<table:table-row><table:covered-table-cell table:number-columns-repeated="3"/></table:table-row>',
        ]);
    });

    test('are handed over in pieces, none much larger than a batch', () => {
        const text = 'x'.repeat(BATCH_CHARS / 100);
        const cells = Object.fromEntries(Array.from({ length: 250 }, (_, row) => [`A${row + 1}`, text]));
        const [sheet] = bookOf({ cells }).sheets();
        const context = {
            styles: styleRegistry(() => {}),
            frames: new Map(),
            links: new Map(),
            multiline: new Set<number>(),
            fitted: new Map(),
            rich: new Set<number>(),
            anchors: new Map(),
            rules: [],
            lost: () => {},
            sheetName: () => undefined,
        };
        const batches = [...rowsXml(sheet, lookLayout(sheet), context)];
        expect(batches.length).toBeGreaterThan(2);
        for (const batch of batches) expect(batch.length).toBeLessThan(1.1 * BATCH_CHARS);
    });
});

// Excel shows a line break in a cell that wraps alone, and hides a row that fits its text but states no height.
test('a text with a line break wraps, in its own look, and its row fits it', () => {
    const content = writtenContent(
        bookOf({
            cells: { A1: 'one\ntwo', B1: 'plain', A2: 'three\nfour', B2: 'bold', A3: 'plain', A4: 'five\nsix' },
            looks: [['A2:B2', { bl: 1 }]],
            rows: [[[3, 3], { size: 50, custom: 1 }]],
        }),
    );
    const styleOf = (element: string) => {
        const name = element.match(/ table:style-name="([^"]*)"/)?.[1];
        return content.match(new RegExp(`<style:style style:name="${name}".*?</style:style>`))?.[0] ?? '';
    };
    const cells = [...content.matchAll(/<table:table-cell[^>]*office:value-type[^>]*>/g)].map(([cell]) =>
        styleOf(cell),
    );
    expect(cells.map((style) => style.includes('fo:wrap-option="wrap"'))).toEqual([
        ...[true, false],
        ...[true, false],
        false,
        true,
    ]);
    expect(cells.map((style) => style.includes('fo:font-weight="bold"'))).toEqual([
        ...[false, false],
        ...[true, true],
        false,
        false,
    ]);
    const rows = [...content.matchAll(/<table:table-row[^>]*>/g)].map(([row]) => styleOf(row));
    expect(rows.slice(0, 4).map((style) => style.match(/<style:table-row-properties ([^/]*)\/>/)?.[1])).toEqual([
        'style:row-height="24.75pt" style:use-optimal-row-height="true"',
        'style:row-height="24.75pt" style:use-optimal-row-height="true"',
        'style:row-height="15pt" style:use-optimal-row-height="false"',
        'style:row-height="37.5pt" style:use-optimal-row-height="false"',
    ]);
});

// Gnumeric and ONLYOFFICE keep the height a row states, and LibreOffice measures one that fits its text again.
test('a row without a height of its own states the one its lines take', () => {
    const two = 'one\ntwo';
    const runs = [{ v: 'one\n' }, { v: 'two', fs: 18 }];
    const book = bookOf({
        cells: { A1: two, B1: 'one\ntwo\nthree', A2: { s: runs }, A3: two, A4: two, A5: two },
        merges: ['A5:A7'],
        rows: [
            [[2, 2], { size: 30 }],
            [[3, 3], { size: 24, custom: 1 }],
        ],
    });
    const [sheet] = importedBook(exportOds(book).bytes, readOds).sheets;
    expect([0, 1, 2, 3, 4].map((row) => lineAt(sheet.rows, row))).toEqual([
        { size: fittedRowHeight(3, SHEET_DEFAULT_FONT_SIZE) },
        { size: fittedRowHeight(2, 18) },
        { size: 30 },
        { size: 24, custom: 1 },
        undefined,
    ]);
});
