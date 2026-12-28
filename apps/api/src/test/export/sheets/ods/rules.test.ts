import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatConditionName, DataValidationRule } from '@workspace/lib/sheets';
import type { ConditionalFormatRecord, ValidationRecord } from '@workspace/lib/sheets/ops';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { openZip } from '../../../../lib/core/zip';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { importedBook, lookAt } from '../../../fixtures/imported-sheets';
import { exportOds, writtenContent } from '../../../fixtures/ods';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';

type Unordered<R> = R extends unknown ? Omit<R, 'order'> : never;

// Records in the order they are given, by ids that sort as they do.
function ordered<R extends object>(rules: readonly R[]): Record<string, R & { order: string }> {
    const orders = generateNKeysBetween(null, null, rules.length);
    return Object.fromEntries(rules.map((rule, at) => [`r${at + 10}`, { ...rule, order: orders[at] }]));
}

type Format = Unordered<ConditionalFormatRecord>;
type Validation = Unordered<ValidationRecord>;
type Range = [top: number, left: number, bottom: number, right: number];

const formatsBook = (rules: readonly Format[], spec: SheetSpec = {}) =>
    bookOf({ ...spec, records: { conditionalFormat: ordered(rules) } });
const validationsBook = (rules: readonly Validation[]) =>
    bookOf({ id: 'sheet-0', records: { validation: ordered(rules) } });

const greater = (value: string, range: Range): Format => ({
    type: 'default',
    look: { bl: 1 },
    conditionName: 'greaterThan',
    conditionValue: [value],
    ranges: [range],
});

const unordered = (rules: Record<string, { order: string }> | undefined) =>
    Object.values(rules ?? {})
        .toSorted((a, b) => (a.order < b.order ? -1 : 1))
        .map(({ order: _, ...rule }) => rule);

describe('conditional formats', () => {
    const ranges: Range[] = [[1, 1, 8, 1]];
    const styled = (conditionName: ConditionalFormatConditionName, conditionValue: string[]): Format => ({
        type: 'default',
        look: { fc: '#FF0000', bg: '#FFFF00', it: 1 },
        conditionName,
        conditionValue,
        ranges,
    });
    const RULES: Format[] = [
        styled('between', ['1', '9']),
        styled('notEqual', ['a "b"']),
        styled('textContains', ['a "b"']),
        styled('duplicateValue', ['1']),
        styled('last10_percent', ['20']),
        styled('aboveAverage', []),
        styled('formula', ['=RC1>R2C2']),
        { type: 'dataBar', color: '#638EC6', ranges },
        {
            type: 'colorGradation',
            stops: [
                { color: '#FFFFFF', at: 'min' },
                { color: '#FF0000', at: { number: '=R1C1' } },
            ],
            ranges,
        },
    ];

    test('come back as they were, in their order', () => {
        const { bytes, warnings } = exportOds(formatsBook(RULES));
        expect(warnings).toEqual([]);
        const { sheets, warnings: read } = importedBook(bytes, readOds);
        expect(read).toEqual([]);
        expect(unordered(sheets[0].records.conditionalFormat)).toEqual(RULES);
    });

    test('with no rule in a file are counted', () => {
        const { warnings } = exportOds(
            formatsBook([styled('occurrenceDate', ['1']), { type: 'dataBar', color: 'no color', ranges }]),
        );
        expect(warnings).toEqual([{ code: 'conditional-formats-dropped', count: 2 }]);
    });

    test('come back from the styles of the cells too, where those can hold them', () => {
        const content = writtenContent(formatsBook([greater('1', [0, 0, 9, 1]), greater('2', [0, 1, 0, 2])]));
        const styles = Object.fromEntries(
            [...content.matchAll(/<style:style style:name="(ce\d+)"[^>]*>(.*?)<\/style:style>/g)].map(
                ([, name, inside]) => [
                    name,
                    [...inside.matchAll(/cell-content\(\)&gt;(\d)/g)].map(([, value]) => value),
                ],
            ),
        );
        const [first] = content.match(/<table:table-row.*?<\/table:table-row>/) ?? [''];
        const worn = [...first.matchAll(/table:style-name="(ce\d+)"/g)].map(([, name]) => styles[name]);
        expect(worn).toEqual([['1'], ['2', '1'], ['2']]);
    });

    test('leave their cells the looks they wear, their column’s too', () => {
        const looks: SheetSpec['looks'] = [
            ['A1:A1048576', { fc: '#0000FF' }],
            ['B2', { fs: 24 }],
        ];
        const book = formatsBook([greater('1', [0, 0, 9, 2])], { cells: { A1: 1, B2: 2, C3: 'two\nlines' }, looks });
        const [sheet] = importedBook(exportOds(book).bytes, readOds).sheets;
        expect(['A1', 'A5', 'A20', 'B1', 'B2'].map((ref) => lookAt(sheet, ref))).toEqual([
            { fc: '#0000FF' },
            { fc: '#0000FF' },
            { fc: '#0000FF' },
            {},
            { fs: 24 },
        ]);
    });

    test('name a style without a parent, so a cell keeps what the rule leaves alone', () => {
        const styles = openZip(exportOds(formatsBook([greater('1', [0, 0, 0, 0])])).bytes).read('styles.xml');
        expect(new TextDecoder().decode(styles)).toContain('<style:style style:name="cf1" style:family="table-cell"><');
    });

    test('that would fill the file on the styles stay in the list', () => {
        const crossing = Array.from({ length: 1000 }, (_, i) => greater('1', [i, 0, 2000 - i, 16_383]));
        const { bytes, warnings } = exportOds(formatsBook(crossing));
        expect(warnings).toEqual([]);
        expect(bytes.length).toBeLessThan(200_000);
        const [sheet] = importedBook(bytes, readOds).sheets;
        expect(Object.keys(sheet.records.conditionalFormat ?? {})).toHaveLength(1000);
    });
});

