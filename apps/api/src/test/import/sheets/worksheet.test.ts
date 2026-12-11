import { describe, expect, test } from 'bun:test';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { REFERENCE_COLUMN_COUNT } from '@workspace/lib/sheets';
import { MAX_LINE_SIZE } from '@workspace/lib/sheets/limits';
import { readWorksheet } from '../../../lib/import/sheets/worksheet';
import { parseOoxml } from '../../../lib/ooxml/ooxml';
import type { Relationship } from '../../../lib/ooxml/opc';
import { MAX_ROW_HEIGHT_PT } from '../../../lib/ooxml/spreadsheetml';
import { cellAt, formulaAt, importedSheets, lineAt } from '../../fixtures/imported-sheets';
import { sheetXml, xlsxFixture } from '../../fixtures/xlsx';

// A worksheet past its grid: columns, merges, views, the filter's span and the hyperlinks, which land on cells of
// their own where the grid holds none.

const RELS = new Map<string, Relationship>([
    ['rId1', { type: 'hyperlink', target: 'https://example.com/page', external: true }],
    ['rId2', { type: 'hyperlink', target: '#Other!B2', external: true }],
    ['rId3', { type: 'hyperlink', target: 'xl/worksheets/elsewhere.xml', external: false }],
]);

// Three looks a column's style may name, by their cellXfs index.
const LOOKS = [0, 1, 2].map((index) => ({ attrs: { fs: 10 + index }, font: {}, isDate: false }));

function read(
    before: string,
    after = '',
    options: { digitWidth?: number; google?: boolean; normalSize?: number; budget?: number } = {},
) {
    const charged: [number, number][] = [];
    let cells = 0;
    const worksheet = readWorksheet(parseOoxml(sheetXml({ before, after })) ?? undefined, {
        digitWidth: options.digitWidth ?? 8,
        google: options.google ?? false,
        normalSize: options.normalSize ?? 11,
        rels: RELS,
        palette: [],
        looks: LOOKS,
        charge: (count, text) => {
            charged.push([count, text]);
            cells += count;
            if (cells > (options.budget ?? Number.POSITIVE_INFINITY)) throw new Error('over budget');
        },
    });
    const links = Object.fromEntries(
        [...worksheet.links].map(([key, link]) => [
            `${Math.floor(key / REFERENCE_COLUMN_COUNT)}_${key % REFERENCE_COLUMN_COUNT}`,
            link,
        ]),
    );
    return { ...worksheet, charged, links };
}

