import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { ConditionalFormatRule, DataValidationRule, SheetValidation } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { ConditionalFormatRecord, Rect, ValidationRecord } from '@workspace/lib/sheets/ops';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom } from '@workspace/lib/test/sheet-runs';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { Book } from '@workspace/sheet/engine';
import { engineBook, loadBook } from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import { ApiError } from '../../lib/core/errors';
import type { XmlElement } from '../../lib/core/xml';
import { xmlChildren, xmlElements, xmlText } from '../../lib/core/xml';
import { readBook } from '../../lib/document/sheets';
import type { TransformWarning } from '../../lib/document/transform/protocol';
import { exportDocument } from '../../lib/export/export-document';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import { getHome } from '../../lib/home/get-home';
import { parseOoxml, SML_NS } from '../../lib/ooxml/ooxml';
import { openZip } from '../../lib/ooxml/zip';
import { cpuClock } from '../cpu-time';
import { seedDocumentMedia } from '../fixtures/golden-documents';
import {
    cellAt,
    formulaAt,
    importedSheets,
    linksOf,
    lookAt,
    placesOf,
    ruleList,
    rulesByCell,
} from '../fixtures/imported-sheets';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../fixtures/sheets-book';
import { formatsOf, validationsByCell } from '../fixtures/validations';
import { exportXlsx, rowsXml, styleSheet, xlsxFixture } from '../fixtures/xlsx';
import { rejectionOf } from '../rejection-test-helpers';
import { driveGet, drivePost, getTestContext, TEST_PNG_BYTES } from '../setup';

// The raw XML, for what the import doesn't read back: the form a part is written in.
function readZipEntry(bytes: Uint8Array, path: string): string {
    const data = openZip(bytes).read(path);
    if (!data) throw new Error(`${path} missing from workbook zip`);
    return new TextDecoder().decode(data);
}

// The committed regression net: every export feature must close the full loop back through the importer onto the
// engine encoding.
function roundTrip(book: Book): ListedSheet[] {
    return importedSheets(exportXlsx(book));
}

// The border sides each place of a sheet wears, keyed "r:c", the places without one left out.
function bordersOf(sheet: ListedSheet): Record<string, object> {
    return Object.fromEntries(
        [...placesOf(sheet)].flatMap(([key, { bdt, bdb, bdl, bdr, bdd }]) => {
            const sides = Object.fromEntries(
                Object.entries({ bdt, bdb, bdl, bdr, bdd }).filter(([, side]) => side !== undefined),
            );
            return Object.keys(sides).length === 0 ? [] : [[key, sides]];
        }),
    );
}

// The rows a sheet gives a height of their own.
function sizedRows(sheet: ListedSheet): ListedSheet['rows'] {
    return sheet.rows.filter(([, { size }]) => size !== undefined);
}

// A rule as the first sheet part writes it: its attributes, its formulas and, for a scale or a bar, its stops' types and
// colours.
type WrittenRule = { attributes: Record<string, string>; formulas: string[]; cfvos: string[]; colors: string[] };

function writtenRule(element: XmlElement): WrittenRule {
    const nested = xmlElements(element).flatMap((child) => xmlElements(child));
    return {
        attributes: element.attributes,
        formulas: xmlElements(element)
            .filter((child) => child.local.startsWith('formula'))
            .map(xmlText),
        cfvos: nested.filter((child) => child.local === 'cfvo').map((cfvo) => cfvo.attributes['type']),
        colors: nested.filter((child) => child.local === 'color').map((color) => color.attributes['rgb']),
    };
}

function writtenWorksheet(bytes: Uint8Array): XmlElement {
    const worksheet = parseOoxml(readZipEntry(bytes, 'xl/worksheets/sheet1.xml'));
    if (!worksheet) throw new Error('sheet1.xml unreadable');
    return worksheet;
}

// Each conditional format block's rules by its sqref.
function writtenFormats(bytes: Uint8Array): Map<string, WrittenRule[]> {
    return new Map(
        xmlChildren(writtenWorksheet(bytes), SML_NS, 'conditionalFormatting').map((block) => [
            block.attributes['sqref'],
            xmlChildren(block, SML_NS, 'cfRule').map(writtenRule),
        ]),
    );
}

// Each validation by its sqref.
function writtenValidations(bytes: Uint8Array): Map<string, WrittenRule> {
    const [validations] = xmlChildren(writtenWorksheet(bytes), SML_NS, 'dataValidations');
    return new Map(
        (validations ? xmlChildren(validations, SML_NS, 'dataValidation') : []).map((validation) => [
            validation.attributes['sqref'],
            writtenRule(validation),
        ]),
    );
}

// Fixture rules in the exact shape the importer emits, so round-trips can assert
// deep equality against the input.
function dvRule(
    partial: Partial<DataValidationRule> & Pick<DataValidationRule, 'type' | 'type2' | 'value1'>,
): DataValidationRule {
    return { value2: '', prohibitInput: false, hintShow: false, hintValue: '', ...partial };
}

// The book every server reader takes from a doc.
function bookOfDoc(doc: Y.Doc): Book {
    const workbook = readBook(doc);
    if (typeof workbook === 'string') throw new Error(workbook);
    return engineBook(workbook);
}

function rectOf(row: number[], column: number[]): Rect {
    return [row[0], column[0], row[1], column[1]];
}

type FormatList = Parameters<typeof formatsOf>[0];

function formatRecord(rule: ConditionalFormatRule): ConditionalFormatRecord {
    const ranges = rule.ranges.map(({ row, column }) => rectOf(row, column));
    if (rule.type === 'default') {
        const { format, conditionName, conditionValue, order } = rule;
        return { type: 'default', ranges, order, format, conditionName, conditionValue };
    }
    return { type: rule.type, ranges, order: rule.order, format: rule.format };
}

// The rules first to last as a sheet's records, under the ids f1, f2 and on.
function formatRecords(rules: FormatList): Record<string, ConditionalFormatRecord> {
    return Object.fromEntries(Object.entries(formatsOf(rules)).map(([id, rule]) => [id, formatRecord(rule)]));
}

function validationRecord({ ranges, order, rule }: SheetValidation): ValidationRecord {
    return { ranges: ranges.map(({ row, column }) => rectOf(row, column)), order, rule };
}

function validationRecords(validations: Record<string, SheetValidation>): Record<string, ValidationRecord> {
    return Object.fromEntries(
        Object.entries(validations).map(([id, validation]) => [id, validationRecord(validation)]),
    );
}

function cfSheet(rules: FormatList, cells: SheetSpec['cells']): SheetSpec {
    return { name: 'CF', cells, records: { conditionalFormat: formatRecords(rules) } };
}

describe("Excel's future functions", () => {
    test('are written with their prefixes, so Excel reads them as functions, and read back without', async () => {
        const buffer = exportXlsx(bookOf({ cells: { A1: '=IFNA(B1,0)', B1: '=SORT(C1:C2)+SUM(C1:C2)' } }));
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<f>_xlfn.IFNA(B1,0)</f>');
        expect(xml).toContain('<f t="array" ref="B1">_xlfn._xlws.SORT(C1:C2)+SUM(C1:C2)</f>');
        const [sheet] = importedSheets(buffer);
        expect([formulaAt(sheet, 'A1'), formulaAt(sheet, 'B1')]).toEqual(['=IFNA(B1,0)', '=SORT(C1:C2)+SUM(C1:C2)']);
    });
});

