// The conditional-format evaluator on a book: color scales, comparison rules, data bars and formula rules, each sheet
// built with workbookOf and its rules held as records. A formula rule runs through the evaluator a test hands it.
import { describe, expect, test } from 'bun:test';
import { toA1 } from '@workspace/formula/text';
import type { RuleLook, ScaleStop } from '@workspace/lib/sheets';
import type { CellAttrs, ConditionalFormatRecord, Scalar } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import type { DataBar } from '../../engine/conditional-format';
import { evaluateConditionalFormat, withRuleLook } from '../../engine/conditional-format';
import { reader, workbookOf } from '../book';

type Rule = ConditionalFormatRecord extends infer R ? (R extends unknown ? Omit<R, 'order'> : never) : never;

// The first sheet of a book holding `rows` from A1 and the rules in order, each under its own id.
function sheetOf(rows: readonly (readonly (Scalar | null)[])[], rules: readonly Rule[]): Sheet {
    const cells: Record<string, Scalar> = {};
    for (const [r, row] of rows.entries()) {
        for (const [c, v] of row.entries()) if (v !== null) cells[toA1(r, c)] = v;
    }
    const conditionalFormat = Object.fromEntries(rules.map((rule, i) => [`f${i}`, { ...rule, order: `a${i}` }]));
    const [sheet] = reader(workbookOf({ cells, records: { conditionalFormat } })).sheets();
    return sheet;
}

const when = (
    conditionName: Extract<Rule, { type: 'default' }>['conditionName'],
    conditionValue: (string | number)[],
    ranges: Rule['ranges'],
    look: RuleLook = { bg: '#ff0000' },
): Rule => ({ type: 'default', ranges, look, conditionName, conditionValue });

const scale = (ranges: Rule['ranges'], ...stops: ScaleStop[]): Rule => ({ type: 'colorGradation', ranges, stops });
const stop = (color: string, at: ScaleStop['at']): ScaleStop => ({ color, at });