describe('columns', () => {
    test("a width counts the default font's digit, as Excel draws it", () => {
        const cols = '<cols><col min="1" max="1" width="9.140625"/><col min="3" max="4" width="20.7109375"/></cols>';
        expect(read(cols, '', { digitWidth: 7 }).columns).toEqual([
            [[0, 0], { size: 64 }],
            [[2, 3], { size: 145 }],
        ]);
        expect(read(cols, '', { digitWidth: 9 }).columns).toEqual([
            [[0, 0], { size: 82 }],
            [[2, 3], { size: 186 }],
        ]);
    });

    test('hidden columns, and a column taking the first <col> by min that reaches it; a width that draws no pixel is hidden', () => {
        const { columns } = read(
            '<cols><col min="4" max="6" width="5"/><col min="2" max="4" width="10" hidden="1"/><col min="7" max="7" width="0" hidden="true"/><col min="8" max="8" width="0" customWidth="1"/><col min="9" max="9" width="0.0234375" customWidth="1"/></cols>',
        );
        expect(columns).toEqual([
            [[1, 3], { size: 80, hidden: 1 }],
            [[4, 5], { size: 40 }],
            [[6, 6], { hidden: 1 }],
            [[7, 7], { hidden: 1 }],
            [[8, 8], { hidden: 1 }],
        ]);
    });

    test('a style is a look over its columns, by the first <col> that reaches each, and style 0 or none is none', () => {
        const { columns, looks } = read(
            '<cols><col min="4" max="6" style="2"/><col min="2" max="4" width="10" style="1"/><col min="7" max="7" style="0"/><col min="8" max="8" style="9"/><col min="9" max="16384" style="2"/></cols>',
        );
        expect(looks).toEqual([
            [[1, 3], LOOKS[1]],
            [[4, 5], LOOKS[2]],
            [[8, REFERENCE_COLUMN_COUNT - 1], LOOKS[2]],
        ]);
        expect(columns).toEqual([[[1, 3], { size: 80 }]]);
    });

    test("a sheet without sheetFormatPr takes Excel's default: 8.43 characters, 64 px at Calibri 11's 7 px digit, and 15 pt rows", () => {
        expect(read('', '', { digitWidth: 7 }).fields).toMatchObject({ defaultColWidth: 64, defaultRowHeight: 20 });
        expect(
            readWorksheet(undefined, {
                digitWidth: 7,
                google: false,
                normalSize: 11,
                rels: RELS,
                palette: [],
                looks: [],
                charge: () => {},
            }).fields,
        ).toMatchObject({ defaultColWidth: 64, defaultRowHeight: 20 });
    });

    test("without defaultRowHeight the row follows the Normal font's size, and a named one wins", () => {
        expect(read('', '', { normalSize: 12 }).fields.defaultRowHeight).toBe(22);
        expect(read('<sheetFormatPr baseColWidth="8"/>', '', { normalSize: 8 }).fields.defaultRowHeight).toBe(15);
        expect(read('<sheetFormatPr defaultRowHeight="15"/>', '', { normalSize: 8 }).fields.defaultRowHeight).toBe(20);
    });

    test('defaultColWidth counts its padding already, and defaultRowHeight is in points', () => {
        const { fields } = read(
            '<sheetFormatPr baseColWidth="10" defaultColWidth="11.42578125" defaultRowHeight="12.75"/>',
        );
        expect(fields).toMatchObject({ defaultColWidth: 91, defaultRowHeight: 17 });
    });

    // ECMA-376 Part 1 § 18.3.1.81 pads the base with 4 px of margin and 1 px of gridline; Excel then rounds up to a
    // multiple of 8 px (support.microsoft.com/kb/214123).
    test('without defaultColWidth, baseColWidth digits are padded and rounded up to 8 px', () => {
        expect(
            read('<sheetFormatPr baseColWidth="10" defaultRowHeight="16"/>', '', { digitWidth: 7 }).fields,
        ).toMatchObject({ defaultColWidth: 80, defaultRowHeight: 21 });
        expect(read('<sheetFormatPr defaultRowHeight="15"/>').fields).toMatchObject({ defaultColWidth: 72 });
    });

    test('a zero, negative or unreadable default falls back as if absent', () => {
        const { fields } = read('<sheetFormatPr baseColWidth="x" defaultColWidth="0" defaultRowHeight="-1"/>', '', {
            digitWidth: 7,
        });
        expect(fields).toMatchObject({ defaultColWidth: 64, defaultRowHeight: 20 });
    });

    test('a width past what a person may set, however written, is the widest column, by either rule', () => {
        for (const google of [false, true]) {
            const { columns, fields } = read(
                '<sheetFormatPr defaultColWidth="1e400"/><cols><col min="1" max="1" width="1e400"/><col min="2" max="2" width="5000"/></cols>',
                '',
                { google },
            );
            expect(columns).toEqual([
                [[0, 0], { size: MAX_LINE_SIZE.column }],
                [[1, 1], { size: MAX_LINE_SIZE.column }],
            ]);
            expect(fields.defaultColWidth).toBe(MAX_LINE_SIZE.column);
        }
        const { fields } = read('<sheetFormatPr baseColWidth="1e400" defaultRowHeight="1e400"/>');
        expect(fields.defaultColWidth).toBe(MAX_LINE_SIZE.column);
        expect(fields.defaultRowHeight).toBe(Math.round(ptToPx(MAX_ROW_HEIGHT_PT)));
    });

    // A <col> without a width is 9 characters.
    test('a <col> without a width keeps the default width', () => {
        const { columns } = read('<cols><col min="1" max="2" hidden="1"/><col min="3" max="3" style="1"/></cols>');
        expect(columns).toEqual([[[0, 1], { hidden: 1 }]]);
    });

    test('a range is one span of columns, stops at the grid, and holds each column once', () => {
        const { columns, charged } = read(
            `<cols><col min="1" max="100000000" width="2" hidden="1"/><col min="1" max="${REFERENCE_COLUMN_COUNT}" width="3"/><col min="x" max="2" width="4"/></cols>`,
        );
        expect(charged).toEqual([]);
        expect(columns).toEqual([[[0, REFERENCE_COLUMN_COUNT - 1], { size: 16, hidden: 1 }]]);
    });
});

