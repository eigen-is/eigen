// The evaluator's edges on a book: the comparison rules not in the base suite, dates, duplicates, the top and average
// rules, aggregation across a rule's ranges, and the bounds a whole-column rule stops at. A cell that holds no value is
// blank to every rule but a formula's, which runs at every cell up to the end it is given.
import { describe, expect, test } from 'bun:test';
import { toA1 } from '@workspace/formula/text';
import type { ScaleStop } from '@workspace/lib/sheets';
import type { CellAttrs, ConditionalFormatRecord, Scalar } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import { evaluateConditionalFormat } from '../../engine/conditional-format';
import { reader, workbookOf } from '../book';

type Rule = ConditionalFormatRecord extends infer R ? (R extends unknown ? Omit<R, 'order'> : never) : never;

// The first sheet of a book holding `rows` from A1, with the looks given, and the rules in order.
function sheetOf(
    rows: readonly (readonly (Scalar | null)[])[],
    rules: readonly Rule[],
    looks: readonly (readonly [string, CellAttrs])[] = [],
): Sheet {
    const cells: Record<string, Scalar> = {};
    for (const [r, row] of rows.entries()) {
        for (const [c, v] of row.entries()) if (v !== null) cells[toA1(r, c)] = v;
    }
    const conditionalFormat = Object.fromEntries(rules.map((rule, i) => [`f${i}`, { ...rule, order: `a${i}` }]));
    const [sheet] = reader(workbookOf({ cells, looks, records: { conditionalFormat } })).sheets();
    return sheet;
}

const RED = { bg: '#ff0000' };
const DATE = { fa: 'yyyy-MM-dd' };
const THREE: ScaleStop[] = [
    { color: '#00ff00', at: 'min' },
    { color: '#ffff00', at: { percentile: 50 } },
    { color: '#ff0000', at: 'max' },
];

const when = (
    conditionName: Extract<Rule, { type: 'default' }>['conditionName'],
    conditionValue: (string | number)[],
    ranges: Rule['ranges'],
): Rule => ({ type: 'default', ranges, look: RED, conditionName, conditionValue });

describe('engine/conditional-format edges — remaining comparison ops', () => {
    test('lessThan matches numeric cells strictly below the threshold', () => {
        const styles = evaluateConditionalFormat(sheetOf([[5, 10, 15]], [when('lessThan', ['10'], [[0, 0, 0, 2]])]));
        expect(styles).toEqual({ '0_0': RED });
    });

    test('between includes both bounds', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 2, 5, 8, 9]], [when('between', ['2', '8'], [[0, 0, 0, 4]])]),
        );
        expect(styles).toEqual({ '0_1': RED, '0_2': RED, '0_3': RED });
    });

    test('textContains substring-matches text and stringified numeric cells', () => {
        const rows = [['hello', 123, 'world']];
        const ell = evaluateConditionalFormat(sheetOf(rows, [when('textContains', ['ell'], [[0, 0, 0, 2]])]));
        expect(ell).toEqual({ '0_0': RED });
        const two = evaluateConditionalFormat(sheetOf(rows, [when('textContains', ['2'], [[0, 0, 0, 2]])]));
        expect(two).toEqual({ '0_1': RED });
    });

    test('textContains ignores case in both directions (Excel parity)', () => {
        // Excel's "Text that contains" is case-insensitive, and the xlsx importer maps containsText onto this rule.
        const apply = (needle: string) =>
            evaluateConditionalFormat(
                sheetOf([['abc', 'ABC', 'xbx', 'zzz']], [when('textContains', [needle], [[0, 0, 0, 3]])]),
            );
        expect(apply('b')).toEqual({ '0_0': RED, '0_1': RED, '0_2': RED });
        expect(apply('B')).toEqual({ '0_0': RED, '0_1': RED, '0_2': RED });
    });

    test('textContains still matches a digit against numeric and text cells', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[5, '5', 'six']], [when('textContains', ['5'], [[0, 0, 0, 2]])]),
        );
        expect(styles).toEqual({ '0_0': RED, '0_1': RED });
    });

    test('comparison rules skip empty rows in the apply range', () => {
        const styles = evaluateConditionalFormat(sheetOf([[5]], [when('greaterThan', ['0'], [[0, 0, 2, 0]])]));
        expect(styles).toEqual({ '0_0': RED });
    });

    test('a cell that holds only a look is blank to a comparison', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[5]], [when('lessThan', ['10'], [[0, 0, 0, 1]])], [['B1', { bg: '#eeeeee' }]]),
        );
        expect(styles).toEqual({ '0_0': RED });
    });
});