describe('engine/conditional-format — colorGradation', () => {
    test('2-color rule paints min/max cells with the configured stops', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1], [10]], [scale([[0, 0, 1, 0]], stop('#ff0000', 'min'), stop('#00ff00', 'max'))]),
        );
        expect(styles['1_0']?.bg).toBe('#00ff00');
        expect(styles['0_0']?.bg).toBe('#ff0000');
    });

    test('3-color rule paints min, the 50th percentile and max with its stops', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[0], [5], [10]],
                [
                    scale(
                        [[0, 0, 2, 0]],
                        stop('#00ff00', 'min'),
                        stop('#ffff00', { percentile: 50 }),
                        stop('#ff0000', 'max'),
                    ),
                ],
            ),
        );
        expect(styles['2_0']?.bg).toBe('#ff0000');
        expect(styles['1_0']?.bg).toBe('#ffff00');
        expect(styles['0_0']?.bg).toBe('#00ff00');
    });

    test.each<[string, string, string]>([
        ['hex stops', '#00ff00', '#ff0000'],
        ['short hex stops as their long forms', '#0f0', '#f00'],
        ['rgb() stops, their alpha dropped', 'rgba(0, 255, 0, 0.5)', 'rgb(255, 0, 0)'],
        ['space-syntax rgb() stops', 'rgb(0 255 0 / 50%)', 'rgb(255 0 0)'],
    ])('interpolates between %s', (_, low, high) => {
        const styles = evaluateConditionalFormat(
            sheetOf([[0], [5], [10]], [scale([[0, 0, 2, 0]], stop(low, 'min'), stop(high, 'max'))]),
        );
        // 5 is halfway between 0 and 10.
        expect(styles['1_0']?.bg).toBe('rgb(128, 128, 0)');
    });

    // Black to white, so a gray says a value stands halfway between the two stops.
    const [black, gray, white] = ['#000000', 'rgb(128, 128, 128)', '#ffffff'];
    test.each<[string, ScaleStop['at'], ScaleStop['at'], number[], string[]]>([
        [
            'numbers, the colors held outside them',
            { number: 5 },
            { number: 15 },
            [0, 5, 10, 20],
            [black, black, gray, white],
        ],
        [
            'percents of the way from the lowest to the highest',
            { percent: 0 },
            { percent: 50 },
            [10, 42, 74, 138],
            [black, gray, white, white],
        ],
        [
            'percentiles of the values',
            { percentile: 25 },
            { percentile: 75 },
            [1, 2, 3, 4, 100],
            [black, black, gray, white, white],
        ],
    ])('places stops at %s', (_, low, high, values, colors) => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                values.map((v) => [v]),
                [scale([[0, 0, values.length - 1, 0]], stop(black, low), stop(white, high))],
            ),
        );
        expect(values.map((_v, r) => styles[`${r}_0`]?.bg)).toEqual(colors);
    });

    // A1:A4 between two limits, the answer at each limit's key given beside it.
    const limited = (low: ScaleStop['at'], high: ScaleStop['at'], answers?: Record<string, unknown>) => {
        const sheet = sheetOf([[0], [5], [10], [20]], [scale([[0, 0, 3, 0]], stop(black, low), stop(white, high))]);
        const evaluate = (key: string, row: number, column: number) =>
            row === 0 && column === 0 ? answers?.[key] : undefined;
        const styles = evaluateConditionalFormat(sheet, answers && { evaluate, within: [0, 0, 1, 0] });
        return [0, 1, 2, 3].map((r) => styles[`${r}_0`]?.bg);
    };
    const [LOW, HIGH] = ['=[s2]!R1C1', '=[s2]!R2C1'];

    test.each<[string, ScaleStop['at'], ScaleStop['at'], Record<string, unknown>, string[]]>([
        [
            'numbers, over all its cells, also those past the part a formula rule is asked in',
            { number: LOW },
            { number: HIGH },
            { [LOW]: 0, [HIGH]: 10 },
            [black, gray, white, white],
        ],
        ['a percent', 'min', { percent: HIGH }, { [HIGH]: 50 }, [black, gray, white, white]],
        ['a percentile', { percentile: LOW }, 'max', { [LOW]: 0 }, [black, 'rgb(64, 64, 64)', gray, white]],
        ['a blank cell as 0', { number: LOW }, { number: 10 }, { [LOW]: null }, [black, gray, white, white]],
        // As Excel draws the two.
        [
            'a percent past 100',
            'min',
            { percent: HIGH },
            { [HIGH]: 200 },
            [black, 'rgb(32, 32, 32)', 'rgb(64, 64, 64)', gray],
        ],
        ['out of order', { number: LOW }, { number: HIGH }, { [LOW]: 10, [HIGH]: 0 }, [black, gray, white, white]],
    ])('a limit at a formula is read once at A1: %s', (_, low, high, answers, colors) => {
        expect(limited(low, high, answers)).toEqual(colors);
    });

    test.each<[string, ScaleStop['at'], unknown]>([
        ['an answer that is no number', { number: HIGH }, '10'],
        ['a percentile below 0', { percentile: HIGH }, -1],
    ])('a scale with a limit at %s draws nothing', (_, high, answer) => {
        expect(limited('min', high, { [HIGH]: answer })).toEqual(Array(4).fill(undefined));
    });

    test('a scale with a limit at a formula is skipped by a reader that asks no formula', () => {
        expect(limited('min', { number: HIGH })).toEqual(Array(4).fill(undefined));
    });

    test('a scale over a cell an earlier rule styled sets its fill from its own stops', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[1]],
                [
                    when('greaterThan', [0], [[0, 0, 0, 0]], { bg: '#888888' }),
                    scale([[0, 0, 0, 0]], stop('#0000ff', 'min'), stop('#00ff00', 'max')),
                ],
            ),
        );
        expect(styles['0_0']?.bg).toBe('#0000ff');
    });

    test('the rules apply in their order keys, not in the order they are listed', () => {
        const conditionalFormat = {
            late: { ...when('greaterThan', [0], [[0, 0, 0, 0]], { bg: '#0000ff' }), order: 'b' },
            early: { ...when('greaterThan', [0], [[0, 0, 0, 0]], { bg: '#00ff00' }), order: 'a' },
        };
        const [sheet] = reader(workbookOf({ cells: { A1: 1 }, records: { conditionalFormat } })).sheets();
        expect(evaluateConditionalFormat(sheet)['0_0']?.bg).toBe('#0000ff');
    });
});

