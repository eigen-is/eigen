import { describe, expect, test } from 'bun:test';
import { NAME, REF } from '@workspace/formula';
import { MOST_TEXT } from '@workspace/formula/text';
import type { DataValidationRule } from '@workspace/lib/sheets';
import { isSheetName } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { ListedCell, ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom } from '@workspace/lib/test/sheet-runs';
import { engineBook, loadBook } from '@workspace/sheet/engine';
import { ApiError } from '../../../lib/core/errors';
import { openZip, writeZip } from '../../../lib/core/zip';
import { MAX_INLINED_TEXT } from '../../../lib/import/sheets/limits';
import { MAX_FORMULA_LENGTH } from '../../../lib/ooxml/spreadsheetml';
import {
    formulaAt,
    importedBook,
    importedSheets,
    linksOf,
    lookAt,
    placesOf,
    ruleList,
    rulesByCell,
} from '../../fixtures/imported-sheets';
import { exportXlsx, OFFICE_COLORS, rowsXml, styleSheet, xlsxFixture } from '../../fixtures/xlsx';
import { buildDeclaredSizeBombZip } from '../../fixtures/zip-bomb';

// The reader end to end, on workbooks that each hold one family of what it reads: values, types, dates, formulas,
// looks, borders, row heights, hidden rows, the sheets, columns, merges, views, the filter, hyperlinks and the rules.

// Each place a sheet holds, keyed "r_c".
function cellsOf(sheet: ListedSheet): Record<string, CellAttrs & ListedCell> {
    return Object.fromEntries([...placesOf(sheet)].map(([key, place]) => [key.replace(':', '_'), place]));
}

// The validation rule over one cell, the last in order winning where rules overlap, as the editor reads it.
function rulesByCellAt(sheet: ListedSheet, row: number, column: number) {
    return ruleList(sheet.records.validation).findLast(({ ranges }) =>
        ranges.some(([top, left, bottom, right]) => row >= top && row <= bottom && column >= left && column <= right),
    )?.rule;
}

// The book a file's sheets make, every formula computed.
function computed(sheets: ListedSheet[]) {
    const book = loadBook(encodeBook(bookFrom({ g: 0, now: 0, seed: 0, computed: false, sheets })), []);
    if (typeof book === 'string') throw new Error(book);
    book.engine.recalc();
    return book;
}

const SHEET_RELS = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/a?b=1&amp;c=2" TargetMode="External"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="mailto:someone@example.com" TargetMode="External"/></Relationships>`;

const STYLES = `<numFmts count="4"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="&quot;€&quot;#,##0.00"/><numFmt numFmtId="166" formatCode="d/m/yyyy h:mm"/><numFmt numFmtId="167" formatCode="dd/mm/yyyy"/></numFmts>
<fonts><font><sz val="11"/><color theme="1"/><name val="Calibri"/></font><font><b/><i/><sz val="14"/><color rgb="FF1F4E79"/><name val="Arial"/></font><font><u/><strike/><sz val="20"/><color theme="4" tint="-0.249977111117893"/><name val="Times New Roman"/></font><font><sz val="9"/><color theme="5" tint="0.39997558519241921"/><name val="Courier New"/></font></fonts>
<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="6" tint="0.59999389629810485"/></patternFill></fill><fill><patternFill patternType="darkGrid"><fgColor rgb="FF00B050"/></patternFill></fill></fills>
<borders><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFFF0000"/></left><right style="medium"><color theme="4"/></right><top style="dashed"/><bottom style="double"><color auto="1"/></bottom><diagonal/></border><border diagonalDown="1"><diagonal style="thin"><color rgb="FF0000FF"/></diagonal></border></borders>
<cellXfs>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
<xf numFmtId="14" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0"/>
<xf numFmtId="165" fontId="1" fillId="2" borderId="1"/>
<xf numFmtId="166" fontId="2" fillId="3" borderId="0"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="10" fontId="3" fillId="4" borderId="2"><alignment horizontal="right" vertical="top" textRotation="45"/></xf>
<xf numFmtId="21" fontId="0" fillId="0" borderId="0"><alignment horizontal="general" textRotation="135"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0"><alignment horizontal="left" textRotation="255"/></xf>
<xf numFmtId="0" fontId="0" fillId="2" borderId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0"><alignment wrapText="1"/></xf>
</cellXfs>`;

const STRINGS = [
    '<t>Name</t>',
    '<t xml:space="preserve"> padded </t>',
    '<r><rPr><b/><sz val="11"/></rPr><t>Rich</t></r><r><rPr><i/><color rgb="FFFF0000"/></rPr><t xml:space="preserve"> text</t></r>',
    '<t>Line_x000D_\nbreak</t>',
    '<t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh>',
    `<t>${'A long wrapped sentence that needs several lines at the default column width. '.repeat(3)}</t>`,
];