describe('Sheets xlsx export', () => {
    test('writes a fractional rotation as whole degrees, as the format allows only those', async () => {
        const book = bookOf({
            cells: { A1: 'up', A2: 'down', A3: 'near-up', A4: 'near-down' },
            looks: [
                ['A1', { rt: 45.5 }],
                ['A2', { rt: -45.4 }],
                ['A3', { rt: 1e-7 }],
                ['A4', { rt: -0.4 }],
            ],
        });
        const rotations = [...readZipEntry(exportXlsx(book), 'xl/styles.xml').matchAll(/textRotation="([^"]*)"/g)];
        expect(rotations.map(([, degrees]) => degrees)).toEqual(['46', '135']);
    });

    test('writes textRotation as Excel counts it, and the import reads the signed degrees back', async () => {
        const book = bookOf({
            cells: {
                A1: '45-up',
                A2: '90-up',
                A3: '45-down',
                A4: '90-down',
                A5: 'vertical',
                A6: 'rt-zero',
                A7: 'plain',
            },
            looks: [
                ['A1', { rt: 45 }],
                ['A2', { rt: 90 }],
                ['A3', { rt: -45 }],
                ['A4', { rt: -90 }],
                ['A5', { rt: 'vertical' }],
                ['A6', { rt: 0 }],
            ],
        });
        const buffer = exportXlsx(book);
        const rotations = [...readZipEntry(buffer, 'xl/styles.xml').matchAll(/textRotation="(\d+)"/g)];
        expect(rotations.map(([, degrees]) => degrees)).toEqual(['45', '90', '135', '180', '255']);
        const [sheet] = importedSheets(buffer);
        expect([1, 2, 3, 4, 5, 6, 7].map((row) => lookAt(sheet, `A${row}`).rt)).toEqual([
            45,
            90,
            -45,
            -90,
            'vertical',
            undefined,
            undefined,
        ]);
    });

    test('writes the font name when ff is a string', async () => {
        const book = bookOf({
            cells: { A1: 'georgia', A2: 'spaced' },
            looks: [
                ['A1', { ff: 'Georgia' }],
                ['A2', { ff: 'Times New Roman' }],
            ],
        });
        const xml = readZipEntry(exportXlsx(book), 'xl/styles.xml');
        expect(xml).toContain('<name val="Georgia"/>');
        expect(xml).toContain('<name val="Times New Roman"/>');
    });

    test("number formats round-trip, a month in Excel's case", async () => {
        const book = bookOf({
            // Serial 45366 = 2024-03-15.
            cells: { A1: 14207.82, A2: 0.4072, A3: 45366 },
            looks: [
                ['A1', { fa: '[$€]#,##0.00' }],
                ['A2', { fa: '0.00%' }],
                ['A3', { fa: 'M/d/yyyy' }],
            ],
        });
        const buffer = exportXlsx(book);
        const styles = readZipEntry(buffer, 'xl/styles.xml');
        expect(styles).toContain('formatCode="[$€]#,##0.00"');
        expect(styles).toContain('formatCode="m/d/yyyy"');
        // 0.00% is Excel's built-in 10.
        expect(styles).toMatch(/<xf numFmtId="10" /);

        const [sheet] = importedSheets(buffer);
        expect(lookAt(sheet, 'A1').fa).toBe('[$€]#,##0.00');
        expect(lookAt(sheet, 'A2').fa).toBe('0.00%');
        // The import recases a date's month to the Google convention, which numfmt renders identically (see
        // googleMonthMinute in import/sheets/styles.ts).
        expect(lookAt(sheet, 'A3').fa).toBe('M/d/yyyy');
        expect(cellAt(sheet, 'A3')?.v).toBe(45366);
    });
});

describe('Sheets xlsx export — fonts', () => {
    test('the workbook default font is Inter at the sheet default size, not a theme font', async () => {
        const xml = readZipEntry(exportXlsx(bookOf({})), 'xl/styles.xml');
        expect(xml.match(/<fonts\b[^>]*>(<font>.*?<\/font>)/)?.[1]).toBe(
            '<font><sz val="10"/><name val="Inter"/><family val="2"/></font>',
        );
    });

    test('each written font names its face and the family of a bundled one, in cells and runs', async () => {
        const book = bookOf({
            cells: {
                A1: 'bold',
                A2: 'serif',
                A3: 'mono',
                A4: 'hand',
                A5: 'foreign',
                A6: { s: [{ v: 'a' }, { v: 'b', ff: 'Source Serif 4' }] },
            },
            looks: [
                ['A1', { bl: 1 }],
                ['A2', { ff: 1 }],
                ['A3', { ff: "'jetbrains mono', sans-serif" }],
                ['A4', { ff: 'Excalifont', fs: 14 }],
                ['A5', { ff: 'Georgia' }],
            ],
        });
        const buffer = exportXlsx(book);
        const fonts = readZipEntry(buffer, 'xl/styles.xml').match(/<fonts\b.*<\/fonts>/)?.[0];
        expect(fonts).toContain('<font><b/><sz val="10"/><name val="Inter"/><family val="2"/></font>');
        expect(fonts).toContain('<font><sz val="10"/><name val="Source Serif 4"/><family val="1"/></font>');
        expect(fonts).toContain('<font><sz val="10"/><name val="JetBrains Mono"/><family val="3"/></font>');
        expect(fonts).toContain('<font><sz val="14"/><name val="Excalifont"/><family val="4"/></font>');
        expect(fonts).toContain('<font><sz val="10"/><name val="Georgia"/></font>');
        const strings = readZipEntry(buffer, 'xl/sharedStrings.xml');
        expect(strings).toContain(
            '<si><r><rPr><sz val="10"/><rFont val="Inter"/><family val="2"/></rPr><t>a</t></r><r><rPr><sz val="10"/><rFont val="Source Serif 4"/><family val="1"/></rPr><t>b</t></r></si>',
        );
    });

    test("a column width counts the default font's digits in 256ths, and the import reads it back to the pixel", async () => {
        const book = bookOf({
            columns: [
                [[0, 0], { size: 90 }],
                [[1, 1], { size: 131 }],
            ],
        });
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain(
            '<cols><col min="1" max="1" width="10" customWidth="1"/><col min="2" max="2" width="14.5546875" customWidth="1"/></cols>',
        );
        expect(importedSheets(buffer)[0].columns).toEqual([
            [[0, 0], { size: 90 }],
            [[1, 1], { size: 131 }],
        ]);
    });

    test("the sheet's default column width and row height, its own or the app's, round-trip", async () => {
        const book = bookOf(
            {
                name: 'Excel',
                fields: { defaultColWidth: 72, defaultRowHeight: 17 },
                rows: [[[3, 3], { hidden: 1 }]],
            },
            { name: 'Eigen' },
        );
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain(
            '<sheetFormatPr defaultColWidth="8" defaultRowHeight="12.75" customHeight="1"/>',
        );
        const [excel, eigen] = importedSheets(buffer);
        expect(excel.fields).toMatchObject({ defaultColWidth: 72, defaultRowHeight: 17 });
        // The hidden row is written without a height, so it reads back with none of its own.
        expect(excel.rows).toEqual([[[3, 3], { hidden: 1 }]]);
        expect(eigen.fields).toMatchObject({ defaultColWidth: 100, defaultRowHeight: 20 });
    });
});

describe('Sheets xlsx export — typed numbers', () => {
    test('a typed number exports as a numeric cell', async () => {
        const buffer = exportXlsx(bookOf({ cells: { A1: 28254 } }));
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain('<c r="A1"><v>28254</v></c>');
        expect(cellAt(importedSheets(buffer)[0], 'A1')).toEqual({ v: 28254 });
    });
});

describe('Sheets xlsx export — hidden rows/cols', () => {
    test('exports hidden rows (incl. data-less ones) and hidden columns', async () => {
        const book = bookOf({
            cells: { A1: 'top', A2: 'hidden with data', E7: 'bottom' },
            // Row 4 carries no cell data — Excel still hides it.
            rows: [
                [[1, 1], { hidden: 1 }],
                [[4, 4], { hidden: 1 }],
            ],
            columns: [[[2, 3], { hidden: 1 }]],
        });
        const buffer = exportXlsx(book);
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<row r="5" hidden="1"></row>');
        expect(xml).toContain('<col min="3" max="4" hidden="1"/>');

        const [sheet] = importedSheets(buffer);
        expect(sheet.rows).toEqual([
            [[1, 1], { hidden: 1 }],
            [[4, 4], { hidden: 1 }],
        ]);
        expect(sheet.columns).toEqual([[[2, 3], { hidden: 1 }]]);
    });
});

