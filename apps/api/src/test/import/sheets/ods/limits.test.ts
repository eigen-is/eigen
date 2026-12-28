import { describe, expect, test } from 'bun:test';
import { ODS_MIME, ODT_MIME } from '@workspace/lib/constants/mime';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import { writeZip } from '../../../../lib/core/zip';
import { MAX_CELLS, MAX_TEXT } from '../../../../lib/import/sheets/limits';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { importedBook } from '../../../fixtures/imported-sheets';
import { manifestPart } from '../../../fixtures/odf';
import {
    cell as chartCell,
    chartContent,
    chartEntry,
    chartFile,
    row as chartRow,
    chartTable,
    series,
} from '../../../fixtures/odf-charts';
import { countOdfWork } from '../../../fixtures/odf-work';
import type { OdsParts } from '../../../fixtures/ods';
import {
    buildOds,
    cell,
    cellStyle,
    contentXml,
    filled,
    float,
    readParts,
    row,
    table,
    words,
} from '../../../fixtures/ods';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import { refusal } from '../../../fixtures/refusal';
import { buildDeclaredSizeBombZip } from '../../../fixtures/zip-bomb';

const INVALID: [number, string] = [400, 'Not a valid ods file'];
const TOO_LARGE: [number, string] = [413, 'This spreadsheet is too large to import'];
const TOO_MANY: [number, string] = [413, 'Spreadsheet has too many cells'];
const PASSWORD: [number, string] = [
    400,
    'This spreadsheet is password-protected. Remove the password in LibreOffice and import it again.',
];

const HUGE = '2000000000';
const rowsRepeated = (count: number | string) => `table:number-rows-repeated="${count}"`;
const columnsRepeated = (count: number | string) => `table:number-columns-repeated="${count}"`;
const COLUMNS = 16_384;
const RED = filled('red', '#ff0000');
const listOf = (count: number, item: (index: number) => string, between = '') =>
    Array.from({ length: count }, (_, index) => item(index)).join(between);
const manifest = (entries: string) => [{ name: 'META-INF/manifest.xml', data: manifestPart(entries) }];

// Each would cost gigabytes or minutes, were it made before it is counted.
describe('a small file that asks for much is refused before it gets it', () => {
    test.each([
        ['cells', row(float(1, columnsRepeated(HUGE)), rowsRepeated(HUGE))],
        ['a column of cells past the last row', row(float(1), rowsRepeated(HUGE)).repeat(5)],
        ['cells, a few at a time', row(float(1, columnsRepeated(16_384)), rowsRepeated(100)).repeat(10)],
        ['cells below the last row', row(cell(), rowsRepeated(HUGE)) + row(float(1))],
        ['cells past the last column', row(cell(columnsRepeated(HUGE)) + float(1))],
        ['a merge', row(cell(`table:number-rows-spanned="${HUGE}" table:number-columns-spanned="${HUGE}"`))],
        [
            'merges of repeated cells',
            row(cell(`table:number-columns-spanned="2" ${columnsRepeated(16_384)}`), rowsRepeated(1000)),
        ],
        [
            'array formulas that fill far',
            row(
                float(
                    1,
                    `table:formula="of:=1" table:number-matrix-columns-spanned="${HUGE}" table:number-matrix-rows-spanned="${HUGE}" ${columnsRepeated(1000)}`,
                ),
            ),
        ],
        [
            'the parts of a repeated text',
            row(
                words('<text:span text:style-name="b">a</text:span>b'.repeat(20), columnsRepeated(16_384)),
                rowsRepeated(10),
            ),
        ],
    ])('%s', (_name, rows) => {
        const automatic =
            '<style:style style:name="b" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>';
        expect(refusal(() => readParts({ body: table(rows), automatic }))).toEqual(TOO_MANY);
    });

    test.each([
        ['a text repeated', row(words('x'.repeat(30_000), columnsRepeated(16_384)))],
        [
            'a link repeated',
            row(words(`<text:a xlink:href="${'x'.repeat(30_000)}">a</text:a>`, columnsRepeated(16_384))),
        ],
    ])('%s', (_name, rows) => {
        expect(refusal(() => readParts({ body: table(rows) }))).toEqual(TOO_LARGE);
    });

    test('a formula repeated, which each copy parses at its own cell', () => {
        const formula = `table:formula="of:=${'-'.repeat(55)}1"`;
        const repeated = (columns: number) => row(cell(`${formula} ${columnsRepeated(columns)}`), rowsRepeated(25));
        expect(readParts({ body: table(repeated(2)) }).sheets[0].cells).toHaveLength(50);
        expect(refusal(() => readParts({ body: table(repeated(16_384)) }))).toEqual(TOO_LARGE);
    });

    test('a number format of a long name, which every look that takes it asks for', () => {
        const names = Array.from({ length: 200 }, (_, index) => `s${index}`);
        const parts = (length: number) => ({
            body: table(row(names.map((name) => cell(`table:style-name="${name}"`)).join(''))),
            automatic: names.map((name) => cellStyle(name, '', 'style:parent-style-name="P"')).join(''),
            common: cellStyle('P', '', `style:data-style-name="${'n'.repeat(length)}"`),
        });
        expect(readParts(parts(100)).sheets).toHaveLength(1);
        expect(refusal(() => readParts(parts(1_000_000)))).toEqual(TOO_LARGE);
    });

    test('more sheets than a workbook holds', () => {
        expect(refusal(() => readParts({ body: table('').repeat(1001) }))).toEqual(TOO_LARGE);
    });
});