describe('the reader', () => {
    test('values, types and formulas', () => {
        const data = [
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row>',
            '<row r="2"><c r="A2"><v>42</v></c><c r="B2"><v>-3.25</v></c><c r="C2"><v>1234567890123</v></c><c r="D2"><v>0.000001</v></c><c r="E2" t="b"><v>1</v></c><c r="F2" t="b"><v>0</v></c><c r="G2" t="e"><v>#DIV/0!</v></c><c r="H2" t="inlineStr"><is><t>inline</t></is></c></row>',
            '<row r="3"><c r="A3"><f>SUM(A2:B2)</f><v>38.75</v></c><c r="B3" t="str"><f>UPPER("ab")</f><v>AB</v></c><c r="C3" t="b"><f>A2&gt;1</f><v>1</v></c><c r="D3" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="E3"><f>NOW()</f></c></row>',
            '<row r="4"><c r="A4"><f t="shared" ref="A4:C6" si="0">A2*2+$A$2+A$2</f><v>1</v></c><c r="B4"><f t="shared" si="0"/><v>2</v></c><c r="C4"><f t="shared" si="0"/><v>3</v></c><c r="D4"><f t="array" ref="D4:D5">A2:A3*2</f><v>84</v></c></row>',
            '<row r="5"><c r="A5"><f t="shared" si="0"/><v>4</v></c><c r="B5"><f t="shared" si="0"/><v>5</v></c><c r="D5"><v>77.5</v></c><c r="E5"><f t="shared" ref="E5:E6" si="1">SUM($A$2:A2)</f><v>6</v></c></row>',
            '<row r="6"><c r="A6"><f t="shared" si="0"/><v>7</v></c><c r="E6"><f t="shared" si="1"/><v>8</v></c></row>',
        ].join('');
        const [sheet, hidden] = importedSheets(
            xlsxFixture({
                sheets: [
                    { name: 'Data', data },
                    { name: 'Second sheet', state: 'hidden', data: '<row r="2"><c r="B2"><v>1</v></c></row>' },
                ],
                styles: STYLES,
                strings: STRINGS,
                colors: OFFICE_COLORS,
            }),
        );
        const cells = cellsOf(sheet);
        expect(cells).toMatchObject({
            '0_0': { v: 'Name' },
            '0_1': { v: ' padded ' },
            '0_2': {
                s: [
                    { v: 'Rich', bl: 1, fs: 11 },
                    { v: ' text', it: 1, fc: '#FF0000' },
                ],
            },
            '0_3': { v: 'Line\r\nbreak' },
            '0_4': { v: '東京' },
            '1_0': { v: 42 },
            '1_1': { v: -3.25 },
            '1_2': { v: 1234567890123 },
            '1_3': { v: 0.000001 },
            '1_4': { v: true },
            '1_5': { v: false },
            '1_6': { v: '#DIV/0!', e: 1 },
            '1_7': { v: 'inline' },
            '2_0': { v: 38.75 },
            '2_1': { v: 'AB' },
            '2_2': { v: true },
            '2_3': { v: '#DIV/0!', e: 1 },
            '3_1': { v: 2 },
            '3_3': { v: 84 },
            '4_3': { v: 77.5 },
            '5_0': { v: 7 },
            '5_4': { v: 8 },
        });
        const formulas = ['A3', 'B3', 'C3', 'D3', 'E3', 'B4', 'D4', 'D5', 'A6', 'E6'].map((ref) =>
            formulaAt(sheet, ref),
        );
        // A shared formula's copies read from their own cells; an array formula sits on its anchor.
        expect(formulas).toEqual([
            '=SUM(A2:B2)',
            '=UPPER("ab")',
            '=A2>1',
            '=1/0',
            '=NOW()',
            '=B2*2+$A$2+B$2',
            '=A2:A3*2',
            undefined,
            '=A4*2+$A$2+A$2',
            '=SUM($A$2:A3)',
        ]);
        // Style 0 is the fixture's Calibri 11, which Eigen draws at 10.
        expect(cells['2_4']).toEqual({ f: '=NOW()', fs: 11 });
        expect(hidden.fields).toMatchObject({ name: 'Second sheet', hide: 1 });
        expect(hidden.cells).toEqual([[1, 1, { v: 1 }]]);
        expect(sheet.fields.hide).toBeUndefined();
        expect(sheet.fields.order < hidden.fields.order).toBe(true);
    });

    test('number formats and dates', () => {
        const data = [
            '<row r="1"><c r="A1" s="1"><v>45000</v></c><c r="B1" s="2"><v>45000.5</v></c><c r="C1" s="3"><v>1234.5</v></c><c r="D1" s="4"><v>45000.75</v></c></row>',
            '<row r="2"><c r="A2" s="5"><v>0.125</v></c><c r="B2" s="6"><v>0.75</v></c><c r="C2" s="7"><v>12</v></c><c r="D2" s="10"><v>1</v></c><c r="E2" s="1"><f>A1+1</f><v>45001</v></c></row>',
        ].join('');
        const [sheet] = importedSheets(
            xlsxFixture({ sheets: [{ data }], styles: STYLES, strings: STRINGS, colors: OFFICE_COLORS }),
        );
        expect(cellsOf(sheet)).toMatchObject({
            '0_0': { v: 45000, fa: 'MM-dd-yy' },
            '0_1': { v: 45000.5, fa: 'yyyy-MM-dd' },
            '0_2': { v: 1234.5, fa: '"€"#,##0.00' },
            '0_3': { v: 45000.75, fa: 'd/M/yyyy h:mm' },
            '1_0': { v: 0.125, fa: '0.00%' },
            '1_1': { v: 0.75, fa: 'h:mm:ss' },
            '1_2': { v: 12, fa: '@' },
            '1_3': { v: 1, fa: 'dd/MM/yyyy' },
            '1_4': { v: 45001, fa: 'MM-dd-yy' },
        });
    });

    test("a 1904 workbook's dates", () => {
        const data =
            '<row r="1"><c r="A1" s="1"><v>43538</v></c><c r="B1" s="10"><v>0</v></c><c r="C1"><v>43538</v></c></row>';
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [{ data }],
                styles: STYLES,
                colors: OFFICE_COLORS,
                workbookPr: '<workbookPr date1904="1"/>',
            }),
        );
        // A date's serial counts from 1900, as Eigen's do; a number that is no date stays as written.
        expect(sheet.cells).toEqual([
            [0, 0, { v: 45000 }],
            [0, 1, { v: 1462 }],
            [0, 2, { v: 43538 }],
        ]);
    });

    test('looks and borders, on cells with values and on styled cells beside them', () => {
        const data = [
            '<row r="1"><c r="A1" s="3" t="s"><v>0</v></c><c r="B1" s="4" t="s"><v>5</v></c><c r="C1" s="5"><v>0.5</v></c><c r="D1" s="8"/><c r="E1" s="9"/><c r="F1" s="11" t="s"><v>5</v></c></row>',
            '<row r="2"><c r="A2" s="0"><v>1</v></c><c r="B2" s="9" t="s"><v>2</v></c><c r="C2" s="7"><v>3</v></c><c r="E2" s="2"/></row>',
        ].join('');
        const [sheet] = importedSheets(
            xlsxFixture({ sheets: [{ data }], styles: STYLES, strings: STRINGS, colors: OFFICE_COLORS }),
        );
        const cells = cellsOf(sheet);
        const thinRed = { bdl: { style: 1, color: '#FF0000' }, bdr: { style: 8, color: '#4472C4' } };
        expect(cells).toMatchObject({
            '0_0': {
                bl: 1,
                it: 1,
                fs: 14,
                ff: 'Inter',
                fc: '#1F4E79',
                bg: '#FFFF00',
                v: 'Name',
                ...thinRed,
                bdt: { style: 4, color: '#000000' },
                bdb: { style: 7, color: '#000000' },
            },
            // Accent 1, Darker 25% by ECMA-376's luminance shift: Excel's swatch rounds it to #305496.
            '0_1': { un: 1, cl: 1, fs: 20, ff: 'Source Serif 4', fc: '#2F5597', bg: '#DBDBDB', ht: 0, vt: 0, tb: '2' },
            '0_2': {
                fs: 9,
                ff: 'JetBrains Mono',
                fc: '#F4B183',
                bg: '#00B050',
                ht: 2,
                vt: 1,
                rt: 45,
                fa: '0.00%',
                bdd: { style: 1, color: '#0000FF' },
            },
            '1_1': { bl: 1, it: 1, fs: 14, ...thinRed },
            '1_2': { ht: 1, rt: 'vertical', fa: '@' },
        });
        // A styled cell with no value keeps its look when it shows: a fill, a font color or a border.
        expect(cells['0_3']).toEqual({ fs: 11, ff: 'Inter', fc: '#000000', bg: '#FFFF00' });
        expect(cells['0_4']).toEqual({
            bl: 1,
            it: 1,
            fs: 14,
            ff: 'Inter',
            fc: '#1F4E79',
            ...thinRed,
            bdt: { style: 4, color: '#000000' },
            bdb: { style: 7, color: '#000000' },
        });
        expect(cells['1_4']).toEqual({ fs: 11, ff: 'Inter', fc: '#000000', fa: 'yyyy-MM-dd' });
    });

    test('row heights, hidden rows, and the heights of wrapped and large text', () => {
        const data = [
            '<row r="1" ht="30" customHeight="1"><c r="A1"><v>1</v></c></row>',
            '<row r="2"><c r="A2" s="11" t="s"><v>5</v></c></row>',
            '<row r="3" hidden="1"><c r="A3"><v>3</v></c></row>',
            '<row r="5" spans="1:2" ht="21" customHeight="1" hidden="true"><c r="B5"><v>5</v></c></row>',
            '<row r="7"><c r="A7" s="4" t="s"><v>3</v></c></row>',
        ].join('');
        const [sheet] = importedSheets(
            xlsxFixture({ sheets: [{ data }], styles: STYLES, strings: STRINGS, colors: OFFICE_COLORS }),
        );
        // Custom heights in points to pixels; wrapped and large text grows its row, 58 lines of 20 pt to Excel's tallest,
        // and a line break in 20 pt Times New Roman takes three lines of a 64 px column in Source Serif 4.
        expect(sheet.rows).toEqual([
            [[0, 0], { size: 40, custom: 1 }],
            [[1, 1], { size: 545 }],
            [[2, 2], { hidden: 1 }],
            [[4, 4], { size: 28, custom: 1, hidden: 1 }],
            [[6, 6], { size: 97 }],
        ]);
    });

    test('rows of one height and flag are one span, and a look covers its own rows alone', () => {
        const data = [
            '<row r="1" ht="30" customHeight="1"><c r="A1" s="8"><v>1</v></c></row>',
            '<row r="2" ht="30" customHeight="1"/><row r="3" ht="30" customHeight="1"/>',
            '<row r="4" ht="30" customHeight="1" hidden="1"/>',
            '<row r="6"><c r="A6" s="8"><v>2</v></c></row>',
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], styles: STYLES, colors: OFFICE_COLORS }));
        expect(sheet.rows).toEqual([
            [[0, 2], { size: 40, custom: 1 }],
            [[3, 3], { size: 40, custom: 1, hidden: 1 }],
        ]);
        expect([lookAt(sheet, 'A1').bg, lookAt(sheet, 'A3').bg, lookAt(sheet, 'A6').bg]).toEqual([
            '#FFFF00',
            undefined,
            '#FFFF00',
        ]);
    });

    test("a row at the sheet's own default height stores none, and the sheet keeps the default", () => {
        const data =
            '<row r="1" ht="12.75"><c r="A1"><v>1</v></c></row><row r="2" ht="15"><c r="A2"><v>2</v></c></row>';
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [{ data, before: '<sheetFormatPr defaultColWidth="10" defaultRowHeight="12.75"/>' }],
            }),
        );
        expect(sheet.fields).toMatchObject({ defaultColWidth: 70, defaultRowHeight: 17 });
        expect(sheet.rows).toEqual([[[1, 1], { size: 20 }]]);
    });

    // A height without customHeight is the one Excel fitted the row to when it saved, so the reader fits only a row
    // the file gives no height.
    test('a height the file gives is kept over wrapped text that would fit the row taller, custom or not', () => {
        const text = `<is><t>${'A long wrapped sentence. '.repeat(20)}</t></is>`;
        const data = [
            `<row r="1" ht="15" customHeight="1"><c r="A1" s="11" t="inlineStr">${text}</c></row>`,
            `<row r="2" ht="15"><c r="A2" s="11" t="inlineStr">${text}</c></row>`,
            `<row r="3" ht="30"><c r="A3" s="11" t="inlineStr">${text}</c></row>`,
            `<row r="4"><c r="A4" s="11" t="inlineStr">${text}</c></row>`,
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], styles: STYLES, colors: OFFICE_COLORS }));
        expect(sheet.rows).toEqual([
            [[0, 0], { custom: 1 }],
            [[2, 2], { size: 40 }],
            [[3, 3], { size: 545 }],
        ]);
    });

    // A height the user set by hand is customHeight: the row keeps it on an edit, as Excel keeps it, so it carries the
    // line's `custom`, at the default height too. A height Excel fitted carries none, so an edit refits the row.
    test('a customHeight row is custom, at the default height too, and a row of another flag is its own span', () => {
        const data = [
            '<row r="1" ht="15" customHeight="1"/>',
            '<row r="2" ht="15"/>',
            '<row r="3" ht="30" customHeight="1"/>',
            '<row r="4" ht="30"/>',
            '<row r="5" ht="30" customHeight="true"/>',
            '<row r="6" ht="0" customHeight="1"/>',
            '<row r="7" customHeight="1"/>',
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }] }));
        expect(sheet.rows).toEqual([
            [[0, 0], { custom: 1 }],
            [[2, 2], { size: 40, custom: 1 }],
            [[3, 3], { size: 40 }],
            [[4, 4], { size: 40, custom: 1 }],
            [[5, 5], { hidden: 1 }],
        ]);
    });

    test('a row the fit makes as tall as the default stores none', () => {
        // One line of 14 pt is Google's 23 px, the 17.25 pt default's.
        const styles = styleSheet({
            fonts: ['<font><sz val="14"/><name val="Calibri"/></font>'],
            xfs: ['<xf numFmtId="0" fontId="1" fillId="0" borderId="0"><alignment wrapText="1"/></xf>'],
        });
        const data = rowsXml([['A1', 'short', 1]]);
        const before = '<sheetFormatPr defaultRowHeight="17.25"/>';
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data, before }], styles }));
        expect(sheet.fields.defaultRowHeight).toBe(23);
        expect(sheet.rows).toEqual([]);
    });

    // LibreOffice refits a row that isn't custom to its largest run, and so does the reader: 24 pt in a Calibri 11 sheet.
    test("a rich run larger than the Normal font grows its row, as the cell's own font does", () => {
        const strings = ['<r><t>small </t></r><r><rPr><sz val="24"/></rPr><t>large</t></r>'];
        const data = '<row r="1"><c r="A1" t="s"><v>0</v></c></row>';
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], strings }));
        expect(sheet.rows).toEqual([[[0, 0], { size: 38 }]]);
    });

    test('an empty wrapped cell grows no row, as LibreOffice draws it at the default', () => {
        // A colored font, so the reader keeps the look without a value.
        const styles = styleSheet({
            fonts: ['<font><sz val="11"/><color rgb="FF333399"/><name val="Calibri"/></font>'],
            xfs: ['<xf numFmtId="0" fontId="1" fillId="0" borderId="0"><alignment wrapText="1"/></xf>'],
        });
        const [sheet] = importedSheets(
            xlsxFixture({ sheets: [{ data: '<row r="1"><c r="A1" s="1"/></row>' }], styles }),
        );
        expect(lookAt(sheet, 'A1')).toMatchObject({ tb: '2', fc: '#333399' });
        expect(sheet.rows).toEqual([]);
    });

    // Excel, LibreOffice and Google Sheets fit a row to an empty cell's font too; Eigen's row fit counts only text, so
    // an edit beside it would shrink the row again.
    test('an empty cell in a font larger than the Normal font grows no row', () => {
        // A colored font, so the reader keeps the look without a value.
        const styles = styleSheet({
            fonts: ['<font><sz val="24"/><color rgb="FF333399"/><name val="Calibri"/></font>'],
            xfs: ['<xf numFmtId="0" fontId="1" fillId="0" borderId="0"/>'],
        });
        const data = '<row r="1"><c r="A1" s="1"/></row><row r="2" ht="15" customHeight="1"><c r="A2" s="1"/></row>';
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], styles }));
        expect(sheet.rows).toEqual([[[1, 1], { custom: 1 }]]);
    });

    test('columns, frozen panes, gridlines and the filter', () => {
        const data =
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>1</v></c></row><row r="2"><c r="C2" s="11" t="s"><v>5</v></c></row>';
        const sheets = (before: string, after: string) => ({ data, before, after });
        const [first, second, third] = importedSheets(
            xlsxFixture({
                sheets: [
                    sheets(
                        '<sheetViews><sheetView showGridLines="0" tabSelected="1" workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="C4" sqref="C4"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="30.7109375" customWidth="1"/><col min="2" max="2" width="4" hidden="1" customWidth="1"/><col min="3" max="5" width="12.5" customWidth="1"/><col min="8" max="16384" width="9.140625" hidden="1"/></cols>',
                        '<autoFilter ref="A1:B9"/>',
                    ),
                    sheets(
                        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozenSplit"/></sheetView></sheetViews><cols><col min="4" max="4" width="0" hidden="1"/><col min="2" max="3" width="40"/></cols>',
                        '<autoFilter ref="$B$1:$C$2"><filterColumn colId="0"><filters><filter val="1"/></filters></filterColumn></autoFilter>',
                    ),
                    sheets(
                        '<sheetViews><sheetView workbookViewId="0"><pane xSplit="2400" ySplit="1200" topLeftCell="C5"/></sheetView></sheetViews>',
                        '',
                    ),
                ],
                styles: STYLES,
                strings: STRINGS,
                colors: OFFICE_COLORS,
            }),
        );
        expect(first.fields).toMatchObject({ grid: 0, frozenRows: 2, frozenColumns: 1 });
        expect(first.records.filter).toEqual({ 'sheet-0': { rect: [0, 0, 8, 1] } });
        // Calibri 11's 7 px digit: Excel draws these at 215, 28, 87 and 64 px.
        expect(first.columns).toEqual([
            [[0, 0], { size: 215 }],
            [[1, 1], { size: 28, hidden: 1 }],
            [[2, 4], { size: 87 }],
            [[7, 16383], { size: 64, hidden: 1 }],
        ]);
        expect(second.fields).toMatchObject({ frozenRows: 1 });
        expect(second.records.filter).toEqual({ 'sheet-1': { rect: [0, 1, 1, 2] } });
        expect(second.columns).toEqual([
            [[1, 2], { size: 280 }],
            [[3, 3], { hidden: 1 }],
        ]);
        expect([third.fields.frozenRows, third.fields.frozenColumns]).toEqual([undefined, undefined]);
    });

    test("an Eigen export's widths count Inter's digit", () => {
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [
                    {
                        data: '<row r="1"><c r="A1"><v>1</v></c></row>',
                        before: '<cols><col min="1" max="2" width="11.11"/></cols>',
                    },
                ],
                styles: '<fonts><font><sz val="10"/><name val="Inter"/></font></fonts><cellXfs><xf/></cellXfs>',
            }),
        );
        expect(sheet.columns).toEqual([[[0, 1], { size: 100 }]]);
    });

    describe('a book Google Sheets wrote', () => {
        // Its theme's font scheme is "Sheets", and it has no app properties.
        const googleBook = (defaultColWidth: string, rels?: string) =>
            xlsxFixture({
                sheets: [
                    {
                        data: '<row r="1"><c r="A1"><v>1</v></c></row>',
                        before: `<sheetFormatPr customHeight="1" defaultColWidth="${defaultColWidth}" defaultRowHeight="15.75"/><cols><col customWidth="1" min="1" max="1" width="4.5"/><col customWidth="1" min="2" max="2" width="15.13"/><col customWidth="1" min="3" max="3" width="37.63"/></cols>`,
                    },
                ],
                styles: '<fonts><font><sz val="10.0"/><color rgb="FF000000"/><name val="Arial"/><scheme val="minor"/></font></fonts><cellXfs><xf/></cellXfs>',
                theme: `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Sheets"><a:themeElements><a:clrScheme name="Sheets">${OFFICE_COLORS}</a:clrScheme><a:fontScheme name="Sheets"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Arial"/><a:cs typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
                rels,
            });

        test('draws a width w at 8w - 1 px, as Google does, its default column too', () => {
            const [sheet] = importedSheets(googleBook('12.63'));
            expect(sheet.fields.defaultColWidth).toBe(100);
            expect(sheet.columns).toEqual([
                [[0, 0], { size: 35 }],
                [[1, 1], { size: 120 }],
                [[2, 2], { size: 300 }],
            ]);
        });

        test('an older one, whose 100 px default column reads 14.43, counts a 7 px digit', () => {
            const [sheet] = importedSheets(googleBook('14.43'));
            expect(sheet.fields.defaultColWidth).toBe(100);
            expect(sheet.columns).toEqual([
                [[0, 0], { size: 31 }],
                [[1, 1], { size: 105 }],
                [[2, 2], { size: 262 }],
            ]);
        });

        test('saved again by another program, which adds its app properties, draws as Excel does', () => {
            const app =
                '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>';
            const [sheet] = importedSheets(googleBook('12.63', app));
            expect(sheet.fields.defaultColWidth).toBe(88);
            expect(sheet.columns).toEqual([
                [[0, 0], { size: 31 }],
                [[1, 1], { size: 106 }],
                [[2, 2], { size: 263 }],
            ]);
        });
    });

    test('merges, with values, looks and borders on their cells', () => {
        const data = [
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="8"/><c r="D1" s="3" t="s"><v>1</v></c><c r="E1"><v>7</v></c></row>',
            '<row r="2"><c r="A2" s="9"/><c r="B2"/><c r="E2" t="s"><v>0</v></c></row>',
            '<row r="5"><c r="F5" s="9"/></row>',
        ].join('');
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [
                    {
                        data,
                        after: '<mergeCells count="4"><mergeCell ref="A1:B2"/><mergeCell ref="D1:D3"/><mergeCell ref="F5:H5"/><mergeCell ref="A7:C8"/></mergeCells>',
                    },
                ],
                styles: STYLES,
                strings: STRINGS,
                colors: OFFICE_COLORS,
            }),
        );
        expect(Object.values(sheet.records.merge ?? {})).toEqual([
            { rect: [0, 0, 1, 1] },
            { rect: [0, 3, 2, 3] },
            { rect: [4, 5, 4, 7] },
            { rect: [6, 0, 7, 2] },
        ]);
        // Each cell keeps its own value and the look it shows; a merge past the cells is a record alone.
        const cells = cellsOf(sheet);
        expect(cells).toMatchObject({
            '0_0': { v: 'Name' },
            '0_1': { bg: '#FFFF00' },
            '1_0': { bl: 1, bdl: { style: 1, color: '#FF0000' } },
            '0_3': { v: ' padded ' },
            '4_5': { bl: 1, bdl: { style: 1, color: '#FF0000' } },
        });
        expect(cells['1_4']?.v).toBe('Name');
        // The rest is style 0, the fixture's Calibri 11, as bands.
        const shown = Object.entries(cells).filter(([, place]) => JSON.stringify(place) !== '{"fs":11}');
        expect(shown.map(([key]) => key).sort()).toEqual(['0_0', '0_1', '0_3', '0_4', '1_0', '1_4', '4_5']);
    });

    test('hyperlinks, external and to places in the workbook, on cells with values and on styled cells', () => {
        const data = [
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>0</v></c><c r="D1" s="8"/></row>',
            '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="inlineStr"><is><t>to Data</t></is></c><c r="C2" t="s"><v>4</v></c></row>',
        ].join('');
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Data',
                        data,
                        after: `<hyperlinks><hyperlink ref="A1" r:id="rId1" tooltip="tip"/><hyperlink ref="B1" r:id="rId2"/><hyperlink ref="C1" location="'Second sheet'!B2" display="go"/><hyperlink ref="D1" location="Data!A1"/><hyperlink ref="A2" location="Data"/><hyperlink ref="B2:C2" location="'Second sheet'"/></hyperlinks>`,
                    },
                    { name: 'Second sheet', data: '<row r="2"><c r="B2"><v>1</v></c></row>' },
                ],
                styles: STYLES,
                strings: STRINGS,
                colors: OFFICE_COLORS,
                parts: [{ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: SHEET_RELS }],
            }),
        );
        expect(linksOf(sheet)).toEqual({
            '0_0': { type: 'webpage', address: 'https://example.com/a?b=1&c=2' },
            '0_1': { type: 'webpage', address: 'mailto:someone@example.com' },
            '0_2': { type: 'range', ref: { sheet: 'sheet-1', rect: [1, 1, 1, 1] } },
            '0_3': { type: 'range', ref: { sheet: 'sheet-0', rect: [0, 0, 0, 0] } },
            '1_0': { type: 'sheet', sheet: 'sheet-0' },
            '1_1': { type: 'sheet', sheet: 'sheet-1' },
        });
    });

    test("a link to a sheet the workbook doesn't have leaves its cell plain text, counted", () => {
        const { sheets, warnings } = importedBook(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Data',
                        data: '<row r="1"><c r="A1" t="inlineStr"><is><t>to Gone</t></is></c></row>',
                        after: `<hyperlinks><hyperlink ref="A1" location="'Gone'!B2"/><hyperlink ref="B1" location="Gone"/></hyperlinks>`,
                    },
                ],
            }),
        );
        expect(sheets[0].cells).toEqual([[0, 0, { v: 'to Gone' }]]);
        expect(warnings).toEqual([{ code: 'links-dropped', count: 2 }]);
    });

    test('hidden sheets import hidden, and tab colors as the editor stores them', () => {
        const tab = (color: string) => `<sheetPr><tabColor ${color}/></sheetPr>`;
        const sheets = importedSheets(
            xlsxFixture({
                sheets: [
                    { name: 'Red', before: tab('rgb="FFFF0000"') },
                    { name: 'Hidden', state: 'hidden', before: tab('theme="4" tint="0.39997558519241921"') },
                    { name: 'Very hidden', state: 'veryHidden', before: tab('indexed="10"') },
                ],
                colors: OFFICE_COLORS,
            }),
        );
        expect(sheets.map(({ fields: { name, hide, color } }) => ({ name, hide, color }))).toEqual([
            { name: 'Red', hide: undefined, color: '#FF0000' },
            { name: 'Hidden', hide: 1, color: '#8FAADC' },
            // An indexed color is none.
            { name: 'Very hidden', hide: 1, color: undefined },
        ]);
    });

    // Excel refuses to hide every sheet, and the editor opens on a sheet it shows.
    test('a workbook that hides every sheet shows its first', () => {
        const sheets = importedSheets(
            xlsxFixture({
                sheets: [
                    { name: 'One', state: 'hidden' },
                    { name: 'Two', state: 'veryHidden' },
                ],
            }),
        );
        expect(sheets.map(({ fields }) => fields.hide)).toEqual([undefined, 1]);
    });

    test('a workbook with no styles, theme or shared strings', () => {
        const sheets = importedSheets(
            xlsxFixture({
                sheets: [
                    { data: '<row r="1"><c r="A1"><v>1</v></c><c r="B1" t="inlineStr"><is><t>x</t></is></c></row>' },
                    {},
                ],
            }),
        );
        expect(sheets.map(({ fields, cells }) => ({ name: fields.name, cells }))).toEqual([
            {
                name: 'Sheet1',
                cells: [
                    [0, 0, { v: 1 }],
                    [0, 1, { v: 'x' }],
                ],
            },
            { name: 'Sheet2', cells: [] },
        ]);
    });
});

// A row the file leaves unsized is as tall as its text in Google Sheets, whose line depends on the font's size alone,
// never shorter than the sheet's default row, which follows the Normal font (xf 0's) when the file names none.
describe("the reader's row heights against the Normal font", () => {
    // A workbook whose xf 0 wears `normal` and xf 1 `font`, wrapped when asked.
    function book(normal: string, data: string, { before = '', font = normal, wrap = false } = {}) {
        const styles = [
            `<fonts count="2"><font>${normal}</font><font>${font}</font></fonts>`,
            '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
            '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
            `<xf numFmtId="0" fontId="1" fillId="0" borderId="0">${wrap ? '<alignment wrapText="1"/>' : ''}</xf></cellXfs>`,
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data, before }], styles }));
        return sheet;
    }
    const CALIBRI_11 = '<sz val="11"/><name val="Calibri"/>';
    const CALIBRI_12 = '<sz val="12"/><name val="Calibri"/>';
    const ARIAL_10 = '<sz val="10"/><name val="Arial"/>';
    const PARAGRAPH =
        'belong[ing] to this so-called genre of “serious games”: these games frame refugee issues by letting the player taste life as a refugee. Refugee games have the potential to convince the player of the veracity of a certain point of view or the necessity of a behavioral change. (Raessens, 2015, p. 245) Navarro-Remesal and Pérez Zapata see interface games as particularly apt to present the point of view of refugees: Although practical calls to action are often included, the general focus is on performing the refugee, living from their perspective for a brief time, and blurring the barriers between their world and ours. Our phones become their phones. They talk to us via (fake) streaming. We make choices as them. (2019, p. 15)';
    const PLAIN_ROWS = rowsXml([
        ['A1', 'one'],
        ['A2', 2],
        ['B3', 'three'],
    ]);

    // Excel's 15 pt is Calibri 11's: 12 pt fits 16.4 pt, and Arial 8 Excel's own 11.25 pt.
    test('without a default of its own, the default row follows the Normal font', () => {
        expect(book(CALIBRI_11, '').fields.defaultRowHeight).toBe(20);
        expect(book(CALIBRI_12, '').fields.defaultRowHeight).toBe(22);
        expect(book('<sz val="8"/><name val="Arial"/>', '').fields.defaultRowHeight).toBe(15);
        // Without a readable size the Normal font is Excel's 11 pt.
        expect(book('<name val="Calibri"/>', '').fields.defaultRowHeight).toBe(20);
    });

    test('a cell in the Normal font grows no row, with the default the file names or the one it follows', () => {
        const named = book(CALIBRI_12, PLAIN_ROWS, { before: '<sheetFormatPr defaultRowHeight="15.75"/>' });
        expect(named.fields.defaultRowHeight).toBe(21);
        expect(named.rows).toEqual([]);
        expect(book(CALIBRI_12, PLAIN_ROWS).rows).toEqual([]);
        expect(lookAt(named, 'A1').fs).toBe(12);
    });

    // Measured in Google Sheets on a file of each: the owner's workbook draws a 22 pt Arial title at 35 px and a 25 pt
    // Helvetica Neue one at 39, and every face of one size draws alike, whatever the Normal font and the default row.
    test("a larger font fits Google Sheets' row for its size, in any face", () => {
        const data = rowsXml([
            ['A1', 'big', 1],
            ['A2', 'plain'],
        ]);
        const fitted = (normal: string, before: string, font: string) =>
            book(normal, data, { before: `<sheetFormatPr defaultRowHeight="${before}"/>`, font }).rows;
        expect(fitted(ARIAL_10, '15.75', '<sz val="22"/><name val="Arial"/>')).toEqual([[[0, 0], { size: 35 }]]);
        expect(fitted(ARIAL_10, '15.75', '<sz val="25"/><name val="Helvetica Neue"/>')).toEqual([
            [[0, 0], { size: 39 }],
        ]);
        for (const face of ['Arial', 'Calibri', 'Times New Roman', 'Verdana'])
            expect(fitted(CALIBRI_11, '15', `<sz val="24"/><name val="${face}"/>`)).toEqual([[[0, 0], { size: 38 }]]);
        expect(fitted(ARIAL_10, '12.75', '<sz val="14"/><name val="Arial"/>')).toEqual([[[0, 0], { size: 23 }]]);
        // Google draws 57 px here: the rule is a pixel short at 16, 18 and 36 pt.
        expect(fitted(CALIBRI_11, '15', '<sz val="36"/><name val="Calibri"/>')).toEqual([[[0, 0], { size: 56 }]]);
    });

    // Excel's tallest row is 409 pt, 545 px: its largest font, a forged size past it, and a Normal font that size too.
    test("no row fits taller than Excel's tallest", () => {
        const data = rowsXml([['A1', 'huge', 1]]);
        expect(book(CALIBRI_11, data, { font: '<sz val="1e308"/><name val="Calibri"/>' }).rows).toEqual([
            [[0, 0], { size: 545 }],
        ]);
        expect(book('<sz val="1e308"/>', '').fields.defaultRowHeight).toBe(545);
        const lines = `<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>${'line\n'.repeat(100)}</t></is></c></row>`;
        expect(book(CALIBRI_11, lines, { wrap: true }).rows).toEqual([[[0, 0], { size: 545 }]]);
    });

    // A roomy default holds a title it fits: a zenodo survey's 49.8 pt rows under 9.5 pt Arial hold a 36 pt title's
    // 57 px, and Eigen's 15 pt rows under its 10 pt Inter an 11 pt cell's 19 px, while 20 pt grows to 33.
    test('a default row taller than a font needs holds it', () => {
        const roomy = book('<sz val="9.5"/><name val="Arial"/>', rowsXml([['A1', 'title', 1]]), {
            before: '<sheetFormatPr defaultRowHeight="49.8"/>',
            font: '<b/><sz val="36"/><name val="Roboto"/>',
        });
        expect(roomy.fields.defaultRowHeight).toBe(66);
        expect(roomy.rows).toEqual([]);
        const before = '<sheetFormatPr defaultRowHeight="15" customHeight="1"/>';
        const inter = '<sz val="10"/><name val="Inter"/>';
        expect(book(inter, rowsXml([['A1', 'eleven', 1]]), { before, font: CALIBRI_11 }).rows).toEqual([]);
        const large = book(inter, rowsXml([['A1', 'large', 1]]), { before, font: '<sz val="20"/><name val="Inter"/>' });
        expect(large.fields.defaultRowHeight).toBe(20);
        expect(large.rows).toEqual([[[0, 0], { size: 33 }]]);
    });

    test('a smaller font never shrinks a row below the default', () => {
        const sheet = book(CALIBRI_11, rowsXml([['A1', 'small', 1]]), { font: '<sz val="8"/><name val="Calibri"/>' });
        expect(sheet.rows).toEqual([]);
    });

    // Google draws n lines of 11 pt at 18n + 1 px, of 10 pt at 16n + 1 and of 24 pt at 37n + 1, in any face.
    test("a wrapped cell is Google Sheets' line for its size per line, and a pixel", () => {
        const strings = ['<t>one\ntwo\nthree</t>'];
        const styles = [
            `<fonts count="1"><font>${CALIBRI_11}</font></fonts>`,
            '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>',
            '<borders count="1"><border/></borders>',
            '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment wrapText="1"/></xf></cellXfs>',
        ].join('');
        const data = '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c></row>';
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], styles, strings }));
        expect(sheet.rows).toEqual([[[0, 0], { size: 55 }]]);
        const four = '<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>a\nb\nc\nd</t></is></c></row>';
        expect(book(ARIAL_10, four, { wrap: true }).rows).toEqual([[[0, 0], { size: 65 }]]);
        const three = '<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>a\nb\nc</t></is></c></row>';
        const large = book(ARIAL_10, three, { wrap: true, font: '<sz val="24"/><name val="Arial"/>' });
        expect(large.rows).toEqual([[[0, 0], { size: 112 }]]);
    });

    // The owner's hiring overview, written by Google Sheets: broken between words, 97 characters take three lines of a
    // 301 px column, as the grid paints them in Inter, so the row is 3 × 16 + 1 px.
    test('a wrapped cell breaks between words, and a word longer than a line takes the lines it needs', () => {
        const text = 'Doorontwikkeling UX ligt nu stil, 1 volle FTE in Budget, waarvan 75% doorontwikkeling + redesign';
        const data = [
            `<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row>`,
            `<row r="2"><c r="A2" s="1" t="inlineStr"><is><t>a ${'x'.repeat(120)}</t></is></c></row>`,
            // A full line's trailing spaces pass its end onto a line of their own, which draws nothing.
            `<row r="3"><c r="A3" s="1" t="inlineStr"><is><t xml:space="preserve">${'x'.repeat(40)}   </t></is></c></row>`,
        ].join('');
        const sheet = book(ARIAL_10, data, {
            before: '<sheetFormatPr defaultRowHeight="12.75"/><cols><col min="1" max="1" width="43" customWidth="1"/></cols>',
            wrap: true,
        });
        expect(sheet.rows).toEqual([
            [[0, 0], { size: 49 }],
            [[1, 1], { size: 65 }],
        ]);
    });

    // Spaces between, before and after words and empty paragraphs, walked without splitting the text.
    test('runs of spaces open no line, and every line break opens one', () => {
        const cell = (text: string) =>
            `<row r="1"><c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c></row>`;
        const lines = (text: string) => book(ARIAL_10, cell(text), { wrap: true }).rows[0]?.[1].size;
        expect(lines(`${' '.repeat(5000)}a${' '.repeat(5000)}`)).toBeUndefined();
        expect(lines('a\n\n  b  \n')).toBe(65);
        expect(lines(`${'word '.repeat(10)}\n${'x'.repeat(30)} y`)).toBe(225);
        expect(lines('a\r\nb')).toBe(33);
    });

    // The grid paints in Inter what Arial styles. The owner's hiring overview, written by Google Sheets: its note takes
    // five lines of a 305 px column, and the row 5 × 16 + 1 px shows them all.
    test('a wrapped cell counts its lines in the advances of the face the grid paints', () => {
        const note =
            'Voor combinatie van KRP, AI transformatie en doorontwikkeling (JAVA is nieuwe tech stack).\nAanvullend met 2e FTE doorgroei worden vanuit bestaande doorontwikkeling team/ monks.';
        const fitted = (text: string, width: number, font = ARIAL_10) => {
            const data = `<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row>`;
            const before = `<sheetFormatPr defaultRowHeight="12.75"/><cols><col min="1" max="1" width="${width}" customWidth="1"/></cols>`;
            return book(ARIAL_10, data, { before, font, wrap: true }).rows[0]?.[1].size;
        };
        expect(fitted(note, 43.63)).toBe(81);
        // A note from a zenodo survey, one paragraph of 731 characters: Chromium paints it in 21 lines of a 245 px
        // column.
        expect(fitted(PARAGRAPH, 35)).toBe(337);
        // Bold Inter is wider: in 320 px a sentence fits one line, and its bold takes two.
        const sentence = 'Deadline for the final budget review of the project';
        expect(fitted(sentence, 45.71)).toBeUndefined();
        expect(fitted(sentence, 45.71, '<b/><sz val="10"/><name val="Arial"/>')).toBe(33);
        // Courier New paints in JetBrains Mono, wider still.
        expect(fitted('Hours planned per week', 24.29)).toBeUndefined();
        expect(fitted('Hours planned per week', 24.29, '<sz val="10"/><name val="Courier New"/>')).toBe(33);
        // A space that passes a full line of 301 px starts the next, and a word too long for the rest of it breaks there.
        expect(fitted(`${'x'.repeat(40)}i ${'m'.repeat(51)}`, 43)).toBe(65);
        // ...and keeps the word before it on its line.
        expect(fitted(`${'x'.repeat(20)} ${'x'.repeat(19)}ii ${'m'.repeat(50)}`, 43)).toBe(49);
        // A line breaks after a wide character, such as a dash, as after a space.
        expect(fitted(`${'x'.repeat(24)}\u2014${'x'.repeat(52)}`, 43)).toBe(49);
        // The hyphen too, as Excel and Chrome break after it.
        expect(fitted(`${'x'.repeat(24)}-${'x'.repeat(52)}`, 43)).toBe(49);
        // A word in another script wraps whole, as a Latin one: no letter of it is a break.
        expect(fitted(`${'x'.repeat(30)} ${'ж'.repeat(12)} ${'ж'.repeat(12)}`, 43)).toBe(49);
    });

    // Each run of a rich text counts in its own face and size, as the grid paints it.
    test("a rich text's runs count in their own faces", () => {
        const strings = [
            '<r><rPr><sz val="12"/></rPr><t xml:space="preserve">Hours planned </t></r><r><rPr><sz val="12"/><name val="Courier New"/></rPr><t>per week</t></r>',
            '<r><rPr><sz val="12"/></rPr><t>Hours planned per week</t></r>',
        ];
        const data =
            '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c></row><row r="2"><c r="A2" s="1" t="s"><v>1</v></c></row>';
        const styles = [
            `<fonts count="1"><font>${ARIAL_10}</font></fonts>`,
            '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>',
            '<borders count="1"><border/></borders>',
            '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment wrapText="1"/></xf></cellXfs>',
        ].join('');
        const before =
            '<sheetFormatPr defaultRowHeight="12.75"/><cols><col min="1" max="1" width="27.43" customWidth="1"/></cols>';
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data, before }], styles, strings }));
        // In 192 px the words in Courier New take a second line of 12 pt, and the same words in Inter fit one.
        expect(sheet.rows).toEqual([
            [[0, 0], { size: 39 }],
            [[1, 1], { size: 20 }],
        ]);
    });

    // A 30 pt glyph is 18 px wide, past the 12 px column, which still holds one a line.
    test('a column narrower than one character holds a character a line', () => {
        const sheet = book(CALIBRI_11, '<row r="1"><c r="A1" s="1" t="inlineStr"><is><t>abc</t></is></c></row>', {
            before: '<cols><col min="1" max="1" width="1" customWidth="1"/></cols>',
            font: '<sz val="30"/><name val="Calibri"/>',
            wrap: true,
        });
        expect(sheet.rows).toEqual([[[0, 0], { size: 139 }]]);
    });

    // Eigen's writer names its own Inter 10 in black as the Normal font, so a rich string's plain run, which wears its
    // cell's font, carries none it didn't write; the default row still fits the 10 pt the file names.
    test("a rich string's plain run in a plain cell carries only what the Normal font changes", () => {
        const strings = ['<r><t xml:space="preserve">plain </t></r><r><rPr><b/></rPr><t>bold</t></r>'];
        const data = '<row r="1"><c r="A1" t="s"><v>0</v></c></row>';
        const read = (normal: string) => {
            const styles = [
                `<fonts count="1"><font>${normal}</font></fonts>`,
                '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>',
                '<borders count="1"><border/></borders>',
                '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellXfs>',
            ].join('');
            const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], styles, strings }));
            return sheet;
        };
        const eigen = read('<sz val="10"/><color rgb="FF000000"/><name val="Inter"/>');
        expect(cellsOf(eigen)['0_0'].s).toEqual([{ v: 'plain ' }, { v: 'bold', bl: 1 }]);
        expect(eigen.fields.defaultRowHeight).toBe(18);
        expect(cellsOf(read(CALIBRI_12))['0_0'].s?.[0]).toEqual({ v: 'plain ', fs: 12 });
    });

    // An untrusted file may name a Normal font it doesn't hold among more fonts than any Excel writes.
    test("a Normal font out of range among 64,000 fonts is Excel's 11 pt", () => {
        const fonts = '<font><sz val="30"/><name val="Arial"/></font>'.repeat(64_000);
        const styles = [
            `<fonts count="64000">${fonts}</fonts>`,
            '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>',
            '<borders count="1"><border/></borders>',
            '<cellXfs count="1"><xf numFmtId="0" fontId="99999" fillId="0" borderId="0"/></cellXfs>',
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data: PLAIN_ROWS }], styles }));
        expect(sheet.fields.defaultRowHeight).toBe(20);
        expect(sheet.rows).toEqual([]);
        expect(lookAt(sheet, 'A1')).toEqual({});
    });
});

// A column's style and a custom-format row's dress the cells the file leaves out, the row's over the column's, and a
// cell the file writes wears its own style, style 0 when it names none, as Excel shows them. They land as bands.
describe("the reader's row and column looks", () => {
    // A style past 0 spells out the fixture's Calibri 11; style 0 keeps the size Eigen's plain look lacks.
    const FONT = { ff: 'Inter', fs: 11 };
    const PLAIN = { fs: 11 };
    const RED = { ...FONT, bg: '#FF0000' };
    const BLUE = { ...FONT, bg: '#0000FF' };
    const GREEN = { ...FONT, bg: '#00FF00' };
    const styles = styleSheet({
        fills: ['FFFF0000', 'FF0000FF', 'FF00FF00'].map(
            (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/></patternFill></fill>`,
        ),
        xfs: [2, 3, 4].map((fill) => `<xf numFmtId="0" fontId="0" fillId="${fill}" borderId="0" applyFill="1"/>`),
    });
    // Each sheet loads, so its bands are ones the workbook reads.
    const sheetOf = (before: string, data: string) => {
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data, before }], styles }));
        computed([sheet]);
        return sheet;
    };

    test('a column style dresses every cell of its columns the file leaves out', () => {
        const sheet = sheetOf(
            '<cols><col min="2" max="3" style="1"/><col min="5" max="5" width="20" customWidth="1" style="2"/><col min="7" max="8" style="1"/></cols>',
            '<row r="1"><c r="A1"><v>1</v></c><c r="C1" s="3"><v>3</v></c></row>',
        );
        expect([lookAt(sheet, 'A1'), lookAt(sheet, 'B1'), lookAt(sheet, 'C1'), lookAt(sheet, 'C2')]).toEqual([
            PLAIN,
            RED,
            GREEN,
            RED,
        ]);
        expect([lookAt(sheet, 'B1048576'), lookAt(sheet, 'D1'), lookAt(sheet, 'E9'), lookAt(sheet, 'F1')]).toEqual([
            RED,
            PLAIN,
            BLUE,
            PLAIN,
        ]);
        expect([lookAt(sheet, 'H5'), lookAt(sheet, 'I5')]).toEqual([RED, PLAIN]);
        expect(sheet.bands).toEqual([
            0, 1, 0, 1, 1, 1, 0, 2, 2, 2, 0, 3, 1, 2, 3, 1, 0, 1, 4, 1, 0, 4, 5, 1, 0, 1, 6, 1, 0, 2, 8, 1, 0, 1,
        ]);
        expect(sheet.columns).toEqual([[[4, 4], { size: 140 }]]);
    });

    test('a row style dresses its row only when the row marks it custom', () => {
        const sheet = sheetOf(
            '',
            '<row r="3" s="2" customFormat="1"><c r="A3" s="2"><v>1</v></c><c r="C3" s="3"/></row><row r="4" s="1"><c r="A4"><v>2</v></c></row><row r="5" s="1" customFormat="1"/><row r="6" s="1" customFormat="1"/><row r="7" s="2" customFormat="1"/>',
        );
        expect([lookAt(sheet, 'A2'), lookAt(sheet, 'A3'), lookAt(sheet, 'C3'), lookAt(sheet, 'XFD3')]).toEqual([
            PLAIN,
            BLUE,
            GREEN,
            BLUE,
        ]);
        expect([lookAt(sheet, 'A4'), lookAt(sheet, 'B5'), lookAt(sheet, 'XFD6'), lookAt(sheet, 'B7')]).toEqual([
            PLAIN,
            RED,
            RED,
            BLUE,
        ]);
        // Neighbouring rows of one look are one run.
        expect(sheet.bands).toEqual([
            0, 6, 0, 3, 2, 1, 3, 3, 4, 2, 6, 1, 7, 3, 2, 6, 0, 3, 2, 4, 3, 3, 4, 2, 6, 1, 7, 3, 3, 6, 0, 3, 2, 1, 3, 3,
            4, 2, 6, 1, 7, 3,
        ]);
        expect(sheet.cells).toEqual([
            [2, 0, { v: 1 }],
            [3, 0, { v: 2 }],
        ]);
    });

    test("where a row style crosses a column style the row's wins, and a cell's own style wins over both", () => {
        const sheet = sheetOf(
            '<cols><col min="2" max="2" style="1"/></cols>',
            '<row r="3" s="2" customFormat="1"><c r="A3" s="0"><v>1</v></c></row><row r="5"><c r="B5" s="0"/><c r="C5" s="3"/></row><row r="7" customFormat="1"><c r="B7"><v>4</v></c></row>',
        );
        expect([lookAt(sheet, 'A3'), lookAt(sheet, 'B3'), lookAt(sheet, 'C3'), lookAt(sheet, 'B2')]).toEqual([
            PLAIN,
            BLUE,
            BLUE,
            RED,
        ]);
        expect([lookAt(sheet, 'B4'), lookAt(sheet, 'B5'), lookAt(sheet, 'B6'), lookAt(sheet, 'C5')]).toEqual([
            RED,
            PLAIN,
            RED,
            GREEN,
        ]);
        // A custom-format row of style 0 is plain over the column's look.
        expect([lookAt(sheet, 'B7'), lookAt(sheet, 'C7'), lookAt(sheet, 'B8')]).toEqual([PLAIN, PLAIN, RED]);
    });

    test('a cell the file leaves out wears its row or column style, and a cell written without a style is style 0', () => {
        const sheet = sheetOf(
            '<cols><col min="2" max="2" style="1"/></cols>',
            '<row r="1"><c r="B1"><v>1</v></c><c r="C1"><v>2</v></c></row><row r="3" s="2" customFormat="1"><c r="A3"><v>3</v></c><c r="B3"/></row><row r="4"><c r="B4"/></row>',
        );
        expect([lookAt(sheet, 'B1'), lookAt(sheet, 'B2'), lookAt(sheet, 'B4'), lookAt(sheet, 'B5')]).toEqual([
            PLAIN,
            RED,
            PLAIN,
            RED,
        ]);
        expect([lookAt(sheet, 'A3'), lookAt(sheet, 'B3'), lookAt(sheet, 'C3'), lookAt(sheet, 'C1')]).toEqual([
            PLAIN,
            PLAIN,
            BLUE,
            PLAIN,
        ]);
    });

    test("a cell left out wears a date column's format, and a number written without a style is General", () => {
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [
                    {
                        data: '<row r="1"><c r="A1"><v>45000</v></c></row>',
                        before: '<cols><col min="1" max="1" style="1"/></cols>',
                    },
                ],
                styles: styleSheet({ xfs: ['<xf numFmtId="14" fontId="0" fillId="0" borderId="0"/>'] }),
            }),
        );
        expect(lookAt(sheet, 'A1').fa).toBeUndefined();
        expect(lookAt(sheet, 'A2').fa).toBe('MM-dd-yy');
    });
});