describe('Sheets xlsx export — a row Excel would refit', () => {
    const long = 'A long wrapped sentence that needs several lines at the default column width. '.repeat(3);

    test('a custom row at the default height imports at the default, and stays there through our writer', () => {
        // Font 1 is large, xf 1 wraps and xf 2 is in the large font. The default row is 15 pt.
        const styles = styleSheet({
            fonts: ['<font><sz val="20"/><name val="Calibri"/></font>'],
            xfs: [
                '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment wrapText="1"/></xf>',
                '<xf numFmtId="0" fontId="1" fillId="0" borderId="0"/>',
            ],
        });
        const data = rowsXml(
            [
                ['A1', long, 1],
                ['A2', long, 1],
                ['A3', 'large', 2],
            ],
            { 1: 'ht="15" customHeight="1"', 3: 'ht="15" customHeight="1"' },
        );
        const [imported] = importedSheets(xlsxFixture({ sheets: [{ data }], styles }));
        // Excel draws a custom row at its height. Row 2 has no height, so it grows to its text.
        expect(sizedRows(imported).map(([span]) => span)).toEqual([[1, 1]]);

        // The sheet as the editor holds it: row 2 grown to its text, and the wrapped and large rows left at the default.
        const book = bookOf({
            cells: { A1: long, A2: long, A3: 'large' },
            looks: [
                ['A1:A2', { tb: '2' }],
                ['A3', { fs: 20 }],
            ],
            rows: sizedRows(imported),
        });
        const buffer = exportXlsx(book);
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<row r="1" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="3" ht="15" customHeight="1">');
        // The writer pins every height the editor draws, so each row comes back custom.
        const [size] = sizedRows(imported).map(([, attrs]) => attrs.size);
        expect(importedSheets(buffer)[0].rows).toEqual([
            [[0, 0], { custom: 1 }],
            [[1, 1], { size, custom: 1 }],
            [[2, 2], { custom: 1 }],
        ]);
    });

    // The writer pins every height the editor draws, so a sized row that isn't custom comes back custom.
    test('a custom row keeps customHeight through our writer, at the default height too', () => {
        const rows: ListedSheet['rows'] = [
            [[0, 0], { custom: 1 }],
            [[1, 1], { size: 40, custom: 1 }],
            [[3, 3], { custom: 1, hidden: 1 }],
        ];
        const buffer = exportXlsx(
            bookOf({ cells: { A1: 'plain', A2: 'tall' }, rows: [...rows, [[5, 5], { size: 40 }]] }),
        );
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<row r="1" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="2" ht="30" customHeight="1">');
        expect(xml).toContain('<row r="4" ht="15" customHeight="1" hidden="1">');
        expect(xml).toContain('<row r="6" ht="30" customHeight="1">');
        expect(importedSheets(buffer)[0].rows).toEqual([...rows, [[5, 5], { size: 40, custom: 1 }]]);
    });

    test('a wrapped or large row the sheet leaves at the default is written custom at the default', () => {
        // Larger means above Excel's 11 pt default, in the cell's font or a rich run's. A wrapped cell counts when it holds text.
        const book = bookOf({
            cells: {
                A1: long,
                A2: 'large',
                A3: 'plain',
                A4: { s: [{ v: 'large run', fs: 24 }] },
                A5: 'eleven',
            },
            looks: [
                ['A1', { tb: '2' }],
                ['A2', { fs: 20 }],
                ['A5', { fs: 11 }],
                ['A6', { tb: '2' }],
            ],
        });
        const buffer = exportXlsx(book);
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<row r="1" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="2" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="3">');
        expect(xml).toContain('<row r="4" ht="15" customHeight="1">');
        expect(xml).toContain('<row r="5">');
        expect(xml).toContain('<row r="6">');
        expect(sizedRows(importedSheets(buffer)[0])).toEqual([]);
    });
});

describe('Sheets xlsx export — frozen panes', () => {
    test('maps the frozen rows and columns onto frozen panes', async () => {
        const cells = { A1: 'x' };
        const book = bookOf(
            { name: 'RangeRow', cells, fields: { frozenRows: 2 } },
            { name: 'BareRow', cells, fields: { frozenRows: 1 } },
            { name: 'Both', cells, fields: { frozenRows: 2, frozenColumns: 3 } },
            { name: 'RangeColumn', cells, fields: { frozenColumns: 1 } },
            { name: 'Plain', cells },
        );
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet3.xml')).toContain(
            '<pane xSplit="3" ySplit="2" topLeftCell="D3" activePane="bottomRight" state="frozen"/>',
        );
        expect(readZipEntry(buffer, 'xl/worksheets/sheet5.xml')).not.toContain('<pane');

        const rt = importedSheets(buffer);
        expect(rt.map(({ fields: { frozenRows, frozenColumns } }) => ({ frozenRows, frozenColumns }))).toEqual([
            { frozenRows: 2, frozenColumns: undefined },
            { frozenRows: 1, frozenColumns: undefined },
            { frozenRows: 2, frozenColumns: 3 },
            { frozenRows: undefined, frozenColumns: 1 },
            { frozenRows: undefined, frozenColumns: undefined },
        ]);
    });

    test('frozen state and showGridLines share a single view', async () => {
        const book = bookOf({ cells: { A1: 'x' }, fields: { grid: 0, frozenRows: 1 } });
        const buffer = exportXlsx(book);
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml.match(/<sheetView\b/g)).toHaveLength(1);
        expect(xml).toMatch(/<sheetView showGridLines="0"[^>]*><pane ySplit="1"/);

        const [sheet] = importedSheets(buffer);
        expect(sheet.fields).toMatchObject({ grid: 0, frozenRows: 1 });
        expect(sheet.fields.frozenColumns).toBeUndefined();
    });
});

describe('Sheets xlsx export — autofilter', () => {
    test('exports the filter range as an A1 autoFilter ref and its filter database name', async () => {
        const book = bookOf(
            {
                name: 'Filtered',
                cells: { B2: 'Name', B3: 'Apples' },
                records: { filter: { filter1: { rect: [1, 1, 9, 3] } } },
            },
            { name: 'Plain', cells: { A1: 'x' } },
        );
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain('<autoFilter ref="B2:D10"/>');
        expect(readZipEntry(buffer, 'xl/worksheets/sheet2.xml')).not.toContain('<autoFilter');
        expect(readZipEntry(buffer, 'xl/workbook.xml')).toContain(
            '<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Filtered!$B$2:$D$10</definedName>',
        );

        const rt = importedSheets(buffer);
        expect(Object.values(rt[0].records.filter ?? {}).map(({ rect }) => rect)).toEqual([[1, 1, 9, 3]]);
        expect(rt[1].records.filter).toBeUndefined();
    });

    test('exports an over-long filter range verbatim', async () => {
        // [INT] Production Planning carries $A$5:$NE$438 while the data grid is tiny —
        // the stored range is deliberate fidelity (the dba90dbb clamp is view-only).
        const book = bookOf({
            cells: { A5: 'header' },
            records: { filter: { filter1: { rect: [4, 0, 437, 368] } } },
        });
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain('<autoFilter ref="A5:NE438"/>');
        expect(Object.values(importedSheets(buffer)[0].records.filter ?? {}).map(({ rect }) => rect)).toEqual([
            [4, 0, 437, 368],
        ]);
    });
});