describe('engine/conditional-format — comparison rules', () => {
    test('greaterThan gives its whole look to matching cells only', () => {
        const look: RuleLook = { fc: '#ffffff', bg: '#ff0000', bl: 1, it: 1, un: 1, cl: 1 };
        const styles = evaluateConditionalFormat(sheetOf([[5, 50]], [when('greaterThan', [10], [[0, 0, 0, 1]], look)]));
        expect(styles['0_0']).toBeUndefined();
        expect(styles['0_1']).toEqual(look);
    });

    test('greaterThanOrEqual / lessThanOrEqual include the boundary value', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[5, 10, 15]],
                [
                    when('greaterThanOrEqual', ['10'], [[0, 0, 0, 2]]),
                    when('lessThanOrEqual', ['10'], [[0, 0, 0, 2]], { fc: '#0000ff' }),
                ],
            ),
        );
        expect(styles['0_0']).toEqual({ fc: '#0000ff' });
        expect(styles['0_1']).toEqual({ bg: '#ff0000', fc: '#0000ff' });
        expect(styles['0_2']).toEqual({ bg: '#ff0000' });
    });

    test('notEqual matches every cell except the condition value', () => {
        const styles = evaluateConditionalFormat(sheetOf([[0, 7]], [when('notEqual', ['0'], [[0, 0, 0, 1]])]));
        expect(styles['0_0']).toBeUndefined();
        expect(styles['0_1']?.bg).toBe('#ff0000');
    });

    test('notBetween matches numeric cells outside the bounds only, boundaries excluded', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 2, 5, 8, 9]], [when('notBetween', ['2', '8'], [[0, 0, 0, 4]])]),
        );
        expect(styles['0_0']?.bg).toBe('#ff0000');
        expect(styles['0_1']).toBeUndefined();
        expect(styles['0_2']).toBeUndefined();
        expect(styles['0_3']).toBeUndefined();
        expect(styles['0_4']?.bg).toBe('#ff0000');
    });

    test("a later rule without a text color does not erase an earlier rule's text color", () => {
        // Excel resolves each style property by rule precedence.
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[5]],
                [
                    when('greaterThan', ['0'], [[0, 0, 0, 0]], { fc: '#ff0000', bl: 1 }),
                    when('greaterThan', ['1'], [[0, 0, 0, 0]], { bg: '#00ff00' }),
                ],
            ),
        );
        expect(styles['0_0']).toEqual({ fc: '#ff0000', bl: 1, bg: '#00ff00' });
    });

    test('aboveAverage matches cells strictly greater than the mean', () => {
        const styles = evaluateConditionalFormat(sheetOf([[1, 2, 3, 100]], [when('aboveAverage', [], [[0, 0, 0, 3]])]));
        // mean = 26.5; only 100 is above
        expect(styles).toEqual({ '0_3': { bg: '#ff0000' } });
    });

    test('greaterThan skips text cells: ordering rules only match numbers', () => {
        // 'abc' > '5' is true in JS; Excel and Google never apply an ordering rule to a text cell.
        const styles = evaluateConditionalFormat(sheetOf([['abc']], [when('greaterThan', ['5'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']).toBeUndefined();
    });

    test('greaterThan coerces a string threshold and matches numeric cells', () => {
        const styles = evaluateConditionalFormat(sheetOf([[10]], [when('greaterThan', ['9'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']?.bg).toBe('#ff0000');
    });

    test('equal coerces both sides so a "5.0" threshold matches numeric cell 5', () => {
        const styles = evaluateConditionalFormat(sheetOf([[5]], [when('equal', ['5.0'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']?.bg).toBe('#ff0000');
    });

    test('notEqual coerces both sides so a "5.0" threshold excludes numeric cell 5', () => {
        const styles = evaluateConditionalFormat(sheetOf([[5]], [when('notEqual', ['5.0'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']).toBeUndefined();
    });

    test('equal compares an error by its text', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([['=1/0', '#DIV/0!']], [when('equal', ['#DIV/0!'], [[0, 0, 0, 1]])]),
        );
        expect(Object.keys(styles).sort()).toEqual(['0_0', '0_1']);
    });
});

describe('engine/conditional-format — stop', () => {
    const stopping = (rule: Rule): Rule => (rule.type === 'default' ? { ...rule, stop: 1 } : rule);

    test('a stop rule that styles a cell keeps the rules before it from styling that cell', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[5, 50]],
                [
                    { type: 'dataBar', ranges: [[0, 0, 0, 1]], color: '#638ec6' },
                    when('greaterThan', [0], [[0, 0, 0, 1]], { bg: '#ff0000', bl: 1 }),
                    stopping(when('greaterThan', [10], [[0, 0, 0, 1]], { fc: '#0000ff' })),
                    when('greaterThan', [0], [[0, 0, 0, 1]], { it: 1 }),
                ],
            ),
        );
        expect(styles['0_0']).toMatchObject({ bg: '#ff0000', bl: 1, it: 1, dataBar: { color: '#638ec6' } });
        expect(styles['0_1']).toEqual({ fc: '#0000ff', it: 1 });
    });
});

describe('engine/conditional-format — dataBar', () => {
    test('all-positive range renders plus bars sized proportionally to max', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[10], [20], [40]], [{ type: 'dataBar', ranges: [[0, 0, 2, 0]], color: '#638ec6' }]),
        );
        const bar = { valueType: 'plus' as const, plusLen: 1, minusLen: 0, color: '#638ec6' };
        expect(styles['0_0']?.dataBar).toEqual({ ...bar, valueLen: 0.25 });
        expect(styles['1_0']?.dataBar).toEqual({ ...bar, valueLen: 0.5 });
        expect(styles['2_0']?.dataBar).toEqual({ ...bar, valueLen: 1 });
    });

    test('mixed positive/negative range uses minus + plus bars on the same row split', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[-5], [10]], [{ type: 'dataBar', ranges: [[0, 0, 1, 0]], color: '#638ec6' }]),
        );
        expect(styles['0_0']?.dataBar?.valueType).toBe('minus');
        expect(styles['1_0']?.dataBar?.valueType).toBe('plus');
    });

    test('a bar counts the numbers a formula computes', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[10], ['=A1*4']], [{ type: 'dataBar', ranges: [[0, 0, 1, 0]], color: '#638ec6' }]),
        );
        expect(styles['0_0']?.dataBar).toMatchObject({ valueLen: 0.25 });
        expect(styles['1_0']?.dataBar).toMatchObject({ valueLen: 1 });
    });
});

