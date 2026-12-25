import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { DataValidationRule, DefaultConditionalFormatRule, RuleLook, ScaleStop } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { ConditionalFormatRecord, Rect, Run, SheetRef, ValidationRecord } from '@workspace/lib/sheets/ops';
import type { ListedSheet } from '@workspace/lib/test/sheet-runs';
import { bookFrom, listedBook } from '@workspace/lib/test/sheet-runs';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { engineBook, loadBook } from '@workspace/sheet/engine';
import { openZip } from '../../../../lib/core/zip';
import { readBook } from '../../../../lib/document/sheets';
import type { TransformWarning } from '../../../../lib/document/transform/protocol';
import {
    cellAt,
    formulaAt,
    importedSheets,
    lineAt,
    linksOf,
    lookAt,
    placesOf,
    ruleList,
} from '../../../fixtures/imported-sheets';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../../../fixtures/sheets-book';
import { exportXlsx, rowsXml, xlsxFixture } from '../../../fixtures/xlsx';
import { present } from '../../../wait-test-helpers';

function entry(bytes: Uint8Array, path: string): string {
    return new TextDecoder().decode(present(openZip(bytes).read(path), path));
}

// The book a file's import makes, every formula computed.
function loaded(sheets: ListedSheet[]) {
    const book = loadBook(encodeBook(bookFrom({ g: 0, now: 0, seed: 0, computed: false, sheets })), []);
    if (typeof book === 'string') throw new Error(book);
    book.engine.recalc();
    return book;
}

const computed = (sheets: ListedSheet[]): ListedSheet[] => listedBook(loaded(sheets).content()).sheets;

const rects = (records: Readonly<Record<string, { rect: readonly number[] }>> | undefined) =>
    Object.values(records ?? {}).map(({ rect }) => rect);

const list = (...texts: string[]): DataValidationRule => ({ type: 'list', options: texts.map((text) => ({ text })) });

// Each of the book's sheets written, the xml of the one at `place` (from 1).
const sheetXml = (bytes: Uint8Array, place: number) => entry(bytes, `xl/worksheets/sheet${place}.xml`);