describe("the reader's rules", () => {
    // Every row holds A to D, so the span the clamp counts from is the same for both: rows and cells as written.
    const data = Array.from(
        { length: 10 },
        (_, r) =>
            `<row r="${r + 1}">${['A', 'B', 'C', 'D'].map((column, c) => `<c r="${column}${r + 1}"><v>${r * 4 + c}</v></c>`).join('')}</row>`,
    ).join('');
    const DXFS = `<dxfs count="4"><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf><dxf><font><b/><color theme="4" tint="0.4"/></font></dxf><dxf><fill><patternFill patternType="solid"><fgColor rgb="FF00B050"/><bgColor rgb="FF00B050"/></patternFill></fill></dxf><dxf><fill><patternFill patternType="none"><bgColor rgb="FFFF0000"/></patternFill></fill><font><color theme="1"/></font></dxf></dxfs>`;

    test('conditional formats of every family, their dxfs and their order', () => {
        const rule = (attributes: string, inner = '') => `<cfRule ${attributes}>${inner}</cfRule>`;
        const formula = (...texts: string[]) => texts.map((text) => `<formula>${text}</formula>`).join('');
        const formats = [
            `<conditionalFormatting sqref="A1:A10">${[
                rule('type="cellIs" dxfId="0" priority="3" operator="greaterThan"', formula('10')),
                rule('type="cellIs" dxfId="1" priority="1" operator="lessThanOrEqual"', formula('"5%"')),
                rule('type="cellIs" dxfId="2" priority="2" operator="between"', formula('2', '"x"')),
                rule('type="cellIs" dxfId="3" priority="4" operator="notEqual"', formula('$B$1')),
                rule('type="cellIs" dxfId="0" priority="5" operator="notBetween"', formula('$B$1', 'C2*2')),
            ].join('')}</conditionalFormatting>`,
            `<conditionalFormatting sqref="B2:B4 D2:D4 A7:A8">${[
                rule('type="expression" dxfId="1" priority="6"', formula('SUM(B2:$C$3)&gt;2')),
                rule(
                    'type="containsText" dxfId="0" priority="7" operator="containsText" text="ab"',
                    formula('NOT(ISERROR(SEARCH("ab",B2)))'),
                ),
                rule(
                    'type="notContainsText" dxfId="2" priority="8" operator="notContains" text="z"',
                    formula('ISERROR(SEARCH("z",B2))'),
                ),
                rule(
                    'type="beginsWith" dxfId="2" priority="9" operator="beginsWith" text="a"',
                    formula('LEFT(B2,LEN("a"))="a"'),
                ),
                rule('type="timePeriod" dxfId="3" priority="10" timePeriod="today"', formula('FLOOR(B2,1)=TODAY()')),
                rule('type="containsBlanks" dxfId="3" priority="11"', formula('LEN(TRIM(B2))=0')),
            ].join('')}</conditionalFormatting>`,
            `<conditionalFormatting sqref="C1:C10">${[
                rule('type="top10" dxfId="0" priority="12" rank="3"'),
                rule('type="top10" dxfId="0" priority="13" percent="1" bottom="1" rank="20"'),
                rule('type="aboveAverage" dxfId="1" priority="14"'),
                rule('type="aboveAverage" dxfId="1" priority="15" aboveAverage="0"'),
                rule('type="duplicateValues" dxfId="2" priority="16"'),
                rule('type="uniqueValues" dxfId="2" priority="17"'),
                rule(
                    'type="colorScale" priority="18"',
                    '<colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFF8696B"/><color theme="5" tint="-0.25"/></colorScale>',
                ),
                rule(
                    'type="colorScale" priority="19"',
                    '<colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale>',
                ),
                rule(
                    'type="dataBar" priority="20"',
                    '<dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar>',
                ),
                rule(
                    'type="iconSet" priority="21"',
                    '<iconSet iconSet="3Arrows"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet>',
                ),
                rule('type="expression" dxfId="9" priority="22"', formula('C1&gt;0')),
            ].join('')}</conditionalFormatting>`,
        ].join('');
        const [sheet, plain] = importedSheets(
            xlsxFixture({
                sheets: [{ data, after: formats }, { data }],
                styles: `<fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs>${DXFS}`,
                colors: OFFICE_COLORS,
            }),
        );
        // Excel's priority 1 last, as a later rule wins in the editor; an icon set, which it can't hold, is left out.
        const rules = ruleList(sheet.records.conditionalFormat);
        expect(rules.map((rule): string => ('conditionName' in rule ? rule.conditionName : rule.type))).toEqual([
            ...['formula', 'dataBar', 'colorGradation', 'colorGradation', 'duplicateValue', 'duplicateValue'],
            ...['belowAverage', 'aboveAverage', 'last10_percent', 'top10'],
            ...['formula', 'formula', 'formula', 'formula', 'textContains', 'formula'],
            ...['formula', 'formula', 'greaterThan', 'between', 'lessThanOrEqual'],
        ]);
        expect(rules[0]).toEqual({
            type: 'default',
            ranges: [[0, 2, 9, 2]],
            look: {},
            conditionName: 'formula',
            conditionValue: ['=RC>0'],
        });
        expect(rules.slice(1, 4)).toEqual([
            { type: 'dataBar', ranges: [[0, 2, 9, 2]], color: '#638EC6' },
            {
                type: 'colorGradation',
                ranges: [[0, 2, 9, 2]],
                stops: [
                    { color: '#F8696B', at: 'min' },
                    { color: '#FFEB84', at: { percentile: 50 } },
                    { color: '#63BE7B', at: 'max' },
                ],
            },
            // Accent 2, Darker 25%, which Excel's swatch rounds to #C65911.
            {
                type: 'colorGradation',
                ranges: [[0, 2, 9, 2]],
                stops: [
                    { color: '#F8696B', at: 'min' },
                    { color: '#C55A11', at: 'max' },
                ],
            },
        ]);
        expect(rules[10]).toMatchObject({
            ranges: [
                [1, 1, 3, 1],
                [1, 3, 3, 3],
                [6, 0, 7, 0],
            ],
            look: { fc: '#000000' },
            conditionValue: ['=LEN(TRIM(RC))=0'],
        });
        expect(rules[8]).toMatchObject({
            look: { fc: '#9C0006', bg: '#FFC7CE' },
            conditionValue: ['20'],
        });
        expect(plain.records.conditionalFormat).toBeUndefined();
    });

    test('validations of every type, their messages, overlaps and whole columns', () => {
        const validation = (attributes: string, ...formulas: string[]) =>
            `<dataValidation ${attributes}>${formulas.map((text, index) => `<formula${index + 1}>${text}</formula${index + 1}>`).join('')}</dataValidation>`;
        const validations = `<dataValidations>${[
            validation('type="list" allowBlank="1" sqref="E1:E2000"', '"Yes,No"'),
            validation(
                'type="list" allowBlank="1" showInputMessage="1" prompt="Pick one" showErrorMessage="1" sqref="A1:B2"',
                '$D$1:$D$10',
            ),
            validation('type="list" sqref="A3"', "'Second sheet'!$A$1:$A$4"),
            validation('type="list" sqref="A4"', 'NamedRange'),
            validation('type="whole" sqref="B3:B5" showErrorMessage="1" errorStyle="warning"', '1', '10'),
            validation('type="decimal" operator="greaterThan" sqref="C3"', '2.5'),
            validation('type="textLength" operator="lessThanOrEqual" sqref="C4"', '5'),
            validation('type="date" sqref="C5"', '45292', '45657'),
            validation('type="date" operator="greaterThanOrEqual" sqref="C6"', '45458'),
            validation('type="whole" operator="greaterThan" sqref="C7"', '$B$1'),
            validation('type="custom" sqref="C8"', 'C8&gt;0'),
            validation('type="list" sqref="A1:XFD1"', '"wide"'),
            validation('type="list" sqref="F1:F1048576 H3"', '"tall"'),
        ].join('')}</dataValidations>`;
        const [sheet, plain] = importedSheets(
            xlsxFixture({
                sheets: [
                    { data, after: validations },
                    { name: 'Second sheet', data },
                ],
            }),
        );
        const at = (key: string) => {
            const [r, c] = key.split('_').map(Number);
            return rulesByCellAt(sheet, r, c);
        };
        const listOf = (...texts: string[]): DataValidationRule => ({
            type: 'list',
            options: texts.map((text) => ({ text })),
        });
        const expected: Record<string, DataValidationRule> = {
            // The later rule wins a cell two name.
            '0_4': listOf('wide'),
            '1_4': listOf('Yes', 'No'),
            '1_1': {
                type: 'list',
                source: { sheet: 'sheet-0', rect: [0, 3, 9, 3] },
                reject: 1,
                help: 'Pick one',
            },
            '2_0': { type: 'list', source: { sheet: 'sheet-1', rect: [0, 0, 3, 0] } },
            '4_1': { type: 'number', kind: 'whole', condition: 'between', values: [1, 10] },
            '2_2': { type: 'number', condition: 'greaterThan', values: [2.5] },
            '3_2': { type: 'length', condition: 'lessThanOrEqual', values: [5] },
            '4_2': { type: 'date', condition: 'between', values: [45292, 45657] },
            '5_2': { type: 'date', condition: 'greaterThanOrEqual', values: [45458] },
            '2_7': listOf('tall'),
        };
        for (const [key, rule] of Object.entries(expected)) expect(at(key)).toEqual(rule);
        // A named range and a reference operand have no literal to hold; a custom formula has no editor rule.
        for (const key of ['3_0', '6_2', '7_2']) expect(at(key)).toBeUndefined();
        // A whole column or row is kept whole, past the cells, as Excel stores it.
        expect(at('1999_4')).toEqual(listOf('Yes', 'No'));
        expect(at('2000_4')).toBeUndefined();
        expect(at('1048575_5')).toEqual(listOf('tall'));
        expect(at('0_16383')).toEqual(listOf('wide'));
        expect(Object.keys(sheet.records.validation ?? {})).toHaveLength(10);
        expect(plain.records.validation).toBeUndefined();
    });

    test('whole sheets: rules beside merges, links and columns, a merge past the cells widening the span', () => {
        const after = [
            '<mergeCells><mergeCell ref="A1:B1"/><mergeCell ref="E12:F13"/></mergeCells>',
            '<conditionalFormatting sqref="A1:D10"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>20</formula></cfRule></conditionalFormatting>',
            '<conditionalFormatting sqref="C1:C10"><cfRule type="expression" dxfId="1" priority="2"><formula>MOD(C1,2)=0</formula></cfRule></conditionalFormatting>',
            '<dataValidations><dataValidation type="list" allowBlank="1" sqref="D1:D2000"><formula1>"a,b"</formula1></dataValidation><dataValidation type="whole" operator="between" sqref="B2:B4"><formula1>1</formula1><formula2>9</formula2></dataValidation></dataValidations>',
            '<hyperlinks><hyperlink ref="C2" location="\'Second sheet\'!A1"/></hyperlinks>',
        ].join('');
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [
                    { data, before: '<cols><col min="1" max="2" width="15" customWidth="1"/></cols>', after },
                    { name: 'Second sheet', data },
                ],
                styles: `<fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs>${DXFS}`,
                colors: OFFICE_COLORS,
            }),
        );
        expect(ruleList(sheet.records.conditionalFormat)).toMatchObject([
            { ranges: [[0, 2, 9, 2]], conditionValue: ['=MOD(RC,2)=0'] },
            { ranges: [[0, 0, 9, 3]], conditionName: 'greaterThan', conditionValue: ['20'] },
        ]);
        expect(linksOf(sheet)).toEqual({ '1_2': { type: 'range', ref: { sheet: 'sheet-1', rect: [0, 0, 0, 0] } } });
        expect(Object.values(sheet.records.merge ?? {})).toEqual([{ rect: [0, 0, 0, 1] }, { rect: [11, 4, 12, 5] }]);
        expect(Object.values(sheet.records.validation ?? {}).map(({ ranges }) => ranges)).toEqual([
            [[0, 3, 1999, 3]],
            [[1, 1, 3, 1]],
        ]);
    });
});