describe('validations', () => {
    const on = (column: number, rule: DataValidationRule): Validation => ({ rule, ranges: [[1, column, 6, column]] });
    const RULES: DataValidationRule[] = [
        { type: 'list', options: [{ text: 'gr,een' }, { text: 'bl;ue' }] },
        { type: 'list', source: { sheet: 'sheet-0', rect: [0, 0, 4, 0] }, reject: 1 },
        { type: 'number', kind: 'whole', condition: 'between', values: [1, 10], help: 'From 1\nto  10' },
        { type: 'number', condition: 'notBetween', values: [0.5, 1] },
        { type: 'length', condition: 'lessThanOrEqual', values: [5] },
        { type: 'length', condition: 'notBetween', values: [5, 6] },
        { type: 'date', condition: 'greaterThanOrEqual', values: [45_658] },
    ];

    test('come back as they were', () => {
        const rules = RULES.map((rule, column) => on(column, rule));
        const { bytes, warnings } = exportOds(validationsBook(rules));
        expect(warnings).toEqual([]);
        const { sheets, warnings: read } = importedBook(bytes, readOds);
        expect(read).toEqual([]);
        expect(unordered(sheets[0].records.validation)).toEqual(rules);
    });

    test('that overlap leave each cell its last one', () => {
        const rule = (value: number): DataValidationRule => ({ type: 'length', condition: 'equal', values: [value] });
        const { bytes } = exportOds(
            validationsBook([
                { rule: rule(1), ranges: [[0, 0, 3, 3]] },
                { rule: rule(2), ranges: [[1, 1, 1, 1]] },
            ]),
        );
        const { validation } = importedBook(bytes, readOds).sheets[0].records;
        const cells = Object.values(validation ?? {}).flatMap(({ ranges, rule }) =>
            ranges.map(([top, left, bottom, right]) => [
                'values' in rule && rule.values[0],
                (bottom - top + 1) * (right - left + 1),
            ]),
        );
        const covered = (value: number) =>
            cells.filter(([held]) => held === value).reduce((sum, [, count]) => sum + Number(count), 0);
        expect([covered(1), covered(2)]).toEqual([15, 1]);
    });

    test('of a list are counted when an option holds a quote, since Excel repairs the whole file for one', () => {
        const { bytes, warnings } = exportOds(
            validationsBook([on(0, { type: 'list', options: [{ text: 'red' }, { text: 'gr"een' }] })]),
        );
        expect(warnings).toEqual([{ code: 'validations-dropped', count: 1 }]);
        expect(importedBook(bytes, readOds).sheets[0].records.validation).toBeUndefined();
    });

    test('of a text are formulas, and a tick box is counted', () => {
        const { bytes, warnings } = exportOds(
            validationsBook([
                on(0, { type: 'text', match: 'exactly', text: 'a"b' }),
                on(1, { type: 'tickBox', checked: 'a', unchecked: 'b' }),
            ]),
        );
        expect(warnings).toEqual([{ code: 'validations-dropped', count: 1 }]);
        expect(new TextDecoder().decode(openZip(bytes).read('content.xml'))).toContain(
            'table:condition="of:is-true-formula(EXACT([.A2];&quot;a&quot;&quot;b&quot;))"',
        );
    });
});