describe('Sheets xlsx export — conditional formatting', () => {
    test('exports cellIs rules with explicit last-wins priorities and pinned dxf colors', async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [{ row: [0, 4], column: [1, 1] }],
                format: { textColor: null, cellColor: '#00FF00' },
                conditionName: 'lessThanOrEqual',
                conditionRange: [],
                conditionValue: ['0.05'],
            },
            {
                type: 'default',
                ranges: [{ row: [0, 4], column: [1, 1] }],
                format: { textColor: '#FFFFFF', cellColor: '#FF0000' },
                conditionName: 'greaterThan',
                conditionRange: [],
                conditionValue: ['10'],
            },
        ];
        const book = bookOf(cfSheet(rules, { B1: 12 }));
        // Engine order is last-write-wins; Excel priority 1 wins → last rule gets priority 1. One range is one block.
        const written = writtenFormats(exportXlsx(book));
        expect([...written.keys()]).toEqual(['B1:B5']);
        expect(written.get('B1:B5')?.map(({ attributes }) => attributes)).toMatchObject([
            { type: 'cellIs', operator: 'lessThanOrEqual', priority: '2', dxfId: '0' },
            { type: 'cellIs', operator: 'greaterThan', priority: '1', dxfId: '1' },
        ]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    test('exports between/notBetween with two formulae and re-quotes text operands', async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [{ row: [0, 3], column: [0, 0] }],
                format: { textColor: null, cellColor: '#112233' },
                conditionName: 'between',
                conditionRange: [],
                conditionValue: ['2', '5'],
            },
            {
                type: 'default',
                ranges: [{ row: [0, 3], column: [0, 0] }],
                format: { textColor: '#AA0000', cellColor: null },
                conditionName: 'notEqual',
                conditionRange: [],
                conditionValue: ['say "hi"'],
            },
            {
                type: 'default',
                ranges: [
                    { row: [0, 3], column: [0, 0] },
                    { row: [0, 3], column: [2, 2] },
                ],
                format: { textColor: '#0000FF', cellColor: null },
                conditionName: 'textContains',
                conditionRange: [],
                conditionValue: ['say "hi"'],
            },
        ];
        const book = bookOf(cfSheet(rules, { A1: 3 }));
        const written = writtenFormats(exportXlsx(book));
        expect(written.get('A1:A4')?.map(({ formulas }) => formulas)).toEqual([['2', '5'], ['"say ""hi"""']]);
        // Excel's containsText carries its SEARCH formula, at the first range's top-left.
        expect(written.get('A1:A4 C1:C4')).toMatchObject([
            {
                attributes: { type: 'containsText', text: 'say "hi"' },
                formulas: ['NOT(ISERROR(SEARCH("say ""hi""",A1)))'],
            },
        ]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    // A number test that backtracks is quadratic in a run of digits: 100,000 of them took 9 s.
    // Past Excel's 255 characters a quoted string drops the rule, counted.
    test('weighs a text operand of 100,000 digits in linear time and drops it', async () => {
        const operand = `${'1'.repeat(100_000)}x`;
        const rule: FormatList[number] = {
            type: 'default',
            ranges: [{ row: [0, 0], column: [0, 0] }],
            format: { textColor: '#AA0000', cellColor: null },
            conditionName: 'equal',
            conditionRange: [],
            conditionValue: [operand],
        };
        const cpuMs = cpuClock();
        const warnings: TransformWarning[] = [];
        const buffer = exportXlsx(bookOf(cfSheet([rule], {})), { warnings });
        expect(cpuMs()).toBeLessThan(1_000);
        expect(writtenFormats(buffer).size).toBe(0);
        expect(warnings).toEqual([{ code: 'conditional-formats-dropped', count: 1 }]);
    });

    // A file's rule over two ranges, reading its own row, a fixed cell and another sheet, as the corpus writes them.
    test('a formula rule read from a file, written and read again keeps its key and lights the same cells', () => {
        const cf = (sqref: string, formula: string) =>
            `<conditionalFormatting sqref="${sqref}"><cfRule type="expression" priority="1"><formula>${formula}</formula></cfRule></conditionalFormatting>`;
        const file = xlsxFixture({
            sheets: [
                {
                    name: 'Data',
                    data: rowsXml([
                        ['B1', 1],
                        ['B2', 9],
                        ['B3', 1],
                        ['B5', 7],
                        ['E1', 5],
                    ]),
                    after: cf('A1:A3 A5', '$B1&gt;$E$1') + cf('C2:C4', 'Other!A1&gt;0'),
                },
                { name: 'Other', data: rowsXml([['A2', 3]]) },
            ],
        });
        const loaded = (sheets: ListedSheet[]) => {
            const book = loadBook(encodeBook(bookFrom({ g: 0, now: 0, seed: 0, computed: false, sheets })), []);
            if (typeof book === 'string') throw new Error(book);
            book.engine.recalc();
            return book;
        };
        // Each rule's key and the cells of its ranges, one column each, where it holds.
        const lit = (sheets: ListedSheet[]) => {
            const book = loaded(sheets);
            return ruleList(sheets[0].records.conditionalFormat).map((rule) => {
                const key = rule.type === 'default' ? String(rule.conditionValue[0]) : '';
                const ask = book.ask(sheets[0].id, key);
                const cells = rule.ranges.flatMap(([top, left, bottom]) =>
                    Array.from({ length: bottom - top + 1 }, (_, at) => [top + at, left]),
                );
                return [key, cells.filter(([row, column]) => ask(row, column) === true)];
            });
        };
        const read = importedSheets(file);
        const twice = importedSheets(exportXlsx(engineBook(loaded(read))));
        expect(lit(read)).toEqual([
            [
                '=RC2>R1C5',
                [
                    [1, 0],
                    [4, 0],
                ],
            ],
            ['=[sheet-1]!R[-1]C[-2]>0', [[2, 2]]],
        ]);
        expect(lit(twice)).toEqual(lit(read));
    });

    test('exports formula rules as expression sans leading equals', async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [{ row: [1, 3], column: [1, 1] }],
                format: { textColor: '#0000FF', cellColor: null },
                conditionName: 'formula',
                conditionRange: [],
                conditionValue: ['=LEN(RC)>2'],
            },
        ];
        const book = bookOf(cfSheet(rules, { B2: 'longtext' }));
        expect(writtenFormats(exportXlsx(book)).get('B2:B4')).toMatchObject([
            { attributes: { type: 'expression' }, formulas: ['LEN(B2)>2'] },
        ]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    test('exports a formula rule over several ranges as one rule with a multi-range sqref', async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [
                    { row: [1, 3], column: [1, 1] },
                    { row: [1, 3], column: [3, 3] },
                ],
                format: { textColor: '#0000FF', cellColor: null },
                conditionName: 'formula',
                conditionRange: [],
                conditionValue: ['=LEN(RC)>2'],
            },
        ];
        const book = bookOf(cfSheet(rules, { B2: 'longtext' }));
        const written = writtenFormats(exportXlsx(book));
        expect([...written.keys()]).toEqual(['B2:B4 D2:D4']);
        expect(written.get('B2:B4 D2:D4')).toMatchObject([
            { attributes: { type: 'expression' }, formulas: ['LEN(B2)>2'] },
        ]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    test('exports the top10 family and above/below average', async () => {
        const rules: FormatList = (
            [
                ['top10', ['7']],
                ['top10_percent', ['15']],
                ['last10', ['3']],
                ['last10_percent', ['20']],
                ['aboveAverage', []],
                ['belowAverage', []],
            ] as const
        ).map(([conditionName, conditionValue]) => ({
            type: 'default',
            ranges: [{ row: [0, 9], column: [0, 0] }],
            format: { textColor: null, cellColor: '#FFEE00' },
            conditionName,
            conditionRange: [],
            conditionValue: [...conditionValue],
        }));
        const book = bookOf(cfSheet(rules, { A1: 5 }));
        const written = writtenFormats(exportXlsx(book)).get('A1:A10') ?? [];
        expect(written.map(({ attributes }) => attributes)).toMatchObject([
            { type: 'top10', rank: '7' },
            { type: 'top10', rank: '15', percent: '1' },
            { type: 'top10', rank: '3', bottom: '1' },
            { type: 'top10', rank: '20', percent: '1', bottom: '1' },
            { type: 'aboveAverage' },
            { type: 'aboveAverage', aboveAverage: '0' },
        ]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    test('exports dataBar and colorScale with the stop order reversed back', async () => {
        const rules: FormatList = [
            { type: 'dataBar', ranges: [{ row: [0, 4], column: [0, 0] }], format: ['#638EC6'] },
            // Engine colorGradation is MAX→MID→MIN; xlsx colorScale lists MIN→MID→MAX.
            {
                type: 'colorGradation',
                ranges: [{ row: [0, 4], column: [1, 1] }],
                format: ['#FF0000', '#FFFF00', '#0000FF'],
            },
            { type: 'colorGradation', ranges: [{ row: [0, 4], column: [2, 2] }], format: ['#FF0000', '#FFFFFF'] },
        ];
        const book = bookOf(cfSheet(rules, { A1: 1, B1: 2, C1: 3 }));
        const written = writtenFormats(exportXlsx(book));
        expect(written.get('B1:B5')).toMatchObject([
            { cfvos: ['min', 'percentile', 'max'], colors: ['FF0000FF', 'FFFFFF00', 'FFFF0000'] },
        ]);
        expect(written.get('A1:A5')).toMatchObject([{ cfvos: ['min', 'max'], colors: ['FF638EC6'] }]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    test('skips an occurrenceDate rule without emitting an empty block', async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [{ row: [0, 4], column: [0, 0] }],
                format: { textColor: null, cellColor: '#CCCCCC' },
                conditionName: 'occurrenceDate',
                conditionRange: [],
                conditionValue: ['2024-01-01', '2024-12-31'],
            },
            {
                type: 'default',
                ranges: [{ row: [0, 4], column: [0, 0] }],
                format: { textColor: '#00AA00', cellColor: null },
                conditionName: 'equal',
                conditionRange: [],
                conditionValue: ['1'],
            },
        ];
        const book = bookOf(cfSheet(rules, { A1: 1 }));
        const warnings: TransformWarning[] = [];
        const written = writtenFormats(exportXlsx(book, { warnings }));
        expect([...written.keys()]).toEqual(['A1:A5']);
        expect(written.get('A1:A5')?.map(({ attributes }) => attributes)).toMatchObject([
            { type: 'cellIs', operator: 'equal', priority: '1' },
        ]);
        expect(warnings).toEqual([{ code: 'conditional-formats-dropped', count: 1 }]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords([rules[1]])));
    });

    test("exports duplicate and unique value rules as Excel's own, which re-import as themselves", async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [{ row: [0, 4], column: [0, 0] }], // A1:A5
                format: { textColor: null, cellColor: '#FFDD00' },
                conditionName: 'duplicateValue',
                conditionRange: [],
                conditionValue: ['0'], // duplicates
            },
            {
                type: 'default',
                ranges: [{ row: [1, 3], column: [2, 2] }], // C2:C4
                format: { textColor: '#AA0000', cellColor: null },
                conditionName: 'duplicateValue',
                conditionRange: [],
                conditionValue: ['1'], // uniques
            },
        ];
        const book = bookOf(cfSheet(rules, { A1: 1 }));
        const written = writtenFormats(exportXlsx(book));
        expect(written.get('A1:A5')).toMatchObject([{ attributes: { type: 'duplicateValues', priority: '2' } }]);
        expect(written.get('C2:C4')).toMatchObject([{ attributes: { type: 'uniqueValues', priority: '1' } }]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });

    test('writes a multi-range duplicateValue rule as one block over its ranges', async () => {
        const format = { textColor: null, cellColor: '#DDDDDD' };
        const rules: FormatList = [
            {
                type: 'default',
                // A1:A5, C1:C10 and the 1×1 range E1 (single absolute cell, no colon).
                ranges: [
                    { row: [0, 4], column: [0, 0] },
                    { row: [0, 9], column: [2, 2] },
                    { row: [0, 0], column: [4, 4] },
                ],
                format,
                conditionName: 'duplicateValue',
                conditionRange: [],
                conditionValue: ['0'],
            },
        ];
        const book = bookOf(cfSheet(rules, { A1: 1 }));
        const written = writtenFormats(exportXlsx(book));
        expect(written.get('A1:A5 C1:C10 E1')).toMatchObject([{ attributes: { type: 'duplicateValues' } }]);

        const rt = roundTrip(book);
        expect(ruleList(rt[0].records.conditionalFormat)).toEqual(ruleList(formatRecords(rules)));
    });
});