// The engine has no names, so the reader inlines each into the formulas and the list sources that use it.
describe("the reader's defined names", () => {
    const book = () =>
        importedBook(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Data',
                        data: rowsXml([
                            ['A1', 1],
                            ['A2', 2],
                            ['A3', 3],
                            ['B1', { formula: 'SUM(Sales)*rate', result: 12 }],
                            ['B2', { formula: '[1]Prices!Cost+External', result: 4 }],
                        ]),
                        after: '<dataValidations><dataValidation type="list" sqref="C1"><formula1>Colours</formula1></dataValidation></dataValidations>',
                    },
                    {
                        name: 'Lists',
                        data: rowsXml([
                            ['A1', 'Red'],
                            ['A2', 'Green'],
                        ]),
                    },
                ],
                definedNames:
                    '<definedName name="Sales">Data!$A$1:$A$3</definedName>' +
                    '<definedName name="Rate">1</definedName>' +
                    '<definedName name="Rate" localSheetId="0">2</definedName>' +
                    '<definedName name="Colours">Lists!$A$1:$A$2</definedName>' +
                    '<definedName name="External">[1]Prices!$B$1</definedName>',
            }),
        );

    test("a formula computes from the name's cells after an edit, and a list reads them", () => {
        const { sheets } = book();
        const [data] = sheets;
        expect(formulaAt(data, 'B1', sheets)).toBe('=SUM(Data!$A$1:$A$3)*2');
        expect(rulesByCell(data.records.validation)['0_2']).toEqual({
            type: 'list',
            source: { sheet: 'sheet-1', rect: [0, 0, 1, 0] },
        });
        // An edit to A1, and the sum the engine computes again rather than the value Excel saved.
        const workbook = computed(sheets);
        workbook.engine.setValue('sheet-0', 0, 0, 10);
        workbook.engine.recalc();
        expect(workbook.engine.valueOf('sheet-0', 0, 1)).toBe(30);
    });

    test("a color scale's limit reads the cell its name names", () => {
        const after =
            '<conditionalFormatting sqref="B1:B3"><cfRule type="colorScale" priority="1"><colorScale><cfvo type="num" val="Red"/><cfvo type="num" val="Red*2"/><color rgb="FFF8696B"/><color rgb="FF63BE7B"/></colorScale></cfRule></conditionalFormatting>';
        const { sheets, warnings } = importedBook(
            xlsxFixture({
                sheets: [
                    { name: 'Screen', after },
                    { name: 'Param', data: rowsXml([['B34', 5]]) },
                ],
                definedNames: '<definedName name="Red">Param!$B$34</definedName>',
            }),
        );
        expect(ruleList(sheets[0].records.conditionalFormat)).toEqual([
            {
                type: 'colorGradation',
                ranges: [[0, 1, 2, 1]],
                stops: [
                    { color: '#F8696B', at: { number: '=[sheet-1]!R34C2' } },
                    { color: '#63BE7B', at: { number: '=[sheet-1]!R34C2*2' } },
                ],
            },
        ]);
        expect(warnings).toEqual([]);
    });

    test('a name into another workbook stays as written and counts', () => {
        const { sheets, warnings } = book();
        expect(formulaAt(sheets[0], 'B2', sheets)).toBe('=[1]Prices!Cost+External');
        expect(warnings).toContainEqual({ code: 'names-dropped', count: 1 });
    });

    test('a name that stays shows the value Excel cached and writes it back, until an edit reaches it', () => {
        const data = rowsXml([
            ['A1', 3],
            ['B1', { formula: 'External*A1', result: 12 }],
        ]);
        const definedNames = '<definedName name="External">[1]Prices!$B$1</definedName>';
        const workbook = computed(importedSheets(xlsxFixture({ sheets: [{ data }], definedNames })));
        expect(workbook.engine.valueOf('sheet-0', 0, 1)).toBe(12);
        const [again] = importedSheets(exportXlsx(engineBook(workbook)));
        expect(cellsOf(again)['0_1']?.v).toBe(12);
        workbook.engine.setValue('sheet-0', 0, 0, 4);
        workbook.engine.recalc();
        expect(workbook.engine.valueOf('sheet-0', 0, 1)).toBe(NAME);
    });

    test('40,000 of them import, and a formula still finds its own', () => {
        const name = (i: number) => `Name${i}_${'x'.repeat(24)}`;
        const names = Array.from({ length: 40_000 }, (_, i) => `<definedName name="${name(i)}">${i}</definedName>`);
        const data = rowsXml([['A1', { formula: `${name(39_999)}*2`, result: 79_998 }]]);
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }], definedNames: names.join('') }));
        expect(formulaAt(sheet, 'A1')).toBe('=39999*2');
    });
});