// A sheet that takes all but a few thousand of the cells or the characters a workbook may hold, so what a second sheet
// adds shows in whether the file is read.
describe('a workbook near its limit is refused for what its other parts add', () => {
    const NEARLY_ALL_CELLS = row(
        cell(`table:formula="of:=1" table:number-matrix-columns-spanned="${COLUMNS}"`),
        rowsRepeated(Math.floor(MAX_CELLS / (COLUMNS + 1))),
    );
    const NEARLY_ALL_TEXT = row(
        words(`<text:a xlink:href="${'x'.repeat(24_999)}">a</text:a>`),
        rowsRepeated(MAX_TEXT / 25_000 - 1),
    );
    const refusalBeside = (full: string, { body = '', ...parts }: OdsParts) =>
        refusal(() => readParts({ ...parts, body: body + table(full, 'Full') }));

    const format = (ranges: string, rules: string) =>
        `<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="${ranges}">${rules}</calcext:conditional-format></calcext:conditional-formats>`;
    const styleMap = (condition: string) => `<style:map style:condition="${condition}" style:apply-style-name="red"/>`;
    const frames = (inside: string, count: number) =>
        `<table:shapes>${`<draw:frame svg:width="75pt" svg:height="75pt">${inside}</draw:frame>`.repeat(count)}</table:shapes>`;
    const pictures = (count: number) => ({
        body: table(frames('<draw:image xlink:href="Pictures/a.png"/>', count)),
        files: [{ name: 'Pictures/a.png', data: PIXEL_PNG }],
    });
    // Every other cell wears the style, so no two of its places are one.
    const apart = (count: number) => table(row((cell('table:style-name="mapped"') + cell()).repeat(count)));

    test.each<[string, (count: number) => OdsParts, many: number]>([
        [
            'rows, each of another height than the one before',
            (count) => ({
                body: table((row('', 'table:style-name="high"') + row('')).repeat(count)),
                automatic:
                    '<style:style style:name="high" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style>',
            }),
            2000,
        ],
        [
            'stretches of cells whose style has a format, even one no one can read',
            (count) => ({ body: apart(count), automatic: cellStyle('mapped', styleMap('nonsense')) }),
            3000,
        ],
        [
            'the places of a style, for each of its formats',
            (count) => ({
                body: apart(count),
                automatic: RED + cellStyle('mapped', styleMap('cell-content()&gt;1').repeat(count)),
            }),
            50,
        ],
        [
            'the ranges of a format, for each of its rules',
            (count) => ({
                body: table(
                    format(
                        listOf(count, (index) => `Sheet.A${2 * index + 1}`, ' '),
                        '<calcext:data-bar calcext:positive-color="#638ec6"/>'.repeat(count),
                    ),
                ),
            }),
            50,
        ],
        ['a picture, each time it is shown', pictures, 3000],
    ])('%s: its cells', (_name, adding, many) => {
        expect(refusalBeside(NEARLY_ALL_CELLS, adding(1))).toBeUndefined();
        expect(refusalBeside(NEARLY_ALL_CELLS, adding(many))).toEqual(TOO_MANY);
    });

    test.each<[string, (count: number) => OdsParts, many: number]>([
        ['the name of a picture’s file, each time it is shown', pictures, 1000],
        [
            'a chart, each time it is shown',
            (count) => ({
                body: table(frames('<draw:object xlink:href="./Object 1"/>', count)),
                files: [
                    ...manifest(chartEntry()),
                    chartFile(
                        chartContent({
                            plot: series(),
                            table: chartTable(
                                chartRow(chartCell('') + chartCell('One')) + chartRow(chartCell('a') + chartCell(1)),
                            ),
                        }),
                    ),
                ],
            }),
            30,
        ],
        [
            'the formulas of a color scale',
            (count) => ({
                body: table(
                    format(
                        'Sheet.A1',
                        `<calcext:color-scale>${`<calcext:color-scale-entry calcext:type="formula" calcext:value="=${'1+'.repeat(1000)}1" calcext:color="#ff0000"/>`.repeat(2)}</calcext:color-scale>`.repeat(
                            count,
                        ),
                    ),
                ),
            }),
            10,
        ],
        [
            'the conditions of formats',
            (count) => ({
                body: table(
                    format(
                        'Sheet.A1',
                        `<calcext:condition calcext:apply-style-name="red" calcext:value="=&quot;${'x'.repeat(2000)}&quot;"/>`.repeat(
                            count,
                        ),
                    ),
                ),
                automatic: RED,
            }),
            20,
        ],
        [
            'the formats of a style, each looked for among the others',
            (count) => ({
                body: apart(1),
                automatic:
                    RED +
                    cellStyle(
                        'mapped',
                        listOf(count, (index) => styleMap(`cell-content()&gt;${index}`)),
                    ),
            }),
            300,
        ],
        [
            'the options of validations',
            (count) => ({
                body:
                    `<table:content-validations>${listOf(count, (index) => `<table:content-validation table:name="v${index}" table:condition="cell-content-is-in-list(&quot;${'x'.repeat(400)}&quot;;&quot;y&quot;)"/>`)}</table:content-validations>` +
                    table(row(listOf(count, (index) => cell(`table:content-validation-name="v${index}"`)))),
            }),
            100,
        ],
    ])('%s: its text', (_name, adding, many) => {
        expect(refusalBeside(NEARLY_ALL_TEXT, adding(1))).toBeUndefined();
        expect(refusalBeside(NEARLY_ALL_TEXT, adding(many))).toEqual(TOO_LARGE);
    });
});