describe('Sheets xlsx export — data validation', () => {
    // A list on column B and a number check on D2:D4. A row inserted above row 2 moves the check and leaves the whole
    // column whole, so a cell far below the data is still validated. The insert and the edit are batches of the log.
    test('a whole-column list survives a row insert and an edit, and writes back as the whole column', () => {
        const rules: Record<string, DataValidationRule> = {
            list: dvRule({ type: 'dropdown', type2: '', value1: 'Yes,No' }),
            whole: dvRule({ type: 'number_integer', type2: 'between', value1: '1', value2: '9' }),
        };
        const doc = sheetsDocOf(
            [
                {
                    cells: { A1: 'x' },
                    records: {
                        validation: {
                            list: { ranges: [[0, 1, 1048575, 1]], order: 'a0', rule: rules['list'] },
                            whole: { ranges: [[1, 3, 3, 3]], order: 'a1', rule: rules['whole'] },
                        },
                    },
                },
            ],
            {
                batches: [
                    [{ kind: 'lines', sheet: 's1', rows: true, insert: true, spans: [[1, 1]] }],
                    [{ kind: 'input', sheet: 's1', cells: [[4, 1, { v: 'Yes' }]] }],
                ],
            },
        );
        const buffer = exportXlsx(bookOfDoc(doc));
        expect([...writtenValidations(buffer).keys()]).toEqual(['B1:B1048576', 'D3:D5']);
        const [again] = importedSheets(buffer);
        const validations = ruleList(again.records.validation);
        expect(validations.map(({ ranges }) => ranges)).toEqual([[[0, 1, 1048575, 1]], [[2, 3, 4, 3]]]);
        const covers = ([top, left, bottom, right]: Rect) => top <= 4999 && 4999 <= bottom && left <= 1 && 1 <= right;
        expect(validations.findLast(({ ranges }) => ranges.some(covers))?.rule).toMatchObject({ value1: 'Yes,No' });
    });

    test('exports dropdown rules with quoted literals and verbatim range refs', async () => {
        const literal = dvRule({ type: 'dropdown', type2: '', value1: 'Red,Green,Blue' });
        const quoted = dvRule({ type: 'dropdown', type2: '', value1: 'say "hi",plain' });
        const ref = dvRule({ type: 'dropdown', type2: '', value1: "'Other Sheet'!$B$1:$B$5" });
        const book = bookOf(
            {
                name: 'Main',
                cells: { B2: 'Red', B3: 'Green' },
                records: {
                    validation: validationRecords({
                        literal: { ranges: [{ row: [1, 2], column: [1, 1] }], order: 'a0', rule: literal },
                        ...validationsByCell({ '3_1': quoted, '4_1': ref }),
                    }),
                },
            },
            { name: 'Other Sheet', cells: { B1: 'Option 1' } },
        );
        const written = writtenValidations(exportXlsx(book));
        expect(written.get('B2:B3')).toMatchObject({
            attributes: { type: 'list', allowBlank: '1' },
            formulas: ['"Red,Green,Blue"'],
        });
        expect(written.get('B4')?.formulas).toEqual(['"say ""hi"",plain"']);
        expect(written.get('B5')?.formulas).toEqual(["'Other Sheet'!$B$1:$B$5"]);

        const rt = roundTrip(book);
        expect(rulesByCell(rt[0].records.validation)).toEqual({
            '1_1': literal,
            '2_1': literal,
            '3_1': quoted,
            '4_1': ref,
        });
    });

    test('exports numeric, text-length and date rules with reversed operators', async () => {
        const rules: Record<string, DataValidationRule> = {
            '0_0': dvRule({ type: 'number_integer', type2: 'between', value1: '1', value2: '10' }),
            '1_0': dvRule({ type: 'number', type2: 'moreThanThe', value1: '2.5' }),
            '2_0': dvRule({ type: 'number', type2: 'notEqualTo', value1: '0' }),
            '3_0': dvRule({ type: 'text_length', type2: 'lessThanOrEqualTo', value1: '5' }),
            '4_0': dvRule({ type: 'date', type2: 'between', value1: '2024-01-01', value2: '2024-12-31' }),
            '5_0': dvRule({ type: 'date', type2: 'noLaterThan', value1: '2024-06-15' }),
            '6_0': dvRule({ type: 'date', type2: 'earlierThan', value1: '2024-03-01' }),
        };
        const book = bookOf({
            name: 'DV',
            cells: { A1: 5 },
            records: { validation: validationRecords(validationsByCell(rules)) },
        });
        const written = writtenValidations(exportXlsx(book));
        // between is the default operator; dates are serials.
        expect(written.get('A1')).toMatchObject({ attributes: { type: 'whole' }, formulas: ['1', '10'] });
        expect(written.get('A2')).toMatchObject({
            attributes: { type: 'decimal', operator: 'greaterThan' },
            formulas: ['2.5'],
        });
        expect(written.get('A3')?.attributes).toMatchObject({ type: 'decimal', operator: 'notEqual' });
        expect(written.get('A4')).toMatchObject({
            attributes: { type: 'textLength', operator: 'lessThanOrEqual' },
            formulas: ['5'],
        });
        expect(written.get('A5')?.formulas).toEqual(['45292', '45657']);
        expect(written.get('A6')?.attributes).toMatchObject({ type: 'date', operator: 'lessThanOrEqual' });
        expect(written.get('A7')?.attributes).toMatchObject({ type: 'date', operator: 'lessThan' });

        const rt = roundTrip(book);
        expect(rulesByCell(rt[0].records.validation)).toEqual(rules);
    });

    test('re-imports number_decimal as number (accepted drift) and drops NaN operands', async () => {
        const book = bookOf({
            name: 'DV',
            cells: { A1: 1.5 },
            records: {
                validation: validationRecords(
                    validationsByCell({
                        '0_0': dvRule({ type: 'number_decimal', type2: 'between', value1: '1', value2: '10' }),
                        '1_0': dvRule({ type: 'number', type2: 'moreThanThe', value1: 'abc' }),
                        '2_0': dvRule({ type: 'number', type2: 'moreThanThe', value1: '' }),
                    }),
                ),
            },
        });
        const warnings: TransformWarning[] = [];
        const written = writtenValidations(exportXlsx(book, { warnings }));
        expect([...written.keys()]).toEqual(['A1']);
        expect(written.get('A1')).toMatchObject({ attributes: { type: 'decimal' }, formulas: ['1', '10'] });
        expect(warnings).toEqual([{ code: 'validations-dropped', count: 2 }]);

        const rt = roundTrip(book);
        expect(rulesByCell(rt[0].records.validation)).toEqual({
            '0_0': dvRule({ type: 'number', type2: 'between', value1: '1', value2: '10' }),
        });
    });

    test('exports text_content rules as per-cell custom formulae', async () => {
        const book = bookOf({
            name: 'DV',
            cells: { B2: 'foobar' },
            records: {
                validation: validationRecords(
                    validationsByCell({
                        '1_1': dvRule({ type: 'text_content', type2: 'include', value1: 'foo' }),
                        '2_1': dvRule({ type: 'text_content', type2: 'exclude', value1: 'bar' }),
                        '3_1': dvRule({ type: 'text_content', type2: 'equal', value1: 'say "hi"' }),
                    }),
                ),
            },
        });
        const written = writtenValidations(exportXlsx(book));
        expect(written.get('B2')).toMatchObject({
            attributes: { type: 'custom' },
            formulas: ['ISNUMBER(SEARCH("foo",B2))'],
        });
        expect(written.get('B3')?.formulas).toEqual(['NOT(ISNUMBER(SEARCH("bar",B3)))']);
        expect(written.get('B4')?.formulas).toEqual(['EXACT(B4,"say ""hi""")']);

        // Custom rules have no engine equivalent — accepted one-way drift (D4).
        const rt = roundTrip(book);
        expect(rt[0].records.validation).toBeUndefined();
    });

    test('skips checkbox rules while keeping cell values', async () => {
        const book = bookOf({
            name: 'DV',
            cells: { A1: 'done' },
            records: {
                validation: validationRecords(
                    validationsByCell({
                        '0_0': dvRule({ type: 'checkbox', type2: '', value1: 'TRUE', value2: 'FALSE' }),
                    }),
                ),
            },
        });
        const buffer = exportXlsx(book);
        expect(writtenValidations(buffer).size).toBe(0);

        const [sheet] = importedSheets(buffer);
        expect(sheet.records.validation).toBeUndefined();
        expect(cellAt(sheet, 'A1')?.v).toBe('done');
    });

    test('exports hint prompts and prohibit-input error style', async () => {
        const hinted = dvRule({
            type: 'dropdown',
            type2: '',
            value1: 'Yes,No',
            hintShow: true,
            hintValue: 'Choose Yes or No',
        });
        const blocking = dvRule({ type: 'dropdown', type2: '', value1: 'Yes,No', prohibitInput: true });
        const book = bookOf({
            name: 'DV',
            cells: { A1: 'Yes' },
            records: { validation: validationRecords(validationsByCell({ '0_0': hinted, '1_0': blocking })) },
        });
        const written = writtenValidations(exportXlsx(book));
        expect(written.get('A1')?.attributes).toMatchObject({ showInputMessage: '1', prompt: 'Choose Yes or No' });
        expect(written.get('A1')?.attributes['showErrorMessage']).toBeUndefined();
        // stop is Excel's default error style.
        expect(written.get('A2')?.attributes).toMatchObject({ showErrorMessage: '1' });
        expect(written.get('A2')?.attributes['errorStyle']).toBeUndefined();

        const rt = roundTrip(book);
        expect(rulesByCell(rt[0].records.validation)).toEqual({ '0_0': hinted, '1_0': blocking });
    });
});

