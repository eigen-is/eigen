import { describe, expect, test } from 'bun:test';
import type { CellRun, SheetContent } from '@workspace/lib/sheets/ops';
import { countCalls } from '@workspace/lib/test/count-calls';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { keepResults } from '../../../../lib/import/sheets/ods/settings';
import { namespaceDeclarations } from '../../../../lib/odf/odf';
import { cellAt, formulaAt } from '../../../fixtures/imported-sheets';
import { countOdfWork } from '../../../fixtures/odf-work';
import { buildOds, cellStyle, float, readParts, row, table, words } from '../../../fixtures/ods';

const OPTIONS = { maxMediaBytes: 0, reserved: [], sheetId: String };

const REGULAR = 'table:use-regular-expressions="true" table:use-wildcards="false"';
const WILDCARDS = 'table:use-regular-expressions="false" table:use-wildcards="true"';
const NEITHER = 'table:use-regular-expressions="false" table:use-wildcards="false"';
const PART = `${WILDCARDS} table:search-criteria-must-apply-to-whole-cell="false"`;

const settings = (attributes: string, content = '') =>
    `<table:calculation-settings ${attributes}>${content}</table:calculation-settings>`;

const byProgram = (generator: string) => [
    {
        name: 'meta.xml',
        data: `<office:document-meta${namespaceDeclarations(['office', 'meta'])}><office:meta><meta:generator>${generator}</meta:generator></office:meta></office:document-meta>`,
    },
];

const quoted = (formula: string) => formula.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const using = (formula: string) => float(5, `table:formula="of:=${quoted(formula)}"`);

// Row 1 holds texts and a number a criterion can name, and row 2 a formula whose saved result is 5.
function read(formula: string, stated: string, generator = 'LibreOffice/26.8') {
    const { sheets, warnings } = readParts({
        body:
            settings(stated) +
            table(row(words('Widget') + words('a.c') + words('W*') + float(1.5)) + row(using(formula))),
        files: byProgram(generator),
    });
    const kept = formulaAt(sheets[0], 'A2') === undefined;
    expect(cellAt(sheets[0], 'A2')?.v).toBe(5);
    expect(warnings).toEqual(kept ? [{ code: 'results-fixed', count: 1 }] : []);
    return kept ? 'keeps its result' : 'computes';
}

describe('a formula that matches a text', () => {
    test.each([
        ['a point is any character', 'COUNTIF([.A1:.A9];"a.c")', REGULAR],
        ['the default is regular expressions', 'COUNTIF([.A1:.A9];"a.c")', ''],
        ['a star is itself', 'COUNTIF([.A1:.A9];"W*")', NEITHER],
        ['a part of a cell is enough', 'COUNTIF([.A1:.A9];"Wid")', PART],
        ['or its lack', 'COUNTIF([.A1:.A9];"<>Wid")', PART],
        ['the second pair of several', 'COUNTIFS([.A1:.A9];"Widget";[.B1:.B9];"a.c")', REGULAR],
        ['a criterion after the range it sums', 'SUMIFS([.D1:.D9];[.A1:.A9];"a.c")', REGULAR],
        ['a value looked up', 'VLOOKUP("a.c";[.A1:.D9];4;0)', REGULAR],
        ['a text searched for', 'SEARCH("a.c";[.A1])', REGULAR],
        ['in the cell the criterion names', 'COUNTIF([.A1:.A9];[.B1])', REGULAR],
        ['in the range it names', 'SUM(COUNTIF([.A1:.A9];[.A1:.C1]))', NEITHER],
        ['in the column it names', 'SUM(COUNTIF([.A1:.A9];[.C:.C]))', NEITHER],
        ['in the row it names', 'SUM(COUNTIF([.A1:.A9];[.$1:.$1]))', NEITHER],
        ['built from pieces', 'COUNTIF([.A1:.A9];"^"&[.A1])', REGULAR],
        ['inside another formula', 'IF(ISNUMBER(MATCH("a.c";[.A1:.A9];0));1;2)', REGULAR],
    ])('keeps its result where the file reads the text otherwise: %s', (_what, formula, stated) => {
        expect(read(formula, stated)).toBe('keeps its result');
    });

    test.each([
        ['a plain word', 'COUNTIF([.A1:.A9];"Widget")', REGULAR],
        ['wildcards, as Eigen does', 'COUNTIF([.A1:.A9];"W*")', WILDCARDS],
        ['wildcards win over regular expressions', 'COUNTIF([.A1:.A9];"a.c")', REGULAR.replaceAll('false', 'true')],
        ['a number', 'COUNTIF([.D1:.D9];"1.5")', REGULAR],
        ['a comparison', 'COUNTIF([.D1:.D9];">1.5")', PART],
        ['an empty text', 'COUNTIF([.A1:.A9];"")', PART],
        ['a cell with a plain word', 'COUNTIF([.B1:.B9];[.A1])', REGULAR],
        ['a cell with a number', 'COUNTIF([.B1:.B9];[.D1])', PART],
        ['the cells it counts in', 'COUNTIF([.A1:.C1];"Widget")', REGULAR],
        ['a text no criterion takes', 'LEN("a.c")', REGULAR],
        ['a search in part of a text, as always', 'SEARCH("Wid";[.A1])', PART],
    ])('computes where both read it alike: %s', (_what, formula, stated) => {
        expect(read(formula, stated)).toBe('computes');
    });

    // Excel matches whole cells with wildcards, whatever its files state.
    test.each([REGULAR, NEITHER, PART])('computes in a file by Excel: %s', (stated) => {
        expect(read('COUNTIF([.A1:.A9];"a.*")', stated, 'MicrosoftOffice/16.0 MicrosoftExcel')).toBe('computes');
    });

    test('computes where the file saved no result', () => {
        const { sheets, warnings } = readParts({
            body: table(row(`<table:table-cell table:formula="of:=${quoted('COUNTIF([.B1:.B9];"a.c")')}"/>`)),
        });
        expect(formulaAt(sheets[0], 'A1')).toBe('=COUNTIF(B1:B9,"a.c")');
        expect(warnings).toEqual([]);
    });

    test('names a cell of rich text', () => {
        const content = (id: string, cells: CellRun[]): SheetContent => ({
            id,
            fields: { name: id, order: id },
            cells,
            looks: [],
            bands: [],
            rows: [],
            columns: [],
            records: {},
        });
        const sheets = [
            content('main', [[0, 0, [0, 5]]]),
            content('words', [[0, 0, { s: [{ v: 'a.', bl: 1 }, { v: 'c' }] }]]),
        ];
        const texts = new Map([['=COUNTIF([words]!R1C2:R9C2,[words]!R1C1)', 0]]);
        const stated = { special: /[.]/, inPart: false, asShown: false, epoch: 0 };
        expect(keepResults(sheets, texts, stated, () => {}).size).toBe(0);
        expect(sheets[0].cells).toEqual([[0, 0, 5]]);
    });

    test('names a cell of another sheet, and leaves only the formulas that compute listed', () => {
        const { sheets, formulas } = readOds(
            buildOds({
                body:
                    table(row(using('COUNTIF([.B1:.B9];[$Words.A1])') + using('1+1')), 'Main') +
                    table(row(words('a.c')), 'Words'),
            }),
            OPTIONS,
        );
        expect(sheets[0].cells).toEqual([
            [0, 0, 5],
            [1, 0, [0, 5]],
        ]);
        expect(formulas).toHaveLength(1);
    });
});