describe('merges', () => {
    test('a merge is its rectangle, charged a cell per cell it covers', () => {
        const { merges, charged } = read('', '<mergeCells><mergeCell ref="B2:C3"/><mergeCell ref="E1"/></mergeCells>');
        expect(merges).toEqual([
            [1, 1, 2, 2],
            [0, 4, 0, 4],
        ]);
        expect(charged).toEqual([
            [4, 0],
            [1, 0],
        ]);
    });

    test('a ref written bottom-right first spans the same cells; a malformed or out-of-grid one is none', () => {
        const { merges } = read(
            '',
            '<mergeCells><mergeCell ref="$C$3:$B$2"/><mergeCell ref="A0:B1"/><mergeCell ref="A1:A2000000"/><mergeCell ref="Other!A1:B1"/><mergeCell/></mergeCells>',
        );
        expect(merges).toEqual([[1, 1, 2, 2]]);
    });

    // A workbook whose merges overlap is read; Excel repairs it by dropping the later merge.
    test('a merge over a cell an earlier one holds is dropped', () => {
        const { merges } = read(
            '',
            '<mergeCells><mergeCell ref="A1:B2"/><mergeCell ref="B2:C3"/><mergeCell ref="C1:C2"/></mergeCells>',
        );
        expect(merges).toEqual([
            [0, 0, 1, 1],
            [0, 2, 1, 2],
        ]);
    });

    test("a merge's area is charged before any of its cells is visited", () => {
        const started = performance.now();
        expect(() =>
            read('', '<mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>', { budget: 4_000_000 }),
        ).toThrow('over budget');
        expect(performance.now() - started).toBeLessThan(100);
    });
});

describe('views and the filter', () => {
    const pane = (attributes: string, view = '') =>
        read(`<sheetViews><sheetView workbookViewId="0"${view}><pane ${attributes}/></sheetView></sheetViews>`).fields;

    test('frozen rows, columns or both count the lines a split freezes', () => {
        expect(pane('ySplit="1" topLeftCell="A2" state="frozen"')).toMatchObject({ frozenRows: 1 });
        expect(pane('xSplit="2" state="frozenSplit"')).toMatchObject({ frozenColumns: 2 });
        expect(pane('xSplit="3" ySplit="4" state="frozen"')).toMatchObject({ frozenRows: 4, frozenColumns: 3 });
        expect(pane('xSplit="2880" ySplit="1440"').frozenRows).toBeUndefined();
        // A split past the grid freezes all of it.
        expect(pane('xSplit="99999" ySplit="999999999" state="frozen"')).toMatchObject({
            frozenRows: 1_048_576,
            frozenColumns: 16_384,
        });
        const rows = pane('xSplit="abc" ySplit="2" state="frozen"');
        expect([rows.frozenRows, rows.frozenColumns]).toEqual([2, undefined]);
    });

    // "0" and "false" are both off.
    test("gridlines are off by the first view's showGridLines", () => {
        expect(pane('', ' showGridLines="0"').grid).toBe(0);
        expect(pane('', ' showGridLines="false"').grid).toBe(0);
        expect(pane('', ' showGridLines="1"').grid).toBeUndefined();
        expect(read('<sheetViews><sheetView/><sheetView showGridLines="0"/></sheetViews>').fields.grid).toBeUndefined();
    });

    test("the filter's span, not its criteria", () => {
        const { filter } = read(
            '',
            '<autoFilter ref="$B$2:$D$40"><filterColumn colId="0"><filters><filter val="x"/></filters></filterColumn></autoFilter>',
        );
        expect(filter).toEqual([1, 1, 39, 3]);
        expect(read('', '<autoFilter ref="nonsense"/>').filter).toBeUndefined();
        expect(read('', '<autoFilter ref="A1:A2000000"/>').filter).toBeUndefined();
    });
});

describe('hyperlinks', () => {
    const links = (hyperlinks: string) => {
        const { links: found, charged } = read('', `<hyperlinks>${hyperlinks}</hyperlinks>`);
        return { links: found, charged };
    };

    test('an external link through the sheet rels, and places in the workbook by location', () => {
        const { links: found, charged } = links(
            '<hyperlink ref="A1" r:id="rId1"/><hyperlink ref="A2" location="Other!B2"/><hyperlink ref="A3" location="#Other"/><hyperlink ref="A4" location="\'My &amp; sheet\'"/><hyperlink ref="A5" location="\'It\'\'s\'!C3"/>',
        );
        expect(found).toEqual({
            '0_0': { type: 'webpage', address: 'https://example.com/page' },
            '1_0': { type: 'cellrange', address: 'Other!B2' },
            '2_0': { type: 'sheet', address: 'Other' },
            '3_0': { type: 'sheet', address: 'My & sheet' },
            '4_0': { type: 'cellrange', address: "'It''s'!C3" },
        });
        expect(charged[0]).toEqual([1, 'https://example.com/page'.length]);
    });

    test("an external link's location is its fragment; an internal link written with a `#` relationship stays internal", () => {
        expect(links('<hyperlink ref="A1" r:id="rId1" location="section"/>').links).toEqual({
            '0_0': { type: 'webpage', address: 'https://example.com/page#section' },
        });
        expect(
            links('<hyperlink ref="A1" r:id="rId2" location="Other!B2"/><hyperlink ref="A2" r:id="rId2"/>').links,
        ).toEqual({
            '0_0': { type: 'cellrange', address: 'Other!B2' },
            '1_0': { type: 'cellrange', address: 'Other!B2' },
        });
    });

    test('a missing or internal relationship, an empty location or a bad ref is no link', () => {
        expect(
            links(
                '<hyperlink ref="A1" r:id="rId9"/><hyperlink ref="A2" r:id="rId3"/><hyperlink ref="A3" location=""/><hyperlink ref="nonsense" location="Other"/><hyperlink location="Other"/>',
            ).links,
        ).toEqual({});
    });

    test("a link lands on its ref's first cell, the later of two on one cell winning, charged once", () => {
        const { links: found, charged } = links(
            '<hyperlink ref="B2:C3" location="Other"/><hyperlink ref="D4" location="Stale"/><hyperlink ref="D4:E4" location="Other"/><hyperlink ref="E5:F5" r:id="rId1"/>',
        );
        expect(found).toEqual({
            '1_1': { type: 'sheet', address: 'Other' },
            '3_3': { type: 'sheet', address: 'Other' },
            '4_4': { type: 'webpage', address: 'https://example.com/page' },
        });
        expect(charged.map(([cells]) => cells)).toEqual([1, 1, 0, 1]);
    });
});