describe('Sheets xlsx export — cell borders', () => {
    test('writes each cell its own sides, the slash as diagonalDown, and the import reads them back', async () => {
        const medium = { style: 8, color: '#FF0000' };
        const thin = { style: 1, color: '#000000' };
        const book = bookOf({
            cells: { B2: 'x' },
            looks: [
                ['B2', { bdl: medium, bdr: medium, bdt: medium, bdb: medium }],
                ['C2', { bdt: thin, bdr: thin }],
                ['B3', { bdb: thin }],
                ['D4', { bdd: thin }],
                ['E5', { bdl: thin, bdd: thin }],
            ],
        });
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/styles.xml')).toContain(
            '<border diagonalDown="1"><left/><right/><top/><bottom/><diagonal style="thin"><color rgb="FF000000"/></diagonal></border>',
        );
        expect(bordersOf(importedSheets(buffer)[0])).toEqual({
            '1:1': { bdl: medium, bdr: medium, bdt: medium, bdb: medium },
            '1:2': { bdt: thin, bdr: thin },
            '2:1': { bdb: thin },
            '3:3': { bdd: thin },
            '4:4': { bdl: thin, bdd: thin },
        });
    });
});

describe('Sheets xlsx export — merged-cell borders', () => {
    const thin = (color: string) => ({ style: 1, color });

    // Each cell of a merge holds the sides stored on it, as Excel stores them, and the editor draws a merge's edges from
    // the cells on them (packages/sheet/src/state/modules/border.ts), so nothing is folded onto the first cell.
    test('each constituent writes its own stored sides, which import back as they were', async () => {
        const red = thin('#FF0000');
        const blue = thin('#0000FF');
        const book = bookOf({
            name: 'Box',
            cells: { A1: 'anchor' },
            merges: ['A1:B2'],
            looks: [
                ['A1', { bdl: red, bdt: red }],
                ['B1', { bdl: thin('#00FF00'), bdt: blue, bdr: blue }],
                ['A2', { bdl: blue, bdb: red }],
                ['B2', { bdr: red, bdb: blue }],
            ],
        });
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain('<mergeCell ref="A1:B2"/>');
        const [sheet] = importedSheets(buffer);
        expect(Object.values(sheet.records.merge ?? {}).map(({ rect }) => rect)).toEqual([[0, 0, 1, 1]]);
        expect(bordersOf(sheet)).toEqual({
            '0:0': { bdl: red, bdt: red },
            '0:1': { bdl: thin('#00FF00'), bdt: blue, bdr: blue },
            '1:0': { bdl: blue, bdb: red },
            '1:1': { bdr: red, bdb: blue },
        });
        expect(cellAt(sheet, 'A1')).toEqual({ v: 'anchor' });
    });
});

describe('Sheets xlsx export — the tabs', () => {
    test('a hidden sheet exports hidden and a tab its colour, and both import back', async () => {
        const book = bookOf(
            { name: 'Shown', fields: { color: '#FF0000' } },
            { name: 'Hidden', fields: { hide: 1, color: 'rgb(0, 128, 255)' } },
            { name: 'Plain' },
        );
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/workbook.xml')).toContain(
            '<sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/>',
        );
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain(
            '<sheetPr><tabColor rgb="FFFF0000"/></sheetPr>',
        );
        expect(readZipEntry(buffer, 'xl/worksheets/sheet3.xml')).not.toContain('<sheetPr');
        const back = importedSheets(buffer);
        expect(back.map(({ fields: { hide, color } }) => ({ hide, color }))).toEqual([
            { hide: undefined, color: '#FF0000' },
            { hide: 1, color: '#0080FF' },
            { hide: undefined, color: undefined },
        ]);
    });
});

describe('Sheets xlsx export — the active tab', () => {
    // Excel opens on the workbook's active tab, the first sheet unless told: a hidden one would open hidden.
    test('is the first sheet shown, selected', async () => {
        const book = bookOf({ name: 'Hidden', fields: { hide: 1 } }, { name: 'Shown' }, { name: 'Later' });
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/workbook.xml')).toMatch(/<workbookView\b[^>]*\bactiveTab="1"/);
        expect(importedSheets(buffer)[0].fields.hide).toBe(1);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet2.xml')).toMatch(/<sheetView\b[^>]*\btabSelected="1"/);
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).not.toMatch(/tabSelected="1"/);
    });

    // Excel refuses a workbook with every sheet hidden; the import shows the first, and so does the export.
    test('is the first sheet, shown, when every sheet is hidden', async () => {
        const back = roundTrip(bookOf({ name: 'One', fields: { hide: 1 } }, { name: 'Two', fields: { hide: 1 } }));
        expect(back.map(({ fields }) => fields.hide)).toEqual([undefined, 1]);
    });
});