describe('an xlsx export read back by the import', () => {
    test('keeps a stop rule, its bold, number stops, a source on another sheet and a range link', () => {
        const look: RuleLook = { fc: '#9C0006', bl: 1 };
        const stops: ScaleStop[] = [
            { color: '#F8696B', at: { number: 2 } },
            { color: '#FFEB84', at: { percent: 50 } },
            { color: '#63BE7B', at: 'max' },
        ];
        const source: SheetRef = { sheet: 's2', rect: [1, 0, 3, 0] };
        const [sheet, data] = importedSheets(
            exportXlsx(
                bookOf(
                    {
                        cells: {
                            A1: 5,
                            B1: { v: 'go', link: { type: 'range', ref: { sheet: 's2', rect: [0, 0, 1, 1] } } },
                        },
                        records: {
                            conditionalFormat: {
                                f1: {
                                    type: 'default',
                                    ranges: [[0, 0, 4, 0]],
                                    order: 'a0',
                                    look,
                                    stop: 1,
                                    conditionName: 'greaterThan',
                                    conditionValue: ['1'],
                                },
                                f2: { type: 'colorGradation', ranges: [[0, 0, 4, 0]], order: 'a1', stops },
                            },
                            validation: { v: { ranges: [[0, 2, 9, 2]], order: 'a0', rule: { type: 'list', source } } },
                        },
                    },
                    { name: 'Q1 data', cells: { A2: 'x', A3: 'y', A4: 'z' } },
                ),
            ),
        );
        expect(ruleList(sheet.records.conditionalFormat)).toEqual([
            {
                type: 'default',
                ranges: [[0, 0, 4, 0]],
                look,
                stop: 1,
                conditionName: 'greaterThan',
                conditionValue: ['1'],
            },
            { type: 'colorGradation', ranges: [[0, 0, 4, 0]], stops },
        ]);
        expect(ruleList(sheet.records.validation)).toEqual([
            { ranges: [[0, 2, 9, 2]], rule: { type: 'list', source: { ...source, sheet: data.id } } },
        ]);
        expect(linksOf(sheet)).toEqual({ '0_1': { type: 'range', ref: { sheet: data.id, rect: [0, 0, 1, 1] } } });
    });

    test('keeps every kind of conditional format, in order, and counts the date rule Excel has none for', () => {
        const column: Rect[] = [[0, 0, 4, 0]];
        const apart: Rect[] = [
            [0, 0, 4, 0],
            [0, 2, 9, 2],
            [0, 4, 0, 4],
        ];
        const condition = (
            conditionName: DefaultConditionalFormatRule['conditionName'],
            conditionValue: string[],
            look: RuleLook = { bg: '#FFEE00' },
            ranges = column,
        ) => ({ type: 'default' as const, ranges, look, conditionName, conditionValue });
        const rules = [
            condition('lessThanOrEqual', ['0.05'], { bg: '#00FF00' }),
            condition('greaterThan', ['10'], { fc: '#FFFFFF', bg: '#FF0000' }),
            condition('lessThan', ['0']),
            condition('greaterThanOrEqual', ['-1.5']),
            condition('equal', ['1'], { fc: '#00AA00' }),
            condition('notEqual', ['say "hi"'], { fc: '#AA0000' }),
            condition('between', ['2', '5'], { bg: '#112233' }),
            condition('notBetween', ['2', 'b']),
            condition('textContains', ['say "hi"'], { fc: '#0000FF' }, apart),
            condition('formula', ['=LEN(RC)>2'], { fc: '#0000FF' }, apart),
            condition('top10', ['7']),
            condition('top10_percent', ['15']),
            condition('last10', ['3']),
            condition('last10_percent', ['20']),
            condition('aboveAverage', []),
            condition('belowAverage', []),
            condition('duplicateValue', ['0'], { bg: '#DDDDDD' }, apart),
            condition('duplicateValue', ['1'], { fc: '#AA0000' }),
            { type: 'dataBar' as const, ranges: column, color: '#638EC6' },
            {
                type: 'colorGradation' as const,
                ranges: column,
                stops: [
                    { color: '#0000FF', at: { number: 2 } },
                    { color: '#FFFF00', at: { percent: 40 } },
                    { color: '#FF0000', at: { percentile: 90 } },
                ],
            },
            {
                type: 'colorGradation' as const,
                ranges: column,
                stops: [
                    { color: '#FFFFFF', at: 'min' as const },
                    { color: '#FF0000', at: 'max' as const },
                ],
            },
        ];
        const orders = generateNKeysBetween(null, null, rules.length + 1);
        const conditionalFormat = Object.fromEntries(
            [condition('occurrenceDate', ['2024-01-01']), ...rules].map((rule, i) => [
                `f${i}`,
                { ...rule, order: orders[i] },
            ]),
        );
        const warnings: TransformWarning[] = [];
        const [sheet] = importedSheets(exportXlsx(bookOf({ records: { conditionalFormat } }), { warnings }));
        expect(ruleList(sheet.records.conditionalFormat)).toEqual(rules);
        expect(warnings).toEqual([{ code: 'conditional-formats-dropped', count: 1 }]);
    });

    test('keeps lists, number, length and date checks, a help text and a refusal', () => {
        const rules: DataValidationRule[] = [
            list('Red', 'say "hi"'),
            { type: 'number', kind: 'whole', condition: 'between', values: [1, 10] },
            { type: 'number', condition: 'greaterThan', values: [2.5] },
            { type: 'number', condition: 'notEqual', values: [0] },
            { type: 'length', condition: 'lessThanOrEqual', values: [5] },
            { type: 'date', condition: 'between', values: [45292, 45657] },
            { type: 'date', condition: 'lessThanOrEqual', values: [45458] },
            { type: 'date', condition: 'lessThan', values: [45352] },
            { ...list('Yes', 'No'), help: 'Choose Yes or No' },
            { ...list('Yes', 'No'), reject: 1 },
        ];
        // Two rows each, one below the other.
        const validation = Object.fromEntries(
            rules.map((rule, i): [string, ValidationRecord] => [
                `v${i}`,
                { ranges: [[2 * i, 1, 2 * i + 1, 1]], order: `a${i}`, rule },
            ]),
        );
        const [sheet] = importedSheets(exportXlsx(bookOf({ records: { validation } })));
        expect(ruleList(sheet.records.validation)).toEqual(ruleList(validation));
    });

    test('a text rule and a tick box come back as no rule, their cells with their values', () => {
        const rules: DataValidationRule[] = [
            { type: 'text', match: 'contains', text: 'foo' },
            { type: 'text', match: 'notContains', text: 'bar' },
            { type: 'text', match: 'exactly', text: 'say "hi"' },
            { type: 'tickBox', checked: 'TRUE', unchecked: 'FALSE' },
        ];
        const validation = Object.fromEntries(
            rules.map((rule, r): [string, ValidationRecord] => [
                `v${r}`,
                { ranges: [[r, 0, r, 0]], order: 'a0', rule },
            ]),
        );
        const [sheet] = importedSheets(
            exportXlsx(bookOf({ cells: { A1: 'foobar', A4: 'done' }, records: { validation } })),
        );
        expect(sheet.records.validation).toBeUndefined();
        expect(['A1', 'A4'].map((ref) => cellAt(sheet, ref)?.v)).toEqual(['foobar', 'done']);
    });

    // A list on column B and a number check on D2:D4. A row inserted above row 2 moves the check and leaves the whole
    // column whole, so a cell far below the data is still validated. The insert and the edit are batches of the log.
    test('a whole-column list survives a row insert and an edit, and writes back as the whole column', () => {
        const yesNo = list('Yes', 'No');
        const whole: DataValidationRule = { type: 'number', kind: 'whole', condition: 'between', values: [1, 9] };
        const doc = sheetsDocOf(
            [
                {
                    cells: { A1: 'x' },
                    records: {
                        validation: {
                            list: { ranges: [[0, 1, 1048575, 1]], order: 'a0', rule: yesNo },
                            whole: { ranges: [[1, 3, 3, 3]], order: 'a1', rule: whole },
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
        const workbook = readBook(doc);
        if (typeof workbook === 'string') throw new Error(workbook);
        const bytes = exportXlsx(engineBook(workbook));
        const sqrefs = [...sheetXml(bytes, 1).matchAll(/<dataValidation [^>]*sqref="([^"]*)"/g)];
        expect(sqrefs.map(([, sqref]) => sqref)).toEqual(['B1:B1048576', 'D3:D5']);
        expect(ruleList(importedSheets(bytes)[0].records.validation)).toEqual([
            { ranges: [[0, 1, 1048575, 1]], rule: yesNo },
            { ranges: [[2, 3, 4, 3]], rule: whole },
        ]);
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

    test("keeps a scale's limits that are cells, on its sheet and on another", () => {
        const scale = (at: ScaleStop['at'], order: string): ConditionalFormatRecord => ({
            type: 'colorGradation',
            ranges: [[3, 1, 4, 2]],
            order,
            stops: [
                { color: '#F8696B', at },
                { color: '#63BE7B', at: 'max' },
            ],
        });
        const book = (data: string) =>
            bookOf(
                {
                    records: {
                        conditionalFormat: {
                            a: scale({ number: `=[${data}]!R34C2` }, 'a0'),
                            b: scale({ percent: '=R1C6*10' }, 'a1'),
                            c: scale({ percentile: `=MAX([${data}]!C1:C1)` }, 'a2'),
                        },
                    },
                },
                { name: 'Q1 data', cells: { B34: 2 } },
            );
        const [sheet, data] = importedSheets(exportXlsx(book('s2')));
        expect(
            ruleList(sheet.records.conditionalFormat).map((rule) => rule.type === 'colorGradation' && rule.stops[0].at),
        ).toEqual([
            { number: `=[${data.id}]!R34C2` },
            { percent: '=R1C6*10' },
            { percentile: `=MAX([${data.id}]!C1:C1)` },
        ]);
    });

    test('keeps the values under a merge, so a formula reading one computes the same', async () => {
        const book = bookOf({
            name: 'Data',
            cells: { A1: 1, B1: 5, C1: '=B1*2' },
            merges: ['A1:B1'],
        });
        const [data] = computed(importedSheets(exportXlsx(book)));
        expect(cellAt(data, 'B1')).toMatchObject({ v: 5 });
        expect(rects(data.records.merge)).toEqual([[0, 0, 0, 1]]);
        expect(cellAt(data, 'C1')?.v).toBe(10);
    });

    test('keeps the values, types, looks, sizes, merges, panes and hidden tracks', async () => {
        const thin = { style: 1, color: '#000000' };
        const book = bookOf(
            {
                name: 'Data',
                fields: {
                    color: '#FF0000',
                    defaultColWidth: 72,
                    defaultRowHeight: 17,
                    grid: 0,
                    frozenRows: 1,
                    frozenColumns: 2,
                },
                cells: {
                    A1: 'Name',
                    B1: 0.4072,
                    C1: 45366,
                    A2: 'merged',
                    A4: true,
                    B4: '=1+2',
                },
                looks: [
                    ['A1', { bl: 1, bg: '#00FF00' }],
                    ['B1', { fa: '0.00%' }],
                    ['C1', { fa: 'M/d/yyyy' }],
                    ['A2', { ht: 0, bdl: thin, bdt: thin }],
                    ['B2', { bdt: thin, bdr: thin }],
                    ['B3', { bdr: thin }],
                ],
                columns: [
                    [[0, 0], { size: 90 }],
                    [[1, 1], { size: 131 }],
                    [[4, 4], { hidden: 1 }],
                ],
                rows: [
                    [[0, 0], { size: 40, custom: 1 }],
                    [[5, 5], { hidden: 1 }],
                ],
                merges: ['A2:B3'],
                records: { filter: { f: { rect: [0, 0, 3, 2] } } },
            },
            { name: 'Hidden', fields: { hide: 1 }, cells: { A1: 1 } },
        );
        const [data, hidden] = importedSheets(exportXlsx(book));
        expect(data.fields).toMatchObject({
            name: 'Data',
            color: '#FF0000',
            defaultColWidth: 72,
            defaultRowHeight: 17,
            grid: 0,
            frozenRows: 1,
            frozenColumns: 2,
        });
        expect(rects(data.records.filter)).toEqual([[0, 0, 3, 2]]);
        expect([0, 1, 4].map((column) => lineAt(data.columns, column))).toEqual([
            { size: 90 },
            { size: 131 },
            { hidden: 1 },
        ]);
        expect([0, 5].map((row) => lineAt(data.rows, row))).toEqual([{ size: 40, custom: 1 }, { hidden: 1 }]);
        expect(rects(data.records.merge)).toEqual([[1, 0, 2, 1]]);
        expect(lookAt(data, 'A2')).toMatchObject({ bdl: thin, bdt: thin });
        expect(lookAt(data, 'B2')).toMatchObject({ bdt: thin, bdr: thin });
        expect(lookAt(data, 'B3')).toMatchObject({ bdr: thin });
        expect(cellAt(data, 'A1')).toEqual({ v: 'Name' });
        expect(lookAt(data, 'A1')).toMatchObject({ bl: 1, bg: '#00FF00' });
        expect(cellAt(data, 'B1')).toEqual({ v: 0.4072 });
        expect(lookAt(data, 'B1').fa).toBe('0.00%');
        expect(cellAt(data, 'C1')).toEqual({ v: 45366 });
        expect(lookAt(data, 'C1').fa).toBe('M/d/yyyy');
        expect(cellAt(data, 'A2')).toEqual({ v: 'merged' });
        expect(lookAt(data, 'A2').ht).toBe(0);
        expect(cellAt(data, 'A4')).toEqual({ v: true });
        expect(cellAt(data, 'B4')).toEqual({ v: 3, f: '=1+2' });
        expect(hidden.fields).toMatchObject({ name: 'Hidden', hide: 1 });
    });

    test('a cell with a border alone stays no cell, and a look without a color gains none', async () => {
        const thin = { style: 1, color: '#000000' };
        const [sheet] = importedSheets(
            exportXlsx(
                bookOf({
                    cells: { A1: 'bold' },
                    looks: [
                        ['A1', { bl: 1 }],
                        ['B2', { bdt: thin }],
                    ],
                }),
            ),
        );
        expect(sheet.cells.map(([r, c]) => `${r}_${c}`)).toEqual(['0_0']);
        expect(lookAt(sheet, 'A1').fc).toBeUndefined();
        expect([...placesOf(sheet).keys()]).toEqual(['0:0', '1:1']);
        expect(lookAt(sheet, 'B2')).toMatchObject({ bdt: thin });
        expect(lookAt(sheet, 'B2')).not.toHaveProperty('bdl');
    });

    test('a link names its sheet as the workbook writes it, a repaired name too', async () => {
        const bytes = exportXlsx(
            bookOf(
                { name: 'History', cells: { A1: 1 } },
                {
                    name: 'Index',
                    cells: {
                        A1: { v: 'sheet', link: { type: 'sheet', sheet: 's1' } },
                        A2: { v: 'range', link: { type: 'range', ref: { sheet: 's1', rect: [1, 1, 1, 1] } } },
                    },
                },
            ),
        );
        const locations = [...sheetXml(bytes, 2).matchAll(/location="([^"]*)"/g)];
        expect(locations.map(([, location]) => location)).toEqual([
            '&apos;History (2)&apos;!A1',
            '&apos;History (2)&apos;!B2',
        ]);
    });

    const awkward: SheetSpec[] = [
        { name: 'Q1', cells: { A1: 1 } },
        { name: 'R1C1' },
        { name: '2024' },
        { name: 'TRUE' },
        { name: 'History' },
        { name: 'My Sheet' },
    ];

    test('a formula, a rule and a list name a sheet as Excel reads it', () => {
        const bytes = exportXlsx(
            bookOf(...awkward, {
                name: 'Index',
                cells: {
                    A1: "=Q1!A1+q1!B2+'R1C1'!A1+'2024'!A1+'TRUE'!A1+History!A1+'My Sheet'!A1+Index!A1+1",
                },
                records: {
                    conditionalFormat: {
                        f1: {
                            type: 'default',
                            conditionName: 'formula',
                            conditionValue: ['=[s1]!RC>0'],
                            ranges: [[0, 0, 0, 0]],
                            look: {},
                            order: 'a0',
                        },
                    },
                    validation: {
                        v1: {
                            ranges: [[1, 0, 1, 0]],
                            order: 'a0',
                            rule: { type: 'list', source: { sheet: 's1', rect: [0, 0, 2, 0] } },
                        },
                    },
                },
            }),
        );
        const xml = sheetXml(bytes, 7).replaceAll('&apos;', "'");
        expect(xml).toContain(
            "<f>'Q1'!A1+'Q1'!B2+'R1C1'!A1+'2024'!A1+'TRUE'!A1+'History (2)'!A1+'My Sheet'!A1+Index!A1+1</f>",
        );
        expect(xml).toContain("<formula>'Q1'!A1&gt;0</formula>");
        expect(xml).toContain("<formula1>'Q1'!$A$1:$A$3</formula1>");
    });

    test('a conditional format formula naming a sheet the workbook repaired names it as written', () => {
        const bytes = exportXlsx(
            bookOf(
                { name: 'a/b', cells: { A1: 1 } },
                {
                    name: 'History',
                    cells: { A1: 1 },
                },
                {
                    name: 'Index',
                    records: {
                        conditionalFormat: {
                            f1: {
                                type: 'default',
                                conditionName: 'formula',
                                conditionValue: ['=[s1]!R[-2]C[-1]>0'],
                                ranges: [[2, 1, 5, 1]],
                                look: { bg: '#FFC7CE' },
                                order: 'a0',
                            },
                            f2: {
                                type: 'default',
                                conditionName: 'formula',
                                conditionValue: ['=[s2]!R[-1]C[-2]=1'],
                                ranges: [[2, 3, 5, 3]],
                                look: { bg: '#FFC7CE' },
                                order: 'a1',
                            },
                        },
                    },
                },
            ),
        );
        const xml = sheetXml(bytes, 3).replaceAll('&apos;', "'");
        expect(xml).toContain('<formula>a_b!A1&gt;0</formula>');
        expect(xml).toContain("<formula>'History (2)'!B2=1</formula>");
    });

    test('a list source on a sheet named Q1 is written quoted, so Excel does not read a cell', () => {
        const source: DataValidationRule = { type: 'list', source: { sheet: 's1', rect: [0, 0, 1, 0] } };
        const bytes = exportXlsx(
            bookOf(
                { name: 'Q1', cells: { A1: 'x', A2: 'y' } },
                {
                    name: 'Index',
                    records: { validation: { v1: { ranges: [[0, 0, 4, 0]], order: 'a0', rule: source } } },
                },
            ),
        );
        expect(sheetXml(bytes, 2).replaceAll('&apos;', "'")).toContain("<formula1>'Q1'!$A$1:$A$2</formula1>");
    });

    test('a formula with an explicit intersect writes it as Excel stores it, SINGLE', () => {
        const bytes = exportXlsx(bookOf({ cells: { A1: 1, A2: 2, B1: '=SUM(@A1:A2)', C1: '=A1:A2+@B1:B2' } }));
        expect(sheetXml(bytes, 1)).toContain('<f>SUM(_xlfn.SINGLE(A1:A2))</f>');
        // A dynamic formula keeps its @ as SINGLE, where a legacy one would leave it to Excel's implicit intersection.
        expect(sheetXml(bytes, 1)).toContain('<f t="array" ref="C1">A1:A2+_xlfn.SINGLE(B1:B2)</f>');
    });

    // The import reads a plain <f> as an Excel without dynamic arrays did, with an @ where one value is read, so only
    // the dynamic-array mark keeps these formulas' arrays.
    test('a formula that may return an array comes back without an @', () => {
        const book = bookOf({
            cells: {
                A1: 3,
                A2: 1,
                B1: 'x',
                C1: '=CHOOSECOLS(A1:B2,2)',
                D1: '=SORT(A1:A2)',
                E1: '=A1:A2*2',
                F1: '=SUM(A1:A2)',
            },
        });
        const [sheet] = importedSheets(exportXlsx(book));
        expect(['C1', 'D1', 'E1', 'F1'].map((ref) => formulaAt(sheet, ref))).toEqual([
            '=CHOOSECOLS(A1:B2,2)',
            '=SORT(A1:A2)',
            '=A1:A2*2',
            '=SUM(A1:A2)',
        ]);
        const [computedSheet] = computed([sheet]);
        expect(cellAt(computedSheet, 'C1')?.v).toBe('x');
    });

    test("a legacy formula's top-level @ is written bare, as Excel's implicit intersection reads it", () => {
        const bytes = exportXlsx(bookOf({ name: 'Q1', cells: { A1: 1, A2: 2, B1: '=@Q1!A1:A3', B2: '=@A1:A2*2' } }));
        expect(sheetXml(bytes, 1)).toContain('<c r="B1"><f>&apos;Q1&apos;!A1:A3</f>');
        expect(sheetXml(bytes, 1)).toContain('<c r="B2"><f>A1:A2*2</f>');
    });

    test('a name Excel reads bare is written bare, a dot in it too', () => {
        const bytes = exportXlsx(
            bookOf(
                { name: 'T3.2' },
                { name: 'My Sheet' },
                {
                    name: 'Index',
                    cells: { A1: { v: 'go', link: { type: 'range', ref: { sheet: 's1', rect: [0, 0, 0, 0] } } } },
                },
            ),
        );
        expect(sheetXml(bytes, 3)).toContain('location="T3.2!A1"');
    });

    test('keeps a rich string its runs', async () => {
        const runs: Run[] = [
            { v: 'Hello ', bl: 1, fc: '#FF0000' },
            { v: 'world', it: 1, fs: 14 },
        ];
        const [sheet] = importedSheets(exportXlsx(bookOf({ cells: { A1: { s: runs } } })));
        expect(cellAt(sheet, 'A1')?.s).toMatchObject([runs[0], runs[1]]);
    });

    test('keeps the runs the cell editor commits, a font family included', async () => {
        const plain = { fc: '#000000', fs: 10, ff: 'Inter' };
        const runs: Run[] = [
            { ...plain, v: 'Hello ' },
            { ...plain, v: 'world', bl: 1, fc: '#ff0000', fs: 14, ff: 'Source Serif 4' },
        ];
        const [sheet] = importedSheets(exportXlsx(bookOf({ cells: { A1: { s: runs } } })));
        const [hello, world] = cellAt(sheet, 'A1')?.s ?? [];
        expect(hello).toMatchObject({ v: 'Hello ', ff: 'Inter', fs: 10 });
        expect(world).toMatchObject({ v: 'world', bl: 1, fs: 14, ff: 'Source Serif 4' });
        expect(world?.fc?.toLowerCase()).toBe('#ff0000');
    });
});

// Each read back through the import.
describe('the export keeps what a plain writer loses', () => {
    test('a linked number or date keeps its value and type', async () => {
        const [sheet] = importedSheets(
            exportXlsx(
                bookOf({
                    cells: {
                        A1: { v: 45366, link: { type: 'webpage', address: 'https://example.com/day' } },
                        A2: { v: 42, link: { type: 'range', ref: { sheet: 's1', rect: [0, 1, 0, 1] } } },
                    },
                    looks: [['A1', { fa: 'M/d/yyyy' }]],
                }),
            ),
        );
        expect(cellAt(sheet, 'A1')).toEqual({
            v: 45366,
            link: { type: 'webpage', address: 'https://example.com/day' },
        });
        expect(lookAt(sheet, 'A1').fa).toBe('M/d/yyyy');
        expect(cellAt(sheet, 'A2')?.v).toBe(42);
        expect(linksOf(sheet)['0_0']).toEqual({ type: 'webpage', address: 'https://example.com/day' });
    });

    test('a formula cell keeps its link', async () => {
        const [sheet] = importedSheets(
            exportXlsx(
                bookOf({
                    cells: {
                        // The formula as the book stores it, relative to its cell.
                        A1: { f: '=SUM(RC[1]:R[2]C[1])', link: { type: 'webpage', address: 'https://example.com' } },
                        B1: 1,
                        B2: 2,
                        B3: 3,
                    },
                }),
            ),
        );
        expect(formulaAt(sheet, 'A1')).toBe('=SUM(B1:B3)');
        expect(cellAt(sheet, 'A1')?.v).toBe(6);
        expect(linksOf(sheet)).toEqual({ '0_0': { type: 'webpage', address: 'https://example.com' } });
    });

    test('a range link keeps its range, and a web address with a cell-shaped tail stays one', async () => {
        const [sheet, other] = importedSheets(
            exportXlsx(
                bookOf(
                    {
                        cells: {
                            A1: { v: 'range', link: { type: 'range', ref: { sheet: 's2', rect: [1, 1, 2, 2] } } },
                            A2: { v: 'web', link: { type: 'webpage', address: 'https://example.com/x!B2' } },
                        },
                    },
                    {},
                ),
            ),
        );
        expect(linksOf(sheet)).toEqual({
            '0_0': { type: 'range', ref: { sheet: other.id, rect: [1, 1, 2, 2] } },
            '1_0': { type: 'webpage', address: 'https://example.com/x!B2' },
        });
    });

    test('an error result is an error cell', async () => {
        const bytes = exportXlsx(bookOf({ cells: { A1: '=1/0' } }));
        expect(sheetXml(bytes, 1)).toContain('<c r="A1" t="e"><f>1/0</f><v>#DIV/0!</v></c>');
        expect(cellAt(importedSheets(bytes)[0], 'A1')).toMatchObject({ f: '=1/0', v: '#DIV/0!', e: 1 });
    });

    test('a sheet name Excel refuses is made safe, counted, rather than failing the export', async () => {
        const long = 'Quarterly revenue by region and product';
        const warnings: TransformWarning[] = [];
        const bytes = exportXlsx(bookOf({ name: 'History' }, { name: `${long} A` }, { name: `${long} B` }), {
            warnings,
        });
        expect(importedSheets(bytes).map(({ fields }) => fields.name)).toEqual([
            'History (2)',
            'Quarterly revenue by region and',
            'Quarterly revenue by region (2)',
        ]);
        expect(warnings).toEqual([{ code: 'sheet-names-changed', count: 3 }]);
    });

    test('one workbook is always the same bytes', async () => {
        const book = bookOf({
            cells: {
                A1: { v: 'a', link: { type: 'webpage', address: 'https://example.com' } },
                B1: '=1+1',
            },
            looks: [['A1', { bl: 1 }]],
            records: {
                conditionalFormat: {
                    f1: {
                        type: 'default',
                        ranges: [[0, 1, 3, 1]],
                        look: { bg: '#FFC7CE' },
                        conditionName: 'greaterThan',
                        conditionValue: ['1'],
                        order: 'a0',
                    },
                },
                validation: { v: { ranges: [[1, 0, 1, 0]], order: 'a0', rule: list('Yes', 'No') } },
                chart: {
                    chart: {
                        index: 'a0',
                        x: 120,
                        y: 40,
                        width: 300,
                        height: 200,
                        ...newChartSpecParts(sampleChartSpec('column')),
                    },
                },
            },
        });
        const first = exportXlsx(book, { title: 'Book' });
        const second = exportXlsx(book, { title: 'Book' });
        expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
        expect(new Bun.CryptoHasher('sha256').update(first).digest('hex')).toBe(GOLDEN_XLSX_SHA256);
        expect(entry(first, 'docProps/core.xml')).not.toMatch(/created|modified|Microsoft/);
        expect(openZip(first).names()).not.toContain('docProps/app.xml');
    });
});

// Re-recorded when the writer's bytes change on purpose.
const GOLDEN_XLSX_SHA256 = '716882ce5e65a0ba93e6e12586c412214e45f8e8ff7a0b4335ca4a5efd1bbec9';

describe('the package', () => {
    test("declares Excel's parts and their types", async () => {
        const bytes = exportXlsx(bookOf({}), { title: 'Budget' });
        expect(openZip(bytes).names()).toEqual([
            '[Content_Types].xml',
            '_rels/.rels',
            'docProps/core.xml',
            'xl/workbook.xml',
            'xl/_rels/workbook.xml.rels',
            'xl/worksheets/sheet1.xml',
            'xl/sharedStrings.xml',
            'xl/styles.xml',
            'xl/theme/theme1.xml',
        ]);
        const types = entry(bytes, '[Content_Types].xml');
        expect(types).toContain(
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        );
        expect(types).toContain(
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
        );
        expect(entry(bytes, 'docProps/core.xml')).toContain('<dc:title>Budget</dc:title>');
    });

    // Every cm="1" points at the one cell metadata record, Excel's dynamic-array property, as Excel writes it.
    test('a book with a dynamic array formula on any sheet carries the cell metadata part', () => {
        const bytes = exportXlsx(bookOf({ cells: { A1: '=SUM(B1:B2)' } }, { cells: { A1: '=SEQUENCE(2)' } }));
        expect(openZip(bytes).names()).toContain('xl/metadata.xml');
        expect(entry(bytes, 'xl/metadata.xml')).toBe(
            [
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
                '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">',
                '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>',
                '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>',
                '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>',
            ].join(''),
        );
        expect(entry(bytes, '[Content_Types].xml')).toContain(
            '<Override PartName="/xl/metadata.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml"/>',
        );
        expect(entry(bytes, 'xl/_rels/workbook.xml.rels')).toContain(
            'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata" Target="metadata.xml"/>',
        );
    });

    test('a book of legacy formulas has no cell metadata part', () => {
        const bytes = exportXlsx(bookOf({ cells: { A1: '=SUM(B1:B2)', A2: '=@B1:B2' } }));
        expect(openZip(bytes).names()).not.toContain('xl/metadata.xml');
        expect(entry(bytes, 'xl/_rels/workbook.xml.rels')).not.toContain('sheetMetadata');
    });
});

describe('a large sheet', () => {
    test('goes through the chunked path within a memory bound', async () => {
        const cells: Record<string, string | number> = {};
        for (let r = 0; r < 100_000; r++) {
            for (let c = 0; c < 10; c++)
                cells[`${String.fromCharCode(65 + c)}${r + 1}`] = c === 0 ? `row ${r % 1000}` : r * c;
        }
        const book = bookOf({ name: 'Big', cells });
        Bun.gc(true);
        const before = process.memoryUsage().rss;
        const bytes = exportXlsx(book);
        // What the export itself holds on top of the book it reads, a million cells: RSS seldom falls back within the
        // synchronous writer, so after it is near the peak.
        expect(process.memoryUsage().rss - before).toBeLessThan(400 * 1024 * 1024);
        const sheet = sheetXml(bytes, 1);
        expect(sheet).toContain('<dimension ref="A1:J100000"/>');
        expect(sheet).toEndWith('</worksheet>');
    });
});