describe('engine/conditional-format edges — occurrenceDate', () => {
    // 2024-01-15 is serial 45306. The date field writes it with dashes.
    test.each(['2024-01-15', '2024/1/15'])('%s matches the cells that hold that day, at any time of it', (date) => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[45306, 45307, 45305.9, 45306.6, 45306]],
                [when('occurrenceDate', [date], [[0, 0, 0, 4]])],
                [['A1:D1', DATE]],
            ),
        );
        // The same serial without a date format, in E1, is a number, not a date.
        expect(styles).toEqual({ '0_0': RED, '0_3': RED });
    });
});

describe('engine/conditional-format edges — duplicateValue', () => {
    test("'0' styles every occurrence of a duplicated value", () => {
        const styles = evaluateConditionalFormat(sheetOf([[7, 8, 7]], [when('duplicateValue', ['0'], [[0, 0, 0, 2]])]));
        expect(styles).toEqual({ '0_0': RED, '0_2': RED });
    });

    test("'0' never counts blank cells as duplicates of each other", () => {
        // Excel's Duplicate Values rule ignores blanks, and such a rule is normally drawn over a mostly empty column.
        const styles = evaluateConditionalFormat(
            sheetOf([[5, null, null, '', ' ']], [when('duplicateValue', ['0'], [[0, 0, 0, 4]])]),
        );
        expect(styles).toEqual({});
    });

    test("'1' styles unique values but never a blank cell", () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[7, 8, 7, null]], [when('duplicateValue', ['1'], [[0, 0, 0, 3]])]),
        );
        expect(styles).toEqual({ '0_1': RED });
    });

    test('the duplicate map is per-range: the same value once in each range stays unique', () => {
        const rule = (mode: string) =>
            when(
                'duplicateValue',
                [mode],
                [
                    [0, 0, 0, 0],
                    [0, 1, 0, 1],
                ],
            );
        expect(evaluateConditionalFormat(sheetOf([[9, 9]], [rule('0')]))).toEqual({});
        expect(evaluateConditionalFormat(sheetOf([[9, 9]], [rule('1')]))).toEqual({ '0_0': RED, '0_1': RED });
    });
});

describe('engine/conditional-format edges — top10 family', () => {
    test('top10 ranks the numbers but applies by Number() coercion: a text "30" matches', () => {
        const styles = evaluateConditionalFormat(sheetOf([[10, 20, 30, '30']], [when('top10', ['2'], [[0, 0, 0, 3]])]));
        expect(styles).toEqual({ '0_1': RED, '0_2': RED, '0_3': RED });
    });

    test('top10 never styles a cell that holds no value, even when 0 wins', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[0, -5, null]], [when('top10', ['1'], [[0, 0, 0, 2]])], [['C1', { fa: '0.00' }]]),
        );
        expect(styles).toEqual({ '0_0': RED });
    });

    test('top10_percent takes floor(n% of count) items from the top', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 2, 3, 4]], [when('top10_percent', ['50'], [[0, 0, 0, 3]])]),
        );
        expect(styles).toEqual({ '0_2': RED, '0_3': RED });
    });

    test('last10 takes the bottom n items', () => {
        const styles = evaluateConditionalFormat(sheetOf([[1, 2, 3, 4]], [when('last10', ['2'], [[0, 0, 0, 3]])]));
        expect(styles).toEqual({ '0_0': RED, '0_1': RED });
    });

    test.each(['top10', 'last10'] as const)('%s with a count past the numbers there are styles them all', (name) => {
        const styles = evaluateConditionalFormat(sheetOf([[1, 2, 3]], [when(name, ['5'], [[0, 0, 0, 2]])]));
        expect(styles).toEqual({ '0_0': RED, '0_1': RED, '0_2': RED });
    });

    test('last10_percent takes floor(n% of count) items from the bottom', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 2, 3, 4]], [when('last10_percent', ['50'], [[0, 0, 0, 3]])]),
        );
        expect(styles).toEqual({ '0_0': RED, '0_1': RED });
    });

    test('a date is not ranked with the numbers', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 2, 45306]], [when('top10', ['1'], [[0, 0, 0, 2]])], [['C1', DATE]]),
        );
        expect(styles).toEqual({ '0_1': RED });
    });
});