describe('Sheets xlsx export — inline rich text', () => {
    test('exports ct.s segments as rich shared strings with mapped fonts', async () => {
        const book = bookOf({
            cells: {
                A1: {
                    s: [
                        { v: 'Hello ', bl: 1, fc: '#FF0000' },
                        // The editor's CSS pipeline writes rgb(…) colors into segments.
                        { v: 'world', it: 1, un: 1, cl: 1, fs: 14, ff: 'Georgia', fc: 'rgb(0, 128, 255)' },
                    ],
                },
            },
        });
        const buffer = exportXlsx(book);
        expect(readZipEntry(buffer, 'xl/sharedStrings.xml')).toContain(
            '<r><rPr><i/><strike/><u/><sz val="14"/><color rgb="FF0080FF"/><rFont val="Georgia"/></rPr><t>world</t></r>',
        );

        // The runs come back with their looks, holding the text alone.
        const a1 = cellAt(importedSheets(buffer)[0], 'A1');
        expect(a1?.v).toBeUndefined();
        expect(a1).toMatchObject({
            s: [
                { v: 'Hello ', bl: 1, fc: '#FF0000' },
                { v: 'world', it: 1, un: 1, cl: 1, fs: 14, fc: '#0080FF' },
            ],
        });
    });

    // The book holds a rich cell as its runs, so runs without text show an empty cell, as the editor draws it.
    test('a cell of runs without text is written as they show it, empty', async () => {
        const [sheet] = roundTrip(bookOf({ cells: { A1: 'plain', A2: { s: [{ v: '', bl: 1 }] } } }));
        expect(cellAt(sheet, 'A1')?.v).toBe('plain');
        expect(cellAt(sheet, 'A2')?.v).toBe('');
    });
});

describe('Sheets xlsx export — hyperlinks', () => {
    test('exports webpage and mailto links as external rels, the cells keeping their values', async () => {
        const book = bookOf({
            cells: {
                A1: {
                    v: 'Jira ticket',
                    link: { type: 'webpage', address: 'https://jira.example.com/browse/PLATFORMS-1452' },
                },
                A2: { v: 'Mail Erik', link: { type: 'webpage', address: 'mailto:erikjan@example.com' } },
                A3: { v: 'scheme-less', link: { type: 'webpage', address: 'example.com/page' } },
            },
        });
        const buffer = exportXlsx(book);
        const rels = readZipEntry(buffer, 'xl/worksheets/_rels/sheet1.xml.rels');
        expect(rels).toContain('Target="mailto:erikjan@example.com" TargetMode="External"');

        // Full importer round-trip: the links restored on their cells. Scheme-less addresses export the
        // resolved form FE navigation would open.
        const rt = importedSheets(buffer);
        expect(linksOf(rt[0])).toEqual({
            '0_0': { type: 'webpage', address: 'https://jira.example.com/browse/PLATFORMS-1452' },
            '1_0': { type: 'webpage', address: 'mailto:erikjan@example.com' },
            '2_0': { type: 'webpage', address: 'https://example.com/page' },
        });
        expect(cellAt(rt[0], 'A1')).toMatchObject({
            v: 'Jira ticket',
            link: { type: 'webpage', address: 'https://jira.example.com/browse/PLATFORMS-1452' },
        });
    });

    test('blocked schemes export as plain text with no link written', async () => {
        const book = bookOf({
            cells: { A1: { v: 'click me', link: { type: 'webpage', address: 'javascript:alert(1)' } } },
        });
        const buffer = exportXlsx(book);
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).not.toContain('<hyperlink');
        expect(openZip(buffer).names()).not.toContain('xl/worksheets/_rels/sheet1.xml.rels');

        const rt = importedSheets(buffer);
        expect(linksOf(rt[0])).toEqual({});
        expect(cellAt(rt[0], 'A1')?.v).toBe('click me');
    });

    test("exports sheet links in Excel's location form anchored at A1, labelled by the cell's text", async () => {
        const book = bookOf(
            {
                cells: {
                    A1: { v: 'go to data', link: { type: 'sheet', address: 'My Sheet' } },
                    A2: { v: 'quoted name', link: { type: 'sheet', address: "It's" } },
                    A3: { v: 'R&D "stuff"', link: { type: 'sheet', address: 'My Sheet' } },
                },
            },
            { name: 'My Sheet' },
            { name: "It's" },
        );
        const buffer = exportXlsx(book);
        // Per ECMA-376 an r:id on a hyperlink wins over its location, so Excel authors internal links location-only.
        // Google's importer labels them from display; without one it shows its rewritten #gid=N target.
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<hyperlink ref="A1" location="&apos;My Sheet&apos;!A1" display="go to data"/>');
        expect(xml).toContain('<hyperlink ref="A2" location="&apos;It&apos;&apos;s&apos;!A1" display="quoted name"/>');
        expect(xml).toContain('display="R&amp;D &quot;stuff&quot;"');
        expect(openZip(buffer).names()).not.toContain('xl/worksheets/_rels/sheet1.xml.rels');

        // Sheet links re-import as cellrange@A1, a documented drift.
        const rt = importedSheets(buffer);
        expect(linksOf(rt[0])).toEqual({
            '0_0': { type: 'cellrange', address: "'My Sheet'!A1" },
            '1_0': { type: 'cellrange', address: "'It''s'!A1" },
            '2_0': { type: 'cellrange', address: "'My Sheet'!A1" },
        });
        expect(cellAt(rt[0], 'A1')).toMatchObject({
            v: 'go to data',
            link: { type: 'cellrange', address: "'My Sheet'!A1" },
        });
    });

    test("labels a rich-text cell's sheet link with its runs' text, which a text format does not change", () => {
        const book = bookOf(
            {
                cells: {
                    A1: { s: [{ v: 'go to ' }, { v: 'data', bl: 1 }], link: { type: 'sheet', address: 'Data' } },
                },
                looks: [['A1', { fa: '"» "@' }]],
            },
            { name: 'Data' },
        );
        const xml = readZipEntry(exportXlsx(book), 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('<hyperlink ref="A1" location="Data!A1" display="go to data"/>');
    });

    test('exports cellrange links with their whole range; a bare ref gains its own sheet', async () => {
        const book = bookOf(
            {
                cells: {
                    A1: { v: 'range', link: { type: 'cellrange', address: 'Sheet2!B2:C3' } },
                    A2: { v: 'bare', link: { type: 'cellrange', address: 'D4' } },
                    A3: { v: 'quoted', link: { type: 'cellrange', address: "'Sheet 2'!A1" } },
                },
            },
            { name: 'Sheet2' },
            { name: 'Sheet 2' },
        );
        const buffer = exportXlsx(book);
        const xml = readZipEntry(buffer, 'xl/worksheets/sheet1.xml');
        expect(xml).toContain('location="Sheet2!B2:C3"');
        expect(xml).toContain('location="Sheet1!D4"');
        expect(xml).toContain('location="&apos;Sheet 2&apos;!A1"');

        expect(linksOf(importedSheets(buffer)[0])).toEqual({
            '0_0': { type: 'cellrange', address: 'Sheet2!B2:C3' },
            '1_0': { type: 'cellrange', address: 'Sheet1!D4' },
            '2_0': { type: 'cellrange', address: "'Sheet 2'!A1" },
        });
    });

    test('a link to a sheet the workbook renamed names it as written', async () => {
        const book = bookOf(
            {
                cells: {
                    A1: { link: { type: 'sheet', address: 'History' } },
                    A2: { link: { type: 'cellrange', address: 'History!B2' } },
                },
            },
            { name: 'History' },
        );
        expect(linksOf(roundTrip(book)[0])).toEqual({
            '0_0': { type: 'cellrange', address: "'History (2)'!A1" },
            '1_0': { type: 'cellrange', address: "'History (2)'!B2" },
        });
    });

    test('a formula cell keeps its link', async () => {
        const doc = sheetsDocOf([{ cells: { A1: '=SUM(B1:B3)', B1: 1, B2: 2, B3: 3 } }], {
            batches: [
                [
                    {
                        kind: 'format',
                        sheet: 's1',
                        ranges: [[0, 0, 0, 0]],
                        set: { link: { type: 'webpage', address: 'https://example.com' } },
                    },
                ],
            ],
        });
        const [sheet] = roundTrip(bookOfDoc(doc));
        expect(formulaAt(sheet, 'A1')).toBe('=SUM(B1:B3)');
        expect(cellAt(sheet, 'A1')?.v).toBe(6);
        expect(linksOf(sheet)).toEqual({ '0_0': { type: 'webpage', address: 'https://example.com' } });
    });

    test('a link on a cell without a value is written on the empty cell', async () => {
        const book = bookOf({ cells: { B2: { link: { type: 'webpage', address: 'https://example.com/docs' } } } });
        const [sheet] = roundTrip(book);
        expect(linksOf(sheet)).toEqual({ '1_1': { type: 'webpage', address: 'https://example.com/docs' } });
        expect(cellAt(sheet, 'B2')).toEqual({ link: { type: 'webpage', address: 'https://example.com/docs' } });
    });

    test('keeps ct.s rich text runs on a linked cell', async () => {
        const book = bookOf({
            cells: {
                A1: {
                    s: [
                        { v: 'Eigen ', bl: 1 },
                        { v: 'docs', fc: '#0000FF' },
                    ],
                    link: { type: 'webpage', address: 'https://example.com/docs' },
                },
            },
        });
        const [sheet] = roundTrip(book);
        expect(linksOf(sheet)).toEqual({ '0_0': { type: 'webpage', address: 'https://example.com/docs' } });
        const a1 = cellAt(sheet, 'A1');
        expect(a1?.s?.map((run) => run.v).join('')).toBe('Eigen docs');
        expect(a1?.s?.[1]).toMatchObject({ fc: '#0000FF' });
        expect(a1?.link).toEqual({ type: 'webpage', address: 'https://example.com/docs' });
    });
});