test('each look a merge’s border makes with the look of a covered cell is paid for', async () => {
    const count = 20;
    const names = Array.from({ length: count }, (_, index) => `s${index}`);
    const styles = names.map((name, index) => {
        const side = `fo:border="${index + 1}pt solid #0000${(index + 16).toString(16)}"`;
        return cellStyle(name, `<style:table-cell-properties fo:background-color="#0000${index + 10}" ${side}/>`);
    });
    const covered = names.map((name) => `<table:covered-table-cell table:style-name="c${name}"/>`);
    const fills = names.map((name, index) => filled(`c${name}`, `#00${index + 10}00`));
    const rows = names.map((name) =>
        row(cell(`table:style-name="${name}" table:number-columns-spanned="${count + 1}"`) + covered.join('')),
    );
    const work = await countCalls(Number.POSITIVE_INFINITY, countOdfWork, () =>
        readParts({ body: table(rows.join('')), automatic: [...styles, ...fills].join('') }),
    );
    expect(work).toBeGreaterThan(count * count * 500);
});

const workOf = (parts: Parameters<typeof readParts>[0]) =>
    countCalls(Number.POSITIVE_INFINITY, countOdfWork, () => readParts(parts));

test('each column whose formats an empty cell wears is paid for in every row', async () => {
    const map = '<style:map style:condition="cell-content()&gt;1" style:apply-style-name="red"/>';
    const [columns, rows] = [400, 50];
    const column = (index: number) => `<table:table-column table:default-cell-style-name="m${index % 2}"/>`;
    const work = await workOf({
        body: table(
            Array.from({ length: columns }, (_, index) => column(index)).join('') +
                row(cell(columnsRepeated(columns))).repeat(rows),
        ),
        automatic: RED + cellStyle('m0', map) + cellStyle('m1', map),
    });
    expect(work).toBeGreaterThan(columns * rows * 2);
});

test('a formula of a conditional format is paid for as a cell’s is, on each style that takes it', async () => {
    const [styles, length] = [20, 2000];
    const names = Array.from({ length: styles }, (_, index) => `s${index}`);
    const formula = `${'1+'.repeat(length / 2)}1`;
    const map = `<style:map style:condition="is-true-formula(${formula})" style:apply-style-name="red"/>`;
    const work = await workOf({
        body: table(row(names.map((name) => cell(`table:style-name="${name}"`)).join(''))),
        automatic: RED + names.map((name) => cellStyle(name, '', 'style:parent-style-name="P"')).join(''),
        common: cellStyle('P', map),
    });
    expect(work).toBeGreaterThan(styles * length * 7);
});

