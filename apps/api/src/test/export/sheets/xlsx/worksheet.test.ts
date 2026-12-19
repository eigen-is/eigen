import { describe, expect, test } from 'bun:test';
import type { CellLink } from '@workspace/lib/sheets';
import type { CountedWarningCode } from '../../../../lib/document/transform/protocol';
import { worksheetPart } from '../../../../lib/export/sheets/xlsx/worksheet';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';
import { exportXlsx, gridContext, writtenSheet } from '../../../fixtures/xlsx';

function partOf(spec: SheetSpec, options: { selected?: boolean; drawing?: string; others?: SheetSpec[] } = {}) {
    const lost: CountedWarningCode[] = [];
    const book = bookOf(spec, ...(options.others ?? []));
    const [sheet] = book.sheets();
    const part = worksheetPart(sheet, {
        ...gridContext(book, (code) => lost.push(code)),
        selected: options.selected ?? false,
        drawing: options.drawing,
    });
    return { xml: [...part.xml()].join(''), relationships: part.relationships, lost };
}

const linked = (v: string | number, link: CellLink) => ({ v, link });

describe('a worksheet part', () => {
    test('writes its parts in the order CT_Worksheet sets', () => {
        const { xml } = partOf(
            {
                fields: { color: '#FF0000', frozenRows: 1 },
                cells: { A1: linked('x', { type: 'webpage', address: 'https://example.com' }) },
                columns: [[[0, 0], { size: 90 }]],
                merges: ['A1:B1', 'D4'],
                records: { filter: { f: { rect: [0, 0, 4, 1] } } },
            },
            { drawing: '../drawings/drawing1.xml' },
        );
        const order = [...xml.matchAll(/<(\w+)\b/g)]
            .map(([, name]) => name)
            .filter((name) =>
                [
                    'sheetPr',
                    'dimension',
                    'sheetViews',
                    'sheetFormatPr',
                    'cols',
                    'sheetData',
                    'autoFilter',
                    'mergeCells',
                    'hyperlinks',
                    'pageMargins',
                    'drawing',
                ].includes(name),
            );
        expect(order).toEqual([
            'sheetPr',
            'dimension',
            'sheetViews',
            'sheetFormatPr',
            'cols',
            'sheetData',
            'autoFilter',
            'mergeCells',
            'hyperlinks',
            'pageMargins',
            'drawing',
        ]);
        expect(xml).toContain('<sheetPr><tabColor rgb="FFFF0000"/></sheetPr><dimension ref="A1"/>');
        expect(xml).toContain('<autoFilter ref="A1:B5"/><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>');
        expect(xml).toContain('<drawing r:id="rId1"/>');
    });

    test("the sheet's default width and height, or the app's, are its sheetFormatPr", () => {
        expect(partOf({ fields: { defaultColWidth: 72, defaultRowHeight: 17 } }).xml).toContain(
            '<sheetFormatPr defaultColWidth="8" defaultRowHeight="12.75" customHeight="1"/>',
        );
        expect(partOf({}).xml).toContain(
            '<sheetFormatPr defaultColWidth="11.109375" defaultRowHeight="15" customHeight="1"/>',
        );
    });

    test('columns of one width and one hidden flag are one run', () => {
        const { xml } = partOf({
            columns: [
                [[0, 0], { size: 90 }],
                [[1, 1], { size: 90, custom: 1 }],
                [[2, 2], { size: 131, hidden: 1 }],
                [[3, 3], { hidden: 1 }],
                [[4, 4], { size: 90, hidden: 1 }],
            ],
        });
        expect(xml).toContain(
            [
                '<cols>',
                '<col min="1" max="2" width="10" customWidth="1"/>',
                '<col min="3" max="3" width="14.5546875" customWidth="1" hidden="1"/>',
                '<col min="4" max="4" hidden="1"/>',
                '<col min="5" max="5" width="10" customWidth="1" hidden="1"/>',
                '</cols>',
            ].join(''),
        );
    });

    test('a frozen pane splits after the last frozen row and column; gridlines and the selected tab share its view', () => {
        const view = (fields: SheetSpec['fields'], selected = false) =>
            partOf({ fields }, { selected }).xml.match(/<sheetViews>.*<\/sheetViews>/)?.[0];
        expect(view({}, true)).toBe('<sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>');
        expect(view({ grid: 0, frozenRows: 2, frozenColumns: 3 })).toBe(
            '<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane xSplit="3" ySplit="2" topLeftCell="D3" activePane="bottomRight" state="frozen"/><selection pane="bottomRight"/></sheetView></sheetViews>',
        );
        expect(view({ frozenRows: 1 })).toContain(
            '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>',
        );
        expect(view({ frozenColumns: 1 })).toContain(
            '<pane xSplit="1" topLeftCell="B1" activePane="topRight" state="frozen"/><selection pane="topRight"/>',
        );
        // A book may freeze every line, and the first cell after the pane must still be a cell of the grid.
        expect(view({ frozenRows: 1_048_576, frozenColumns: 16_384 })).toContain(
            '<pane xSplit="16383" ySplit="1048575" topLeftCell="XFD1048576" activePane="bottomRight" state="frozen"/>',
        );
    });

    test('links are a block of their own: web links by relationship, places in the workbook by location from the name the sheet is written under, the whole range kept; one it cannot write is counted', () => {
        const { xml, relationships, lost } = partOf(
            {
                cells: {
                    A1: linked('web', { type: 'webpage', address: 'https://example.com/a b' }),
                    A2: { f: '=SUM(B1:B3)', link: { type: 'webpage', address: 'https://example.com/x!B2' } },
                    A3: linked('R&D "stuff"', { type: 'sheet', sheet: 's2' }),
                    A4: linked('range', { type: 'range', ref: { sheet: 's2', rect: [1, 1, 2, 2] } }),
                    A5: linked('', { type: 'range', ref: { sheet: 's1', rect: [3, 3, 3, 3] } }),
                    A6: linked('', { type: 'webpage', address: 'javascript:alert(1)' }),
                    A7: linked('', { type: 'range', ref: { sheet: 'gone', rect: [0, 0, 0, 0] } }),
                    A8: linked('', { type: 'sheet', sheet: 'gone' }),
                },
            },
            { others: [{ name: 'My/Sheet' }] },
        );
        expect(xml.match(/<hyperlinks>.*<\/hyperlinks>/)?.[0]).toBe(
            [
                '<hyperlinks>',
                '<hyperlink ref="A1" r:id="rId1"/>',
                '<hyperlink ref="A2" r:id="rId2"/>',
                '<hyperlink ref="A3" location="My_Sheet!A1" display="R&amp;D &quot;stuff&quot;"/>',
                '<hyperlink ref="A4" location="My_Sheet!B2:C3" display="range"/>',
                '<hyperlink ref="A5" location="Sheet1!D4" display="Sheet1!D4"/>',
                '</hyperlinks>',
            ].join(''),
        );
        expect(relationships).toEqual([
            { type: `${R}/hyperlink`, target: 'https://example.com/a%20b', external: true },
            { type: `${R}/hyperlink`, target: 'https://example.com/x!B2', external: true },
        ]);
        expect(lost).toEqual(['links-dropped', 'links-dropped', 'links-dropped']);
    });

    test.each([
        ['Лист1', 'Лист1!A1'],
        ['Q1', '&apos;Q1&apos;!A1'],
        ['R2D2', '&apos;R2D2&apos;!A1'],
    ])('a link to the sheet %s goes to %s', (name, location) => {
        const { xml } = partOf({ cells: { A1: linked('', { type: 'sheet', sheet: 's2' }) } }, { others: [{ name }] });
        expect(xml).toContain(`<hyperlink ref="A1" location="${location}"`);
    });

    test('a range link names its sheet as the workbook writes it, a repaired name too', () => {
        const bytes = exportXlsx(
            bookOf(
                { name: 'History', cells: { A1: 'x' } },
                { cells: { A1: linked('go', { type: 'range', ref: { sheet: 's1', rect: [3, 3, 3, 3] } }) } },
            ),
        );
        expect(writtenSheet(bytes, 2)).toContain(
            '<hyperlink ref="A1" location="&apos;History (2)&apos;!D4" display="go"/>',
        );
    });

    test('a drawing is the first relationship, the links after it', () => {
        const { relationships } = partOf(
            { cells: { A1: linked('site', { type: 'webpage', address: 'https://example.com' }) } },
            { drawing: '../drawings/drawing1.xml' },
        );
        expect(relationships).toEqual([
            { type: `${R}/drawing`, target: '../drawings/drawing1.xml' },
            { type: `${R}/hyperlink`, target: 'https://example.com', external: true },
        ]);
    });

    test("a peer's address and text can't break out of the XML", () => {
        const { xml } = partOf(
            { cells: { A1: linked('<evil/>', { type: 'sheet', sheet: 's2' }) } },
            { others: [{ name: '"><evil a="' }] },
        );
        expect(xml).not.toContain('<evil');
    });

    test("past Excel's 65,530 links a sheet's further links are left out, counted", () => {
        const cells: Record<string, ReturnType<typeof linked>> = {};
        for (let r = 1; r <= 65_532; r++)
            cells[`A${r}`] = linked(r, { type: 'range', ref: { sheet: 's1', rect: [0, 1, 0, 1] } });
        const { xml, lost } = partOf({ cells });
        expect(xml.match(/<hyperlink /g)).toHaveLength(65_530);
        expect(lost).toEqual(['links-dropped', 'links-dropped']);
    });
});

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