describe('Sheets xlsx export — colors', () => {
    test('a short hex and an rgb() are normalized everywhere a cell color is written; one Office cannot hold is dropped', async () => {
        const book = bookOf({
            cells: { A1: 'a', B1: 'b' },
            looks: [
                ['A1', { fc: '#f00', bg: 'rgb(0, 128, 255)', bdl: { style: 1, color: '#00f' } }],
                ['B1', { fc: 'red', bg: 'rgba(0, 0, 0, 0)' }],
            ],
        });
        const buffer = exportXlsx(book);
        const argbs = [...readZipEntry(buffer, 'xl/styles.xml').matchAll(/rgb="([0-9A-Fa-f]+)"/g)].map(
            ([, argb]) => argb,
        );
        expect(argbs).toEqual(['FFFF0000', 'FF0080FF', 'FF0000FF']);
        const [sheet] = importedSheets(buffer);
        expect(lookAt(sheet, 'A1')).toMatchObject({ fc: '#FF0000', bg: '#0080FF' });
        expect(bordersOf(sheet)).toEqual({ '0:0': { bdl: { style: 1, color: '#0000FF' } } });
        expect(lookAt(sheet, 'B1').fc).toBeUndefined();
        expect(lookAt(sheet, 'B1').bg).toBeUndefined();
    });

    test('and in the rules', async () => {
        const rules: FormatList = [
            {
                type: 'default',
                ranges: [{ row: [0, 0], column: [0, 0] }],
                format: { textColor: 'rgb(170, 0, 0)', cellColor: '#0f0' },
                conditionName: 'greaterThan',
                conditionRange: [],
                conditionValue: ['0'],
            },
            { type: 'dataBar', ranges: [{ row: [0, 0], column: [2, 2] }], format: ['#63c'] },
        ];
        const buffer = exportXlsx(bookOf(cfSheet(rules, {})));
        const argbs = [...readZipEntry(buffer, 'xl/styles.xml').matchAll(/rgb="([0-9A-Fa-f]+)"/g)].map(
            ([, argb]) => argb,
        );
        expect(argbs).toEqual(expect.arrayContaining(['FFAA0000', 'FF00FF00']));
        expect(readZipEntry(buffer, 'xl/worksheets/sheet1.xml')).toContain('rgb="FF6633CC"');
    });
});

describe('Sheets xlsx export — the stored workbook', () => {
    const exported = (doc: Y.Doc) => renderEigensheetsExport(doc, 'xlsx', 'Stored', async () => []);

    test('a doc whose snapshot is the old v2 text is refused, not exported', async () => {
        const doc = sheetsDocOf([{ cells: { A1: 'x' } }]);
        doc.getMap('state').set('snapshot', '{"version":2,"computed":true,"sheets":[]}');
        const refused = await rejectionOf(exported(doc));
        expect(refused).toBeInstanceOf(ApiError);
        expect(refused).toMatchObject({
            status: 409,
            message: 'This workbook does not open (unreadable) and cannot be exported',
        });
    });

    test('a doc with log batches exports the batches edits', async () => {
        const doc = sheetsDocOf([{ cells: { A1: 'was', B1: 2 } }], {
            batches: [
                [{ kind: 'input', sheet: 's1', cells: [[0, 0, { v: 'edited' }]] }],
                [{ kind: 'input', sheet: 's1', cells: [[1, 0, { v: 'added' }]] }],
            ],
        });
        const { data, warnings } = await exported(doc);
        expect(warnings).toEqual([]);
        const [sheet] = importedSheets(new Uint8Array(data));
        expect(cellAt(sheet, 'A1')?.v).toBe('edited');
        expect(cellAt(sheet, 'B1')?.v).toBe(2);
        expect(cellAt(sheet, 'A2')?.v).toBe('added');
    });

    test('an uncomputed workbook exports computed values', async () => {
        const doc = sheetsDocOf([{ cells: { A1: 4, B1: '=A1*2' } }], { uncomputed: true });
        const { data, warnings } = await exported(doc);
        expect(warnings).toEqual([]);
        const [sheet] = importedSheets(new Uint8Array(data));
        expect(formulaAt(sheet, 'B1')).toBe('=A1*2');
        expect(cellAt(sheet, 'B1')?.v).toBe(8);
    });
});

// The whole export: the transform names the sheets' images, the main thread prepares them as a docx's, and the drawing
// part shows them among the charts.
describe('an xlsx export carries the sheets’ images', () => {
    test('each image once under xl/media, a JPEG from its opaque source and an SVG beside its PNG', async () => {
        const ctx = await getTestContext();
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, 'default', 'root');
        const created = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            'default',
            `folder/${root.id}/create/sheets`,
            { fileName: 'Exported pictures' },
        );
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument('default', created.id);
        const box = { x: 10, y: 10, width: 40, height: 20 };
        sheetsDocOf(
            [
                {
                    name: 'One',
                    records: {
                        image: {
                            photo: { index: 'a0', ...box, mediaName: 'photo.png' },
                            drawing: { index: 'a2', ...box, angle: 90, mediaName: 'drawing.svg' },
                            gone: { index: 'a3', ...box, mediaName: 'gone.png' },
                        },
                        chart: {
                            chart: {
                                index: 'a1',
                                ...box,
                                ...newChartSpecParts(sampleChartSpec({ type: 'pie', orientation: 'vertical' })),
                            },
                        },
                    },
                },
                { name: 'Two', records: { image: { again: { index: 'a0', ...box, mediaName: 'photo.png' } } } },
            ],
            {},
            collab.doc,
        );
        const { mount, path } = await home.drive.resolveFile('default', created.id);
        await seedDocumentMedia(mount, path, 'photo.png', TEST_PNG_BYTES);
        const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>';
        await seedDocumentMedia(mount, path, 'drawing.svg', new TextEncoder().encode(svg), 'image/svg+xml');

        const result = await exportDocument(mount, path, 'xlsx', 'foreground');
        const zip = openZip(result.data);
        expect(zip.names().filter((name) => name.startsWith('xl/media/'))).toEqual([
            'xl/media/image1.jpeg',
            'xl/media/image2.png',
            'xl/media/image2.svg',
        ]);
        const signature = (name: string) =>
            Buffer.from(zip.read(name) ?? [])
                .subarray(0, 4)
                .toString('hex');
        expect([signature('xl/media/image1.jpeg'), signature('xl/media/image2.png')]).toEqual([
            expect.stringMatching(/^ffd8ff/),
            '89504e47',
        ]);
        const contentTypes = readZipEntry(result.data, '[Content_Types].xml');
        expect(contentTypes).toContain('<Default Extension="jpeg" ContentType="image/jpeg"/>');
        expect(contentTypes).toContain('<Default Extension="png" ContentType="image/png"/>');
        expect(readZipEntry(result.data, 'xl/drawings/_rels/drawing2.xml.rels')).toContain('../media/image1.jpeg');
    }, 120_000);
});