// A table reference names rows of a table by #All, #Data, #Headers, #Totals or #This Row and its columns by name, on
// its own sheet or another; the reader reads each sheet's tables first and stores the plain range it names.
describe("the reader's tables", () => {
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const book = () =>
        importedBook(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Data',
                        data: rowsXml([
                            ['A1', 'Item'],
                            ['B1', 'Qty'],
                            ['C1', 'Unit price'],
                            ['A2', 'a'],
                            ['B2', 1],
                            ['C2', 10],
                            ['A3', 'b'],
                            ['B3', 2],
                            ['C3', 20],
                            ['A4', 'c'],
                            ['B4', 3],
                            ['C4', 30],
                            ['A5', 'Total'],
                            ['B5', { formula: 'SUBTOTAL(109,Sales[Qty])', result: 6 }],
                            ['D3', { formula: 'Sales[[#This Row],[Unit price]]*2', result: 40 }],
                            ['D7', { formula: 'Sales[[#This Row],[Unit price]]*2', result: 0 }],
                        ]),
                        after: '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>',
                    },
                    {
                        name: 'Report',
                        data: rowsXml([
                            ['A1', { formula: 'ROWS(Sales[#All])', result: 5 }],
                            ['A2', { formula: 'ROWS(sales[#Data])', result: 3 }],
                            ['A3', { formula: 'Sales[[#Headers],[Unit price]]', result: 'Unit price' }],
                            ['A4', { formula: 'Sales[[#Totals],[Qty]]', result: 6 }],
                            ['A5', { formula: 'VLOOKUP("b",Sales[#All],3,FALSE)', result: 20 }],
                            ['A6', { formula: 'SUM(Sales[[Qty]:[Unit price]])', result: 66 }],
                            ['A7', { formula: 'COLUMNS(Sales[[#Headers],[#Data]])', result: 3 }],
                            ['A8', { formula: 'SUM(Gone[Qty])+SUM(Sales[Missing])', result: 0 }],
                        ]),
                    },
                ],
                parts: [
                    {
                        name: 'xl/worksheets/_rels/sheet1.xml.rels',
                        data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/table" Target="../tables/table1.xml"/></Relationships>`,
                    },
                    {
                        name: 'xl/tables/table1.xml',
                        data: `<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Table1" displayName="Sales" ref="A1:C5" totalsRowCount="1"><autoFilter ref="A1:C4"/><tableColumns count="3"><tableColumn id="1" name="Item"/><tableColumn id="2" name="Qty" totalsRowFunction="sum"/><tableColumn id="3" name="Unit price"/></tableColumns></table>`,
                    },
                ],
            }),
        );

    test('each item and column computes the range Excel read, on its own sheet and another', () => {
        const { sheets } = book();
        const workbook = computed(sheets);
        const value = (sheet: number, row: number, column: number) =>
            workbook.engine.valueOf(`sheet-${sheet}`, row, column);
        expect([1, 2, 3, 4, 5, 6, 7].map((row) => value(1, row - 1, 0))).toEqual([5, 3, 'Unit price', 6, 20, 66, 3]);
        expect(value(0, 4, 1)).toBe(6);
        expect(value(0, 2, 3)).toBe(40);
        expect(formulaAt(sheets[1], 'A1', sheets)).toBe('=ROWS(Data!$A$1:$C$5)');
        expect(formulaAt(sheets[0], 'D3', sheets)).toBe('=$C3*2');
        // A table's part is read as the range it is, so one cell takes no @.
        expect(formulaAt(sheets[1], 'A3', sheets)).toBe('=Data!$C$1');
    });

    test('a table, a column or a row the file does not have stays as written', () => {
        const { sheets } = book();
        expect(formulaAt(sheets[1], 'A8', sheets)).toBe('=SUM(Gone[Qty])+SUM(Sales[Missing])');
        expect(formulaAt(sheets[0], 'D7', sheets)).toBe('=Sales[[#This Row],[Unit price]]*2');
    });

    // The tables of the second sheet, read from the first: a headerless one named apart from its display name, a
    // later one with that display name and two equal column names, one an external relationship points at and one
    // wider than its rectangle.
    const table = (name: string, display: string, ref: string, columns: string[], extra = '') =>
        `<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="${name}" displayName="${display}" ref="${ref}"${extra}><tableColumns count="${columns.length}">${columns.map((column, index) => `<tableColumn id="${index + 1}" name="${column}"/>`).join('')}</tableColumns></table>`;
    const rel = (id: number, target: string, mode = '') =>
        `<Relationship Id="rId${id}" Type="${R}/table" Target="${target}"${mode}/>`;
    const columns = (count: number) => Array.from({ length: count }, (_, index) => `c${index}`);
    const forged = () =>
        importedBook(
            xlsxFixture({
                sheets: [
                    {
                        name: 'Report',
                        data: rowsXml([
                            ['A1', { formula: 'SUM(Sales[c1])', result: 0 }],
                            ['A2', { formula: 'SUM(Table1[C0])', result: 0 }],
                            ['A3', { formula: 'SUM(Ext[c0])', result: 0 }],
                            ['A4', { formula: 'Edge[c1]+Edge[c6]', result: 0 }],
                            ['A5', { formula: 'SUM(Sales[c2])', result: 0 }],
                            ['A6', { formula: 'SUM(Later[C1])', result: 0 }],
                        ]),
                    },
                    { name: 'Facts', data: '' },
                ],
                parts: [
                    {
                        name: 'xl/worksheets/_rels/sheet2.xml.rels',
                        data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel(1, '../tables/table1.xml')}${rel(2, '../tables/table2.xml')}${rel(3, 'xl/tables/table3.xml', ' TargetMode="External"')}${rel(4, '../tables/table4.xml')}</Relationships>`,
                    },
                    {
                        name: 'xl/tables/table1.xml',
                        data: table('Table1', 'Sales', 'A1:B3', columns(3), ' headerRowCount="0"'),
                    },
                    { name: 'xl/tables/table2.xml', data: table('Later', 'sales', 'D1:F4', ['c0', 'c1', 'C1']) },
                    { name: 'xl/tables/table3.xml', data: table('Ext', 'Ext', 'H1:H4', columns(1)) },
                    { name: 'xl/tables/table4.xml', data: table('Edge', 'Edge', 'XFC1:XFD5', columns(8)) },
                ],
            }),
        ).sheets;

    test('a headerless table reads from its top row, by its name or its display name, the first of equal names', () => {
        const sheets = forged();
        expect(formulaAt(sheets[0], 'A1', sheets)).toBe('=SUM(Facts!$B$1:$B$3)');
        expect(formulaAt(sheets[0], 'A2', sheets)).toBe('=SUM(Facts!$A$1:$A$3)');
        expect(formulaAt(sheets[0], 'A6', sheets)).toBe('=SUM(Facts!$E$2:$E$4)');
        // Sales is two columns wide: its third column is none, though the later table named sales has one.
        expect(formulaAt(sheets[0], 'A5', sheets)).toBe('=SUM(Sales[c2])');
    });

    test('an external relationship is no table, and a column past the rectangle is no column', () => {
        const sheets = forged();
        expect(formulaAt(sheets[0], 'A3', sheets)).toBe('=SUM(Ext[c0])');
        // A plain formula reads one cell of each, as an Excel without dynamic arrays did.
        expect(formulaAt(sheets[0], 'A4', sheets)).toBe('=@Facts!$XFD$2:$XFD$5+@Edge[c6]');
    });
});

// Excel saves each formula's result, an error too, and a formula reading an error cell sees an error, as in Excel.
describe("the reader's errors", () => {
    const sheet1 = [
        '<row r="1"><c r="A1"><v>1</v></c>',
        '<c r="B1" t="e"><f>1/(A1-1)</f><v>#DIV/0!</v></c>',
        '<c r="C1" t="str"><f>IFERROR(B1,"none")</f><v>none</v></c>',
        '<c r="D1" t="b"><f>ISERROR(B1)</f><v>1</v></c>',
        '<c r="E1" t="e"><v>#N/A</v></c>',
        '<c r="F1" t="b"><f>ISNA(E1)</f><v>1</v></c>',
        '<c r="G1" t="inlineStr"><is><t>#N/A</t></is></c>',
        '<c r="H1" t="b"><f>ISNA(G1)</f><v>0</v></c></row>',
        '<row r="2"><c r="A2"><v>2</v></c>',
        '<c r="B2"><f>1/(A2-1)</f><v>1</v></c>',
        '<c r="C2"><f>IFERROR(B2,"none")</f><v>1</v></c>',
        '<c r="D2" t="b"><f>ISERROR(B2)</f><v>0</v></c></row>',
    ].join('');
    const sheet2 = '<row r="1"><c r="A1" t="b"><f>ISNA(Sheet1!E1)</f><v>1</v></c></row>';
    const sheets = () =>
        importedSheets(
            xlsxFixture({
                sheets: [
                    { name: 'Sheet1', data: sheet1 },
                    { name: 'Sheet2', data: sheet2 },
                ],
            }),
        );
    // A value as a cell shows it, an error as its text.
    const shown = (book: ReturnType<typeof computed>, sheet: string, row: number, column: number) => {
        const value = book.engine.valueOf(sheet, row, column);
        return typeof value === 'object' && value !== null ? value.text : value;
    };

    test('an error cell is one to the formulas that read it, on its sheet and another, and text that reads as one is not', () => {
        const read = sheets();
        expect(cellsOf(read[0])['0_4']).toEqual({ v: '#N/A', e: 1 });
        expect(cellsOf(read[0])['0_6']).toEqual({ v: '#N/A' });
        const book = computed(read);
        expect([1, 2, 3, 5, 7].map((column) => shown(book, 'sheet-0', 0, column))).toEqual([
            '#DIV/0!',
            'none',
            true,
            true,
            false,
        ]);
        expect(shown(book, 'sheet-1', 0, 0)).toBe(true);
    });

    test('a call of a function the engine lacks shows the value Excel cached and writes it back', () => {
        const data = [
            '<row r="1"><c r="A1"><v>3</v></c><c r="B1"><f>GETPIVOTDATA("URN",$A$1)</f><v>42</v></c>',
            '<c r="C1"><f>B1+1</f><v>43</v></c><c r="D1" t="e"><f>D6(21)</f><v>#REF!</v></c></row>',
        ].join('');
        const workbook = computed(importedSheets(xlsxFixture({ sheets: [{ data }] })));
        expect([1, 2, 3].map((column) => workbook.engine.valueOf('sheet-0', 0, column))).toEqual([42, 43, REF]);
        const [again] = importedSheets(exportXlsx(engineBook(workbook)));
        expect(cellsOf(again)['0_1']?.v).toBe(42);
        expect(cellsOf(again)['0_3']).toMatchObject({ v: '#REF!', e: 1 });
    });

    test('a formula whose cached result is empty text keeps it, and one with no result has none', () => {
        const data = [
            '<row r="1"><c r="A1" t="str"><f>IFERROR(SUM(OFFSET(B1,0,-1)),"")</f><v/></c>',
            '<c r="B1" t="str"><f>IF(1=1,"",1)</f><v></v></c>',
            '<c r="C1" t="str"><f>OFFSET(B1,0,1)</f></c>',
            '<c r="D1" t="str"><v></v></c></row>',
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }] }));
        const cells = cellsOf(sheet);
        expect(cells['0_0']?.v).toBe('');
        expect(formulaAt(sheet, 'A1')).toBe('=IFERROR(SUM(OFFSET(B1,0,-1)),"")');
        expect(cells['0_1']?.v).toBe('');
        expect(cells['0_2']?.v).toBeUndefined();
        expect(cells['0_3']).toBeUndefined();
    });

    test('a formula reading an error computes as Excel would after an edit', () => {
        // An edit to A2, and the formulas the engine computes again rather than the values Excel saved.
        const book = computed(sheets());
        book.engine.setValue('sheet-0', 1, 0, 1);
        book.engine.recalc();
        expect([1, 2, 3].map((column) => shown(book, 'sheet-0', 1, column))).toEqual(['#DIV/0!', 'none', true]);
    });
});

describe("the reader's formulas", () => {
    test("Excel's future functions lose their prefixes, in a shared formula's copies and a rule's formula too", () => {
        const data =
            '<row r="1"><c r="A1"><f>_xlfn.IFNA(B1,0)</f><v>0</v></c><c r="B1"><f t="shared" ref="B1:B2" si="0">_xlfn._xlws.SORT(C1:C2)</f></c></row><row r="2"><c r="B2"><f t="shared" si="0"/></c></row>';
        const after =
            '<conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>_xlfn.XLOOKUP(B1,A:A,C:C)+C1:C2&gt;0</formula></cfRule></conditionalFormatting>';
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data, after }] }));
        expect(formulaAt(sheet, 'A1')).toBe('=IFNA(B1,0)');
        // A plain formula is no spilled array: Excel shows the @ before a function that may answer many cells.
        expect(formulaAt(sheet, 'B2')).toBe('=@SORT(C2:C3)');
        const [rule] = ruleList(sheet.records.conditionalFormat);
        expect(rule).toMatchObject({ conditionName: 'formula' });
        expect(JSON.stringify(rule)).toContain('XLOOKUP(');
        expect(JSON.stringify(rule)).not.toContain('_xlfn');
        // A rule's formula is no cell's: it keeps a range where one value is wanted as written.
        expect(JSON.stringify(rule)).not.toContain('@');
    });

    test("a formula reads as Excel's dialect: its explicit @, its lambda's names, and the cell a legacy one read", () => {
        const data = [
            '<row r="1"><c r="A1"><v>1</v></c></row>',
            '<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f>A1:A3</f><v>2</v></c><c r="C2"><f>_xlfn.SINGLE(A1:A3)*10</f><v>20</v></c>',
            '<c r="D2"><f>_xlfn.LET(_xlpm.x,A1:A3,SUM(_xlpm.x))</f><v>6</v></c><c r="E2"><f>SUM(A1:A3)</f><v>6</v></c>',
            '<c r="F2"><f t="array" ref="F2:F4">A1:A3</f><v>1</v></c></row>',
            '<row r="3"><c r="A3"><v>3</v></c></row>',
        ].join('');
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }] }));
        expect(['B2', 'C2', 'D2', 'E2', 'F2'].map((ref) => formulaAt(sheet, ref))).toEqual([
            '=@A1:A3',
            '=@A1:A3*10',
            '=LET(x,A1:A3,SUM(x))',
            '=SUM(A1:A3)',
            '=A1:A3',
        ]);
        const book = computed([sheet]);
        expect([1, 2, 4].map((column) => book.engine.valueOf('sheet-0', 1, column))).toEqual([2, 20, 6]);
    });

    // Excel nests 64 deep; the legacy @ would be a 65th, so the formula keeps its range unintersected instead.
    test("a formula at Excel's deepest nesting reads in Excel's dialect, without the legacy @", () => {
        const formula = `${'ABS('.repeat(63)}_xlfn.IFNA(A1:A3,0)${')'.repeat(63)}`;
        const [sheet] = importedSheets(
            xlsxFixture({ sheets: [{ data: `<row r="1"><c r="B1"><f>${formula}</f></c></row>` }] }),
        );
        expect(formulaAt(sheet, 'B1')).toBe(`=${formula.replace('_xlfn.', '')}`);
    });

    // A stored formula counts its = too, so the longest <f> Excel writes is one character short of its limit. Before
    // a formula is read the bound is on its text as written, which inlined names can make shorter.
    test("a formula of Excel's longest length is kept, and a longer one is dropped with its value kept", () => {
        const formula = (length: number) => `LEN("${'a'.repeat(length - 7)}")`;
        const name = `Long${'g'.repeat(96)}`;
        const named = (length: number) => `${`${name}+`.repeat(80)}${formula(length - 80 * (name.length + 1))}`;
        const data = `<row r="1">${[
            formula(MAX_FORMULA_LENGTH - 1),
            formula(MAX_FORMULA_LENGTH),
            named(MAX_FORMULA_LENGTH),
            named(MAX_FORMULA_LENGTH + 1),
        ]
            .map((text, column) => `<c r="${'ABCD'[column]}1"><f>${text}</f><v>${column}</v></c>`)
            .join('')}</row>`;
        const definedNames = `<definedName name="${name}">1</definedName>`;
        const { sheets, warnings } = importedBook(xlsxFixture({ sheets: [{ data }], definedNames }));
        expect(formulaAt(sheets[0], 'A1')).toBe(`=${formula(MAX_FORMULA_LENGTH - 1)}`);
        expect(formulaAt(sheets[0], 'C1')).toStartWith('=1+1+');
        expect([cellsOf(sheets[0])['0_1'], cellsOf(sheets[0])['0_3']]).toEqual([{ v: 1 }, { v: 3 }]);
        expect(warnings).toEqual([{ code: 'formulas-dropped', count: 2 }]);
    });

    // A validation's formula is bounded as written; a format's formula, as a cell's, by its stored key with its =. The
    // list's options are short enough for a rule to hold, the last one padded to the length.
    test("a rule's formula of Excel's longest length is kept, and a longer one drops its rule", () => {
        const options = Array.from({ length: 819 }, (_, i) => String(i).padStart(9, '0')).join(',');
        const list = (length: number, row: number) =>
            `<dataValidation type="list" sqref="A${row}"><formula1>"${options.padEnd(length - 2, 'x')}"</formula1></dataValidation>`;
        const format = (length: number, row: number) =>
            `<conditionalFormatting sqref="A${row}"><cfRule type="expression" priority="${row}"><formula>LEN("${'a'.repeat(length - 7)}")</formula></cfRule></conditionalFormatting>`;
        const after = `${format(MAX_FORMULA_LENGTH - 1, 1)}${format(MAX_FORMULA_LENGTH, 2)}<dataValidations>${list(MAX_FORMULA_LENGTH, 1)}${list(MAX_FORMULA_LENGTH + 1, 2)}</dataValidations>`;
        const { sheets, warnings } = importedBook(xlsxFixture({ sheets: [{ after }] }));
        const { conditionalFormat, validation } = sheets[0].records;
        expect(ruleList(conditionalFormat).map(({ ranges }) => ranges)).toEqual([[[0, 0, 0, 0]]]);
        expect(ruleList(validation).map(({ ranges }) => ranges)).toEqual([[[0, 0, 0, 0]]]);
        expect(warnings).toEqual(
            expect.arrayContaining([
                { code: 'conditional-formats-dropped', count: 1 },
                { code: 'validations-dropped', count: 1 },
            ]),
        );
    });
});

// A result no edit can change comes in as a number like any other, so the import counts the cells that hold one.
describe("the reader's count of results that stay fixed", () => {
    const v = (ref: string, value: number) => `<c r="${ref}"><v>${value}</v></c>`;
    const f = (ref: string, formula: string, value: number) => `<c r="${ref}"><f>${formula}</f><v>${value}</v></c>`;
    const array = (ref: string, range: string, formula = 'A1:A4*2') =>
        `<c r="${ref}"><f t="array" ref="${range}">${formula}</f><v>2</v></c>`;
    const row = (r: number, ...cells: string[]) => `<row r="${r}">${cells.join('')}</row>`;
    const TOO_LONG = `SUM(A1:A2)${'+0'.repeat(MAX_FORMULA_LENGTH / 2)}`;
    const FIXED = 'results-fixed';
    const DROPPED = 'formulas-dropped';

    test.each<[string, string, [code: string, count: number][]]>([
        [
            'the cells an array formula fills past its first, over two columns',
            row(1, array('B1', 'B1:C2'), v('C1', 4), v('D1', 1)) +
                row(2, v('A2', 1), v('B2', 6), v('C2', 8)) +
                row(3, v('B3', 1), v('C3', 1)),
            [[FIXED, 3]],
        ],
        [
            "every result cell of a data table, its first and a lone one's too",
            row(1, '<c r="E1"><f t="dataTable" ref="E1:E3" dt2D="0" dtr="0" r1="A1"/><v>10</v></c>') +
                row(2, v('D2', 1), v('E2', 20)) +
                row(3, v('E3', 30), '<c r="G3"><f t="dataTable" ref="G3" r1="A1"/><v>1</v></c>'),
            [[FIXED, 4]],
        ],
        [
            'a formula over a span of sheets or another workbook, each copy of a shared one too',
            row(1, f('B1', 'SUM(Jan:Mar!A1)', 60), f('C1', '[1]Sheet1!A1*2', 8)) +
                row(2, '<c r="B2"><f t="shared" ref="B2:B3" si="0">SUM(Jan:Mar!A2)</f><v>1</v></c>') +
                row(3, '<c r="B3"><f t="shared" si="0"/><v>2</v></c>'),
            [[FIXED, 4]],
        ],
        [
            'a function only Google Sheets has, the first cell of what it fills and the cells below',
            row(1, f('B1', 'IFERROR(__xludf.DUMMYFUNCTION("QUERY(A1:A3)"),2.0)', 2)) +
                row(2, f('B2', 'IFERROR(__xludf.DUMMYFUNCTION("""COMPUTED_VALUE"""),3.0)', 3)),
            [[FIXED, 2]],
        ],
        [
            'a dropped array formula says so once, and its other cells stay fixed',
            row(1, array('B1', 'B1:B2', TOO_LONG)) + row(2, v('B2', 4)),
            [
                [DROPPED, 1],
                [FIXED, 1],
            ],
        ],
        [
            'a copy of a shared formula that was dropped, or that the file does not hold, is dropped too',
            row(1, `<c r="B1"><f t="shared" ref="B1:B3" si="0">${TOO_LONG}</f><v>3</v></c>`) +
                row(2, '<c r="B2"><f t="shared" si="0"/><v>4</v></c>') +
                row(3, '<c r="B3"><f t="shared" si="0"/><v>5</v></c>', '<c r="C3"><f t="shared" si="7"/><v>6</v></c>'),
            [[DROPPED, 4]],
        ],
        [
            'two ranges over one column reach as far as the longer, and a cell out of order is found too',
            row(1, array('B1', 'B1:B4')) +
                row(2, array('B2', 'B2:B3')) +
                row(4, v('B4', 1)) +
                row(3, v('B3', 1)) +
                row(5, v('B5', 1)),
            [[FIXED, 2]],
        ],
    ])('%s', (_name, data, expected) => {
        const { warnings } = importedBook(xlsxFixture({ sheets: [{ data }] }));
        expect(warnings).toEqual(expected.map(([code, count]) => expect.objectContaining({ code, count })));
    });

    test.each([
        ['values and formulas this build computes', row(1, v('A1', 1), f('B1', 'A1*2', 2))],
        ['an array formula of one cell', row(1, array('C1', 'C1', 'SUM(A1:A2*2)'), v('D1', 1)) + row(2, v('C2', 1))],
        ['a formula element without text', row(1, '<c r="A1"><f/><v>1</v></c>')],
        ['a lacking function that reads a cell', row(1, f('B1', 'NOSUCHFN(A1)', 9))],
        ['text that does not parse', row(1, f('B1', 'A1 A2 )(', 7))],
        [
            'an error, an empty text and a cell without a value',
            row(1, array('B1', 'B1:B4'), '<c r="C1" t="e"><f>[1]Sheet1!A1</f><v>#REF!</v></c>') +
                row(2, '<c r="B2" t="e"><v>#N/A</v></c>', '<c r="C2" t="str"><f>[1]Sheet1!A2</f><v></v></c>') +
                row(3, '<c r="B3" t="str"><v></v></c>', '<c r="C3"><f>[1]Sheet1!A3</f></c>') +
                row(4, '<c r="B4" t="s"><v>0</v></c>'),
        ],
        ['a range past the grid', row(1, array('B1', 'B1:B1048577')) + row(2, v('B2', 1))],
        ['a range that is none', row(1, array('B1', 'B1:'), array('C1', '')) + row(2, v('B2', 1), v('C2', 1))],
        ['a range of another sheet', row(1, array('B1', 'Other!B1:B2')) + row(2, v('B2', 1))],
        ['a range whose first cell is not the one that holds it', row(1, array('B1', 'A1:B2')) + row(2, v('B2', 1))],
    ])('counts none for %s', (_name, data) => {
        expect(importedBook(xlsxFixture({ sheets: [{ data }], strings: ['<t></t>'] })).warnings).toEqual([]);
    });

    test("a range is its own sheet's, and one sheet's count adds to the next", () => {
        const filled = { data: row(1, array('B1', 'B1:B9')) + row(2, v('B2', 1)) };
        const { warnings } = importedBook(xlsxFixture({ sheets: [filled, { data: row(3, v('B3', 1)) }, filled] }));
        expect(warnings).toEqual([{ code: FIXED, count: 2 }]);
    });
});

describe("the reader's output budget", () => {
    const refused = (bytes: Uint8Array) => {
        try {
            importedSheets(bytes);
        } catch (error) {
            if (error instanceof ApiError) return { status: error.status, message: error.message };
            throw error;
        }
        throw new Error('expected a refusal');
    };

    test('a shared string counts once per cell that shows it', () => {
        const length = 1_000_000;
        const cells = Math.ceil(MOST_TEXT / length) + 1;
        const data = Array.from(
            { length: cells },
            (_, r) => `<row r="${r + 1}"><c r="A${r + 1}" t="s"><v>0</v></c></row>`,
        ).join('');
        expect(refused(xlsxFixture({ sheets: [{ data }], strings: [`<t>${'x'.repeat(length)}</t>`] }))).toEqual({
            status: 413,
            message: 'This spreadsheet holds more text than Eigen can open',
        });
    });

    // The book weighs its columns by their last cell when it loads; the reader counts the cells it emits.
    test('a sheet costs its cells, not the grid they span', () => {
        const corners = `<row r="1"><c r="A1"><v>1</v></c></row><row r="2000"><c r="ALL2000"><v>1</v></c></row>`;
        expect(importedSheets(xlsxFixture({ sheets: [1, 2, 3].map(() => ({ data: corners })) }))).toHaveLength(3);
        const sheets = (count: number) => xlsxFixture({ sheets: Array.from({ length: count }, () => ({})) });
        expect(importedSheets(sheets(MAX_SHEETS))).toHaveLength(MAX_SHEETS);
        expect(refused(sheets(MAX_SHEETS + 1))).toEqual({
            status: 413,
            message: 'This spreadsheet is too large to import',
        });
    });

    // A copy was translated per cell, at about 3M characters a second: a 0.14 MB zip translated for 100 s.
    test("a shared formula's copies share its anchor's key, so a long one costs one read", () => {
        const anchor = Array.from({ length: 400 }, (_, index) => `A${index + 1}`).join('+');
        const copies = 4_000;
        let data = `<row r="1"><c r="B1"><f t="shared" ref="B1:B${copies + 1}" si="0">${anchor}</f></c></row>`;
        for (let r = 2; r <= copies + 1; r++) data += `<row r="${r}"><c r="B${r}"><f t="shared" si="0"/></c></row>`;
        const [sheet] = importedSheets(xlsxFixture({ sheets: [{ data }] }));
        expect(new Set(sheet.cells.map(([, , cell]) => cell.f)).size).toBe(1);
        expect(formulaAt(sheet, `B${copies + 1}`)?.startsWith(`=A${copies + 1}+A${copies + 2}+`)).toBe(true);
    });

    test('a formula that uses a defined name is walked within a budget of its own', () => {
        const formula = `Rate&"${'x'.repeat(8_000)}"`;
        const cells = Math.ceil(MAX_INLINED_TEXT / formula.length) + 1;
        const data = rowsXml(Array.from({ length: cells }, (_, r) => [`A${r + 1}`, { formula }]));
        const definedNames = '<definedName name="Rate">0.2</definedName>';
        expect(refused(xlsxFixture({ sheets: [{ data }], definedNames }))).toEqual({
            status: 413,
            message: 'This spreadsheet is too large to import',
        });
    });

    // Excel refuses two sheets of one name, in any case; a formula naming it means the first.
    test('a sheet named as an earlier one is numbered as Excel numbers a copy', () => {
        const sheets = importedSheets(
            xlsxFixture({
                sheets: [
                    { name: 'S', data: '<row r="1"><c r="A1"><f>s!A1+1</f><v>1</v></c></row>' },
                    { name: 's' },
                    { name: 'S (2)' },
                    { name: 'S' },
                ],
            }),
        );
        expect(sheets.map((sheet) => sheet.fields.name)).toEqual(['S', 's (3)', 'S (2)', 'S (4)']);
        expect(sheets[0].cells[0][2].f).toBe('=[sheet-0]!RC+1');
    });

    // A name with a colon is no name a formula can hold: `'A:B'!B1` is a span of sheets, in Excel too.
    test('a name Excel refuses is repaired, numbered within the length, and what names it follows', () => {
        const long = 'Quarterly revenue by region and year';
        const sheets = importedSheets(
            xlsxFixture({
                sheets: [
                    {
                        name: 'a/b',
                        data: `<row r="1"><c r="A1"><f>'A/B'!B1+'${long}'!A1+'a/b (2)'!A1</f><v>1</v></c></row>`,
                        after: `<hyperlinks><hyperlink ref="B1" location="'${long}'!A1"/><hyperlink ref="C1" location="'a/b (2)'"/></hyperlinks><conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>'a/b'!A1&gt;0</formula></cfRule></conditionalFormatting>`,
                    },
                    { name: long },
                    { name: long },
                    { name: 'a/b (2)' },
                    { name: "'quoted'" },
                    { name: 'a_b' },
                ],
            }),
        );
        const names = sheets.map((sheet) => sheet.fields.name);
        expect(names).toEqual([
            'a_b (2)',
            'Quarterly revenue by region and',
            'Quarterly revenue by region (2)',
            'a_b (2) (2)',
            'quoted',
            'a_b',
        ]);
        expect(names.every(isSheetName)).toBe(true);
        expect(formulaAt(sheets[0], 'A1', sheets)).toBe(
            "='a_b (2)'!B1+'Quarterly revenue by region and'!A1+'a_b (2) (2)'!A1",
        );
        // A link and a rule's key name the sheet by its id, so neither cares how it was repaired.
        expect(linksOf(sheets[0])).toEqual({
            '0_1': { type: 'range', ref: { sheet: sheets[1].id, rect: [0, 0, 0, 0] } },
            '0_2': { type: 'sheet', sheet: sheets[3].id },
        });
        expect(ruleList(sheets[0].records.conditionalFormat)[0]).toMatchObject({
            conditionValue: [`=[${sheets[0].id}]!RC>0`],
        });
    });

    test('a Greek name clashes in any case, its final sigma too, and ß never clashes with ss', () => {
        const names = ['ΟΔΟΣ', 'οδος', 'Straße', 'STRASSE'];
        const sheets = importedSheets(xlsxFixture({ sheets: names.map((name) => ({ name })) }));
        expect(sheets.map((sheet) => sheet.fields.name)).toEqual(['ΟΔΟΣ', 'οδος (2)', 'Straße', 'STRASSE']);
    });

    // Imported, a workbook of no sheets would replace a document's with none.
    test('a workbook without a sheet it can read is no xlsx file', () => {
        const fixture = xlsxFixture({ sheets: [{ data: '<row r="1"><c r="A1"><v>1</v></c></row>' }] });
        const zip = openZip(fixture);
        const without = writeZip(
            zip
                .names()
                .filter((name) => name !== 'xl/worksheets/sheet1.xml')
                .flatMap((name) => {
                    const data = zip.read(name);
                    return data ? [{ name, data }] : [];
                }),
        );
        expect(refused(without)).toEqual({ status: 400, message: 'Not a valid xlsx file' });
        expect(refused(xlsxFixture({ sheets: [] }))).toEqual({ status: 400, message: 'Not a valid xlsx file' });
    });

    test("the zip's and the XML's refusals speak of a spreadsheet", () => {
        expect(refused(new Uint8Array(64))).toEqual({ status: 400, message: 'Not a valid xlsx file' });
        expect(refused(buildDeclaredSizeBombZip('xl/worksheets/sheet1.xml', 300 * 1024 * 1024))).toEqual({
            status: 413,
            message: 'This spreadsheet is too large to import',
        });
        expect(refused(xlsxFixture({ sheets: [{ data: '<row r="1"><c r="A1"><v>1</v></row>' }] }))).toEqual({
            status: 400,
            message: 'Not a valid xlsx file',
        });
    });
});