test('a formula whose criterion the file may read otherwise is paid for again, by its length', async () => {
    const [formulas, length] = [20, 2000];
    const formula = (index: number) => `of:=COUNTIF([.A1];${index}${'&amp;1'.repeat(length / 2)})`;
    const parts = (wildcards: boolean) => ({
        body: `<table:calculation-settings table:use-wildcards="${wildcards}"/>${table(listOf(formulas, (index) => row(float(1, `table:formula="${formula(index)}"`))))}`,
    });
    expect((await workOf(parts(false))) - (await workOf(parts(true)))).toBeGreaterThan(formulas * length * 7);
});

test('the cells of a row cost the same however long the name of the style it gives them', async () => {
    const read = (name: string) => {
        const styled = (cells: number) => row(cell().repeat(cells), `table:default-cell-style-name="${name}"`);
        const file = buildOds({ body: table(styled(1) + styled(16_000).repeat(4)) });
        return { run: () => importedBook(file, readOds) };
    };
    // About 1, and 35 when each cell looks the style up.
    expect(await costRatio(read('n'.repeat(400_000)), read('n'))).toBeLessThan(5);
});

describe('an empty repeat costs nothing', () => {
    test.each([
        ['rows without a cell', row('', rowsRepeated('1000000000'))],
        ['rows of empty cells', row(cell(columnsRepeated(HUGE)), rowsRepeated(HUGE))],
        ['styled cells', row(cell(`table:style-name="red" ${columnsRepeated(16_384)}`), rowsRepeated(1_048_576))],
        [
            'styled cells past the grid',
            row(cell(`table:style-name="red" ${columnsRepeated(HUGE)}`), rowsRepeated(HUGE)),
        ],
    ])('%s', (_name, filler) => {
        const [sheet] = readParts({ body: table(row(float(1)) + filler), automatic: RED }).sheets;
        expect(sheet.cells).toHaveLength(1);
        // Every column's band is written once: far under the cells the filler stands for.
        expect(JSON.stringify(sheet).length).toBeLessThan(MAX_CELLS / 10);
    });
});

test('nesting far too deep is refused, not a crash', () => {
    const deep = '<text:span>'.repeat(200_000) + '</text:span>'.repeat(200_000);
    expect(refusal(() => readParts({ body: table(row(cell('', deep))) }))).toEqual(INVALID);
    const groups = '<table:table-row-group>'.repeat(200_000) + '</table:table-row-group>'.repeat(200_000);
    expect(refusal(() => readParts({ body: table(groups) }))).toEqual(INVALID);
});

describe('a file that is no spreadsheet', () => {
    test.each<[string, Uint8Array, [number, string]]>([
        ['no zip', Buffer.from('Name,Age'), INVALID],
        ['a zip of something else', writeZip([{ name: 'a.txt', data: 'a' }]), INVALID],
        [
            'a text document under the name',
            buildOds({ mimetype: ODT_MIME }),
            [400, 'This file is an OpenDocument text document, not an OpenDocument spreadsheet'],
        ],
        ['no sheet', buildOds({ body: '' }), INVALID],
        ['cut off', buildOds({ content: contentXml(table(row(float(1)))).slice(0, -80) }), INVALID],
        ['cut off in a row', buildOds({ content: contentXml(table(row(float(1)))).slice(0, -120) }), INVALID],
        ['empty content', buildOds({ content: '' }), INVALID],
        [
            'a DOCTYPE',
            buildOds({ content: `<!DOCTYPE a [<!ENTITY b "c">]>${contentXml(table(row(float(1)))).slice(38)}` }),
            INVALID,
        ],
        [
            'encrypted',
            buildOds({
                body: table(row(float(1))),
                files: manifest(
                    '<manifest:file-entry manifest:full-path="content.xml"><manifest:encryption-data/></manifest:file-entry>',
                ),
            }),
            PASSWORD,
        ],
        ['a zip bomb', buildDeclaredSizeBombZip('content.xml', 5_000_000_000), TOO_LARGE],
    ])('%s', (_name, bytes, expected) => {
        expect(refusal(() => importedBook(bytes, readOds))).toEqual(expected);
    });

    test('a damaged styles part costs the looks alone', () => {
        const bytes = writeZip([
            { name: 'mimetype', data: ODS_MIME, store: true },
            { name: 'content.xml', data: contentXml(table(row(float(1)))) },
            { name: 'styles.xml', data: '<broken' },
        ]);
        expect(importedBook(bytes, readOds).sheets[0].cells).toEqual([[0, 0, { v: 1 }]]);
    });
});
