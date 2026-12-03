import { describe, expect, test } from 'bun:test';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import type { CountedWarningCode } from '../../../../lib/document/transform/protocol';
import { sheetGrid } from '../../../../lib/export/sheets/xlsx/cells';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';
import { gridContext } from '../../../fixtures/xlsx';

function gridOf(...specs: SheetSpec[]) {
    const lost: CountedWarningCode[] = [];
    const record = (code: CountedWarningCode) => lost.push(code);
    const book = bookOf(...specs);
    const { strings, ...context } = gridContext(book, record);
    const grid = sheetGrid(book.sheets()[0], { ...context, strings });
    const batches = [...grid.rows()];
    return { dimension: grid.dimension, xml: batches.join(''), batches, lost, strings: [...strings.xml()].join('') };
}

const thin = { style: 1, color: '#000000' };

describe("a sheet's grid", () => {
    // Each cell takes at least the 11 bytes of `<c r="A1"/>`, so 745 columns down 524,287 rows is past the 4 GiB a zip
    // without ZIP64 holds. The grid refuses it as it is made, before a row is written.
    test('refuses a look whose cells cannot fit the zip before it writes a row', () => {
        const book = bookOf({ looks: [[`A524290:${columnIndexToLabel(744)}1048576`, { bg: '#FF0000' }]] });
        const { strings, ...context } = gridContext(book, () => {});
        expect(() => sheetGrid(book.sheets()[0], { ...context, strings })).toThrow('The zip needs ZIP64');
    });

    test('each value is written with its type: number, shared string, boolean, and a formula with its cached result', () => {
        const { xml, strings } = gridOf({
            cells: {
                A1: 28254,
                B1: 'text',
                C1: true,
                D1: '',
                A2: '=SUM(A1,1)',
                B2: '=CONCAT("a","b")',
                C2: '=1>2',
                D2: '=D3',
            },
        });
        expect(xml).toBe(
            [
                '<row r="1"><c r="A1"><v>28254</v></c><c r="B1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c><c r="D1" t="s"><v>1</v></c></row>',
                '<row r="2"><c r="A2"><f>SUM(A1,1)</f><v>28255</v></c>',
                '<c r="B2" t="str"><f>_xlfn.CONCAT(&quot;a&quot;,&quot;b&quot;)</f><v>ab</v></c>',
                '<c r="C2" t="b"><f>1&gt;2</f><v>0</v></c><c r="D2"><f>D3</f></c></row>',
            ].join(''),
        );
        expect(strings).toContain('<si><t>text</t></si>');
    });

    // The book stores a formula's references as offsets from its cell, so each is written as it reads at its own cell.
    test('a formula reads at its own cell, and names a sheet by the name the workbook writes it under', () => {
        const { xml } = gridOf(
            { cells: { A1: 1, A2: 2, B5: '=SUM(A$1:A2)+Data!$B$3', C9: '=B5*2' } },
            { name: 'Data', cells: { B3: 10 } },
        );
        expect(xml).toContain('<c r="B5"><f>SUM(A$1:A2)+Data!$B$3</f><v>13</v></c>');
        expect(xml).toContain('<c r="C9"><f>B5*2</f><v>26</v></c>');
    });

    // Excel 365 writes a formula that may return an array so, else it reads a plain <f> with implicit intersection and
    // opens it as =@SORT(A1:A3). The engine has no spill, so the array's range is the cell alone.
    test('a formula that may return an array is a dynamic array formula, a legacy one stays plain', () => {
        const { xml } = gridOf({
            cells: {
                A1: 3,
                A2: 1,
                A3: 2,
                B1: '=SORT(A1:A3)',
                C1: '=SEQUENCE(5)',
                D1: '=CHOOSECOLS(A1:B3,1)',
                E1: '=SUM(A1:A3)',
                F1: '=A1:A3',
                G1: '=SUM(',
                H1: '=UPPER(I1:I2)',
                I1: 'a',
            },
        });
        expect(xml).toBe(
            [
                '<row r="1"><c r="A1"><v>3</v></c>',
                '<c r="B1" t="e" cm="1"><f t="array" ref="B1">_xlfn._xlws.SORT(A1:A3)</f><v>#NAME?</v></c>',
                '<c r="C1" t="e" cm="1"><f t="array" ref="C1">_xlfn.SEQUENCE(5)</f><v>#NAME?</v></c>',
                '<c r="D1" cm="1"><f t="array" ref="D1">_xlfn.CHOOSECOLS(A1:B3,1)</f><v>3</v></c>',
                '<c r="E1"><f>SUM(A1:A3)</f><v>6</v></c>',
                '<c r="F1" cm="1"><f t="array" ref="F1">A1:A3</f><v>3</v></c>',
                '<c r="G1" t="e"><f>SUM(</f><v>#ERROR!</v></c>',
                '<c r="H1" t="str" cm="1"><f t="array" ref="H1">UPPER(I1:I2)</f><v>A</v></c><c r="I1" t="s"><v>0</v></c></row>',
                '<row r="2"><c r="A2"><v>1</v></c></row><row r="3"><c r="A3"><v>2</v></c></row>',
            ].join(''),
        );
    });

    test('text that never parsed as a formula is written as it was typed', () => {
        const { xml } = gridOf({ cells: { A1: '=SUM(' } });
        expect(xml).toBe('<row r="1"><c r="A1" t="e"><f>SUM(</f><v>#ERROR!</v></c></row>');
    });

    test('an error result is an error, never text', () => {
        const { xml } = gridOf({ cells: { A1: '=1/0' } });
        expect(xml).toBe('<row r="1"><c r="A1" t="e"><f>1/0</f><v>#DIV/0!</v></c></row>');
    });

    test('an error typed into a cell is an error, and text that reads as one stays text', () => {
        const { xml, strings } = gridOf({ cells: { A1: { v: '#N/A', e: 1 }, B1: { v: '#N/A' } } });
        expect(xml).toBe('<row r="1"><c r="A1" t="e"><v>#N/A</v></c><c r="B1" t="s"><v>0</v></c></row>');
        expect(strings).toContain('<si><t>#N/A</t></si>');
    });

    test('a rich text is its runs, as one shared string', () => {
        const { xml, strings } = gridOf({ cells: { A1: { s: [{ v: 'bold', bl: 1 }, { v: ' plain' }] } } });
        expect(xml).toBe('<row r="1"><c r="A1" t="s"><v>0</v></c></row>');
        expect(strings).toContain('<r><rPr><b/>');
        expect(strings).toContain('<t xml:space="preserve"> plain</t>');
    });

    test('a date is its serial in a date format', () => {
        const { xml } = gridOf({ cells: { A1: 45366 }, looks: [['A1', { fa: 'M/d/yyyy' }]] });
        expect(xml).toBe('<row r="1"><c r="A1" s="1"><v>45366</v></c></row>');
    });

    test("a formula that stores in 8,192 characters and shows in more, past Excel's limit, writes its value alone", () => {
        // XFD1048576 from XFC1048575 stores as R[1]C[1], so 900 terms store in 8,102 characters and show in 9,902.
        const { xml, lost } = gridOf({ cells: { XFC1048575: `=${'XFD1048576+'.repeat(900)}1` } });
        expect(xml).toBe('<row r="1048575"><c r="XFC1048575"><v>1</v></c></row>');
        expect(lost).toEqual(['formulas-dropped']);
    });

    test('rows and cells come in order, and the dimension spans them', () => {
        const { xml, dimension } = gridOf({ cells: { B5: 3, C1: 2, A1: 1 } });
        expect(xml).toBe(
            '<row r="1"><c r="A1"><v>1</v></c><c r="C1"><v>2</v></c></row><row r="5"><c r="B5"><v>3</v></c></row>',
        );
        expect(dimension).toBe('A1:C5');
    });

    test('a row keeps its height and hidden flag, with cells or without, a run of rows each', () => {
        const { xml } = gridOf({
            cells: { A2: 1 },
            rows: [
                [[1, 1], { size: 40 }],
                [[3, 3], { size: 30, hidden: 1 }],
                [[5, 6], { hidden: 1 }],
            ],
        });
        expect(xml).toBe(
            [
                '<row r="2" ht="30" customHeight="1"><c r="A2"><v>1</v></c></row>',
                '<row r="4" ht="22.5" customHeight="1" hidden="1"></row>',
                '<row r="6" hidden="1"></row><row r="7" hidden="1"></row>',
            ].join(''),
        );
    });

    test('a row whose wrapped text or large font Excel would grow on open is written at the default height', () => {
        const { xml } = gridOf({
            cells: { A1: 'wrapped', A2: 'big', A3: 7, A4: { s: [{ v: 'run', fs: 20 }] } },
            looks: [
                ['A1', { tb: '2' }],
                ['A2', { fs: 20 }],
                ['A3', { tb: '2' }],
            ],
        });
        expect(xml).toContain('<row r="1" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="2" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="3"><c');
        expect(xml).toContain('<row r="4" ht="15" customHeight="1">');
    });

    test('a cell wears its own borders; a cell with a look alone is written for it', () => {
        const { xml } = gridOf({
            cells: { A1: 'x' },
            looks: [
                ['A1', { bdb: thin }],
                ['B1', { bdl: thin }],
                ['C3', { bdt: thin }],
            ],
        });
        expect(xml).toBe(
            '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="2"/></row><row r="3"><c r="C3" s="3"/></row>',
        );
    });

    test('a merge constituent keeps its value, as Excel keeps it under the merge, and its own look', () => {
        const { xml } = gridOf({
            cells: { A1: 'anchor', B1: 'stale' },
            looks: [
                ['B1', { bdt: thin }],
                ['C1', { bg: '#FF0000' }],
            ],
            merges: ['A1:C1'],
        });
        expect(xml).toBe(
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c><c r="C1" s="2"/></row>',
        );
    });

    test("a cell at Excel's last row and column is written", () => {
        const { xml, dimension } = gridOf({ cells: { XFD1048576: 1 } });
        expect(xml).toBe('<row r="1048576"><c r="XFD1048576"><v>1</v></c></row>');
        expect(dimension).toBe('XFD1048576');
    });

    test('an empty sheet is A1', () => {
        expect(gridOf({})).toMatchObject({ dimension: 'A1', xml: '' });
    });

    test('rows are handed over in batches of about a megabyte', () => {
        const cells: Record<string, number> = {};
        for (let r = 1; r <= 20_000; r++) for (const column of 'ABCDEFGHIJ') cells[`${column}${r}`] = r;
        const { batches, dimension } = gridOf({ cells });
        expect(dimension).toBe('A1:J20000');
        expect(batches.length).toBeGreaterThan(3);
        for (const batch of batches) {
            expect(batch.length).toBeLessThan(1.1 * 1024 * 1024);
            expect(batch).toStartWith('<row ');
            expect(batch).toEndWith('</row>');
        }
    });
});

describe("a sheet's cell list", () => {
    // A cell of a link alone shows nothing: its link is the sheet's hyperlinks' own.
    test('holds each cell with a value, a formula or a look once, in row order, and no cell of a link alone', () => {
        const link = { type: 'webpage', address: 'https://example.com' } as const;
        const { dimension, xml } = gridOf({
            cells: { B2: 1, A3: '=B2', B1: { link }, E9: { link } },
            looks: [['A1:B2', { bl: 1 }]],
        });
        expect([...xml.matchAll(/<c r="([A-Z]+\d+)"/g)].map(([, ref]) => ref)).toEqual(['A1', 'B1', 'A2', 'B2', 'A3']);
        expect(dimension).toBe('A1:B3');
    });
});