describe('precision as shown', () => {
    test.each(['LibreOffice/26.8', 'MicrosoftOffice/16.0 MicrosoftExcel'])('keeps every result: %s', (generator) => {
        expect(read('[.D1]*2', `${WILDCARDS} table:precision-as-shown="true"`, generator)).toBe('keeps its result');
    });
});

describe('a file that counts its days from 1904', () => {
    const DATED =
        '<number:date-style style:name="N1"><number:year number:style="long"/></number:date-style>' +
        cellStyle('day', '', 'style:data-style-name="N1"');
    const first = (cells: string, date = '1904-01-01') =>
        readParts({
            automatic: DATED,
            body: settings(WILDCARDS, `<table:null-date table:date-value="${date}"/>`) + table(row(cells)),
        }).sheets[0];

    test('has its bare numbers that show as a date moved, and no others', () => {
        const styled = 'table:style-name="day"';
        const sheet = first(
            float(1, styled) +
                float(1) +
                `<table:table-cell ${styled} office:value-type="date" office:date-value="1904-01-02"/>`,
        );
        expect(['A1', 'B1', 'C1'].map((ref) => cellAt(sheet, ref)?.v)).toEqual([1463, 1, 1463]);
    });

    test('moves each copy of a repeated one once', () => {
        const sheet = first(float(1, 'table:style-name="day" table:number-columns-repeated="3"'));
        expect(['A1', 'B1', 'C1'].map((ref) => cellAt(sheet, ref)?.v)).toEqual([1463, 1463, 1463]);
    });

    test('is one of 1900 where the date is none', () => {
        expect(cellAt(first(float(1, 'table:style-name="day"'), 'soon'), 'A1')?.v).toBe(1);
    });
});

// Each formula looks through a row of a sheet that holds a text in every column, though none in that row.
test('each column a formula looks through for what its criterion names is paid for', async () => {
    const file = (attributes: string) =>
        buildOds({
            body:
                settings(attributes) +
                table(row(using('COUNTIF([.A9];[$Words.2:.3])'), 'table:number-rows-repeated="100"'), 'Main') +
                table(row(words('.').repeat(2_000)), 'Words'),
        });
    const work = (attributes: string) =>
        countCalls(Number.POSITIVE_INFINITY, countOdfWork, () => readOds(file(attributes), OPTIONS));
    expect((await work(REGULAR)) - (await work(WILDCARDS))).toBeGreaterThan(100 * 2_000);
});