describe('engine/conditional-format — empty and formula rules', () => {
    test('a sheet without rules returns an empty map', () => {
        expect(evaluateConditionalFormat(sheetOf([[1, 2]], []))).toEqual({});
    });

    test('formula rules are skipped when no evaluator is supplied', () => {
        expect(evaluateConditionalFormat(sheetOf([[1]], [when('formula', ['=A1>0'], [[0, 0, 0, 0]])]))).toEqual({});
    });

    test('formula rules apply when an evaluator is supplied', () => {
        const styles = evaluateConditionalFormat(sheetOf([[1]], [when('formula', ['=A1>0'], [[0, 0, 0, 0]])]), {
            evaluate: () => true,
            within: [0, 0, 0, 0],
        });
        expect(styles['0_0']?.bg).toBe('#ff0000');
    });

    // xlsx sqrefs routinely run far past the used range, and each evaluation costs a ref shift and a parse.
    test('formula rules are not evaluated past the part of the grid they are given', () => {
        const seen: string[] = [];
        const styles = evaluateConditionalFormat(sheetOf([[1, 2]], [when('formula', ['=A1>0'], [[0, 0, 99, 2]])]), {
            evaluate: (_key, r, c) => {
                seen.push(`${r}_${c}`);
                return true;
            },
            within: [0, 0, 0, 1],
        });
        expect(seen).toEqual(['0_0', '0_1']);
        expect(styles['0_0']?.bg).toBe('#ff0000');
        expect(styles['1_0']).toBeUndefined();
    });

    test('formula rules are not evaluated before the part of the grid they are given', () => {
        const seen: string[] = [];
        evaluateConditionalFormat(sheetOf([[1, 2, 3]], [when('formula', ['=A1>0'], [[0, 0, 99, 2]])]), {
            evaluate: (_key, r, c) => {
                seen.push(`${r}_${c}`);
                return true;
            },
            within: [1, 1, 2, 2],
        });
        expect(seen).toEqual(['1_1', '1_2', '2_1', '2_2']);
    });
});

describe('engine/conditional-format — a cell drawn with its rules', () => {
    test("wears a rule's colors, bold, italic, underline and strikethrough over its own look", () => {
        const look: CellAttrs = { ff: 2, fs: 14, fc: '#111111', bg: '#eeeeee', ht: 0 };
        const rule: RuleLook = { fc: '#0000ff', bl: 1, it: 1, un: 1, cl: 1 };
        expect(withRuleLook(look, rule)).toEqual({ ...look, fc: '#0000ff', bl: 1, it: 1, un: 1, cl: 1 });
    });

    test("keeps the cell's own bold under a rule that only colors, and is the cell's look with no rule", () => {
        const look: CellAttrs = { bl: 1, fc: '#111111' };
        expect(withRuleLook(look, { bg: '#ff0000' })).toEqual({ bl: 1, fc: '#111111', bg: '#ff0000' });
        expect(withRuleLook(look, null)).toBe(look);
    });

    test("leaves a data bar out of the cell's look", () => {
        const dataBar: DataBar = { valueType: 'plus', valueLen: 1, color: '#638ec6', plusLen: 1, minusLen: 0 };
        expect(withRuleLook({}, { dataBar })).toEqual({});
    });
});