describe('in the sheet', () => {
    const SHEET_RELS = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>`;
    const own = (data: string, after: string, before = '') =>
        importedSheets(
            xlsxFixture({
                sheets: [{ data, before, after }],
                styles: '<fonts><font><name val="Calibri"/></font></fonts><cellXfs><xf/><xf><alignment wrapText="1"/></xf></cellXfs>',
                parts: [{ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: SHEET_RELS }],
            }),
        )[0];

    test("a merged cell keeps its own value, and a linked cell the grid doesn't read is a cell of its own", () => {
        const sheet = own(
            '<row r="1"><c r="A1" t="inlineStr"><is><t>title</t></is></c><c r="B1"><v>2</v></c></row>',
            '<mergeCells><mergeCell ref="A1:A3"/><mergeCell ref="B1:C1"/><mergeCell ref="G7:G8"/></mergeCells><hyperlinks><hyperlink ref="E5" location="Sheet1!A1"/></hyperlinks>',
        );
        expect(sheet.cells).toEqual([
            [0, 0, { v: 'title' }],
            [0, 1, { v: 2 }],
            [4, 4, { link: { type: 'cellrange', address: 'Sheet1!A1' } }],
        ]);
        expect(sheet.records.merge).toEqual({
            'sheet-0/0_0': { rect: [0, 0, 2, 0] },
            'sheet-0/0_1': { rect: [0, 1, 0, 2] },
            'sheet-0/6_6': { rect: [6, 6, 7, 6] },
        });
    });

    // A cell with an external link keeps its value: a number stays a number, a formula its formula.
    test('an externally linked cell keeps its value and formula', () => {
        const sheet = own(
            '<row r="1"><c r="A1"><v>42</v></c><c r="B1"><f>A1*2</f><v>84</v></c></row>',
            '<hyperlinks><hyperlink ref="A1" r:id="rId1"/><hyperlink ref="B1" r:id="rId1"/></hyperlinks>',
        );
        const link = { type: 'webpage' as const, address: 'https://example.com/' };
        expect(cellAt(sheet, 'A1')).toEqual({ v: 42, link });
        expect(cellAt(sheet, 'B1')).toMatchObject({ v: 84, link });
        expect(formulaAt(sheet, 'B1')).toBe('=A1*2');
    });

    test("a wrapped cell's height counts its column's width, or its merge's", () => {
        const text = 'word '.repeat(30);
        const sheet = own(
            `<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row><row r="2"><c r="B2" s="1" t="inlineStr"><is><t>${text}</t></is></c></row>`,
            '<mergeCells><mergeCell ref="B2:D2"/></mergeCells>',
            '<cols><col min="1" max="1" width="50"/></cols>',
        );
        // 30 words of 4 characters at 7.15 px each: 350 px holds 9 a line, so 4 lines, and 192 px (three of the sheet's
        // 64 px default columns) 5, so 6 lines, each Google's 18 px line of 11 pt, and a pixel.
        expect(sheet.rows).toEqual([
            [[0, 0], { size: 73 }],
            [[1, 1], { size: 109 }],
        ]);
    });

    test('views, filter and columns reach the sheet', () => {
        const sheet = own(
            '<row r="1"><c r="A1"><v>1</v></c></row>',
            '<autoFilter ref="A1:B5"/>',
            '<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="2" max="2" width="12" hidden="1"/></cols>',
        );
        expect(sheet.fields).toMatchObject({ grid: 0, frozenRows: 1 });
        expect(sheet.records.filter).toEqual({ 'sheet-0': { rect: [0, 0, 4, 1] } });
        expect(lineAt(sheet.columns, 1)).toEqual({ size: 84, hidden: 1 });
    });
});