describe('engine/conditional-format edges — above/belowAverage coercion', () => {
    test('belowAverage never styles a cell that holds no value', () => {
        // The mean of 1 and 3 is 2; the empty C1 is blank, not 0.
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 3, null]], [when('belowAverage', [], [[0, 0, 0, 2]])], [['C1', { fa: '0.00' }]]),
        );
        expect(styles).toEqual({ '0_0': RED });
    });

    test('aboveAverage applies to a numeric-looking text cell excluded from the mean', () => {
        // The mean of the numbers is 2; the text '100' coerces to 100 > 2.
        const styles = evaluateConditionalFormat(sheetOf([[1, 3, '100']], [when('aboveAverage', [], [[0, 0, 0, 2]])]));
        expect(styles).toEqual({ '0_1': RED, '0_2': RED });
    });
});

describe('engine/conditional-format edges — cross-range aggregation', () => {
    const both: Rule['ranges'] = [
        [0, 0, 0, 0],
        [0, 1, 0, 1],
    ];

    test('dataBar min/max aggregate across ALL ranges of the rule', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[-5, 10]], [{ type: 'dataBar', ranges: both, color: '#638ec6' }]),
        );
        // Global min -5 and max 10: plusLen round(10/15*10)/10, minusLen round(5/15*10)/10.
        expect(styles['0_0']?.dataBar).toEqual({ valueType: 'minus', minusLen: 0.3, valueLen: 1, color: '#638ec6' });
        expect(styles['0_1']?.dataBar).toEqual({
            valueType: 'plus',
            plusLen: 0.7,
            minusLen: 0.3,
            valueLen: 1,
            color: '#638ec6',
        });
    });

    test('colorGradation min/max aggregate across ALL ranges of the rule', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[1, 10]],
                [
                    {
                        type: 'colorGradation',
                        ranges: both,
                        stops: [
                            { color: '#ff0000', at: 'min' },
                            { color: '#00ff00', at: 'max' },
                        ],
                    },
                ],
            ),
        );
        // Per range, each cell would be its own min and max and both would take the min stop.
        expect(styles['0_0']?.bg).toBe('#ff0000');
        expect(styles['0_1']?.bg).toBe('#00ff00');
    });
});

describe('engine/conditional-format edges — whole-column rules', () => {
    // Excel writes a whole-column rule as A1:A1048576 and the xlsx importer passes the sqref through.
    test('a whole-column duplicateValue rule reads only the cells that hold a value', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[7], [8], [7]], [when('duplicateValue', ['0'], [[0, 0, 1048575, 0]])]),
        );
        expect(styles).toEqual({ '0_0': RED, '2_0': RED });
    });

    test('a whole-sheet comparison rule styles only the cells that hold a value', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [
                    [1, 2],
                    [3, null],
                ],
                [when('greaterThan', ['0'], [[0, 0, 1048575, 16383]])],
            ),
        );
        expect(styles).toEqual({ '0_0': RED, '0_1': RED, '1_0': RED });
    });

    test('a whole-column formula rule is evaluated up to its end only', () => {
        const seen: string[] = [];
        evaluateConditionalFormat(sheetOf([[1], [2], [3]], [when('formula', ['=A1>0'], [[0, 0, 1048575, 0]])]), {
            evaluate: (_key, r, c) => {
                seen.push(`${r}_${c}`);
                return false;
            },
            within: [0, 0, 2, 0],
        });
        expect(seen).toEqual(['0_0', '1_0', '2_0']);
    });
});

describe('engine/conditional-format edges — formula scan', () => {
    test("the evaluator runs per cell with the rule's key, empty cells included", () => {
        const calls: [string, number, number][] = [];
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[1], [2]],
                [
                    when(
                        'formula',
                        ['=RC>0'],
                        [
                            [0, 0, 0, 1],
                            [1, 0, 1, 0],
                        ],
                    ),
                ],
            ),
            {
                evaluate: (key, row, column) => {
                    calls.push([key, row, column]);
                    return true;
                },
                within: [0, 0, 1, 1],
            },
        );
        expect(calls).toEqual([
            ['=RC>0', 0, 0],
            ['=RC>0', 0, 1],
            ['=RC>0', 1, 0],
        ]);
        expect(styles).toEqual({ '0_0': RED, '0_1': RED, '1_0': RED });
    });

    test('non-boolean evaluator results pass through !!Number(): "2" applies, "0" and "x" do not', () => {
        const styles = evaluateConditionalFormat(sheetOf([[1, 1, 1]], [when('formula', ['=X'], [[0, 0, 0, 2]])]), {
            evaluate: (_key, _r, c) => (c === 0 ? '2' : c === 1 ? '0' : 'x'),
            within: [0, 0, 0, 2],
        });
        expect(styles).toEqual({ '0_0': RED });
    });
});

describe('engine/conditional-format edges — scales, bars and blanks', () => {
    test('a data bar over negatives draws none on a zero', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[-5], [0], [10]], [{ type: 'dataBar', ranges: [[0, 0, 2, 0]], color: '#638ec6' }]),
        );
        expect(styles['0_0']?.dataBar?.valueType).toBe('minus');
        expect(styles['1_0']).toBeUndefined();
        expect(styles['2_0']?.dataBar?.valueType).toBe('plus');
    });

    test("a 3-stop scale's middle stop sits on the 50th percentile, as Excel's default midpoint", () => {
        // The average of 0, 2 and 10 is 4, their median 2, so 2 takes the middle stop itself.
        const styles = evaluateConditionalFormat(
            sheetOf([[0], [2], [10]], [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], stops: THREE }]),
        );
        expect(styles['1_0']?.bg).toBe('#ffff00');
    });

    test('a scale between two fixed numbers styles the numbers of its range and nothing in a range without one', () => {
        const stops: ScaleStop[] = [
            { color: '#000000', at: { number: 0 } },
            { color: '#00ff00', at: { number: 1 } },
        ];
        const styled = (rows: (Scalar | null)[][]) =>
            evaluateConditionalFormat(
                sheetOf(rows, [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], stops }], [['A3', DATE]]),
            );
        expect(styled([['x'], [null], [45_000]])).toEqual({});
        expect(styled([['x'], [0.5], [45_000]])).toEqual({ '1_0': { bg: 'rgb(0, 128, 0)' } });
    });

    test('a stop written as #rgba blends as its color', () => {
        const stops: ScaleStop[] = [
            { color: '#f00f', at: 'min' },
            { color: '#00ff', at: 'max' },
        ];
        const styles = evaluateConditionalFormat(
            sheetOf([[0], [1], [2]], [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], stops }]),
        );
        expect(styles['1_0']?.bg).toBe('rgb(128, 0, 128)');
    });

    test('an even count puts the middle stop between the two middle numbers', () => {
        // The 50th percentile of 0, 2, 4 and 10 is 3, so 4 lies a seventh of the way from yellow to red.
        const styles = evaluateConditionalFormat(
            sheetOf([[0], [2], [4], [10]], [{ type: 'colorGradation', ranges: [[0, 0, 3, 0]], stops: THREE }]),
        );
        expect(styles['2_0']?.bg).toBe('rgb(255, 219, 0)');
    });

    test('a comparison skips a cell of only spaces, as a blank', () => {
        const styles = evaluateConditionalFormat(sheetOf([[' ', 'y']], [when('notEqual', ['x'], [[0, 0, 0, 1]])]));
        expect(styles).toEqual({ '0_1': RED });
    });
});
