// The conditional-format evaluator on a book: color scales, comparison rules, data bars and formula rules, each sheet
// built with workbookOf and its rules held as records. Formula rules run through the old engine's evaluator over an
// old matrix of the same values, as the editor still does; withCfRanges edits an old rule.
import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatRecord, Scalar } from '@workspace/lib/sheets/ops';
import { toA1 } from '../../engine/a1-notation';
import type { Sheet } from '../../engine/book/handle';
import { cellsOf } from '../../engine/book/handle';
import { createArrayResolver } from '../../engine/cell-resolver';
import { createCfFormulaEvaluator, evaluateConditionalFormat, withCfRanges } from '../../engine/conditional-format';
import { FormulaEngine } from '../../engine/formula-engine';
import { functionCopy } from '../../engine/formula-shift';
import type { CellMatrix, ConditionalFormatRule, SingleRange } from '../../engine/types';
import { workbookOf } from '../book';

type Rule = ConditionalFormatRecord extends infer R ? (R extends unknown ? Omit<R, 'order'> : never) : never;

// The first sheet of a book holding `rows` from A1 and the rules in order, each under its own id.
function sheetOf(rows: readonly (readonly (Scalar | null)[])[], rules: readonly Rule[]): Sheet {
    const cells: Record<string, Scalar> = {};
    for (const [r, row] of rows.entries()) {
        for (const [c, v] of row.entries()) if (v !== null) cells[toA1(r, c)] = v;
    }
    const conditionalFormat = Object.fromEntries(rules.map((rule, i) => [`f${i}`, { ...rule, order: `a${i}` }]));
    const [sheet] = cellsOf(workbookOf({ cells, records: { conditionalFormat } })).sheets();
    return sheet;
}

const when = (
    conditionName: Extract<Rule, { type: 'default' }>['conditionName'],
    conditionValue: (string | number)[],
    ranges: Rule['ranges'],
    format: { textColor?: string | null; cellColor?: string | null } = { cellColor: '#ff0000' },
): Rule => ({ type: 'default', ranges, format, conditionName, conditionValue });

describe('engine/conditional-format — colorGradation', () => {
    test('2-color rule paints min/max cells with the configured stops', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1], [10]], [{ type: 'colorGradation', ranges: [[0, 0, 1, 0]], format: ['#00ff00', '#ff0000'] }]),
        );
        // 2-color: format[0] = max color, format[1] = min color
        expect(styles['1_0']?.cellColor).toBe('#00ff00');
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
    });

    test('3-color rule assigns format[0]/[1]/[2] to max/avg/min', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[0], [5], [10]],
                [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], format: ['#ff0000', '#ffff00', '#00ff00'] }],
            ),
        );
        expect(styles['2_0']?.cellColor).toBe('#ff0000');
        expect(styles['1_0']?.cellColor).toBe('#ffff00');
        expect(styles['0_0']?.cellColor).toBe('#00ff00');
    });

    test('interpolates between hex stops', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[0], [5], [10]],
                [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], format: ['#ff0000', '#00ff00'] }],
            ),
        );
        expect(styles['0_0']?.cellColor).toBe('#00ff00');
        expect(styles['2_0']?.cellColor).toBe('#ff0000');
        // 5 is halfway between 0 and 10.
        expect(styles['1_0']?.cellColor).toBe('rgb(128, 128, 0)');
    });

    test('interpolates between short hex stops as their long forms', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[0], [5], [10]], [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], format: ['#f00', '#0f0'] }]),
        );
        expect(styles['1_0']?.cellColor).toBe('rgb(128, 128, 0)');
    });

    test('interpolates between rgb() stops, their alpha dropped', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[0], [5], [10]],
                [
                    {
                        type: 'colorGradation',
                        ranges: [[0, 0, 2, 0]],
                        format: ['rgb(255, 0, 0)', 'rgba(0, 255, 0, 0.5)'],
                    },
                ],
            ),
        );
        expect(styles['1_0']?.cellColor).toBe('rgb(128, 128, 0)');
    });

    test('renders a color-scale rule whose stops are space-syntax rgb()', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[0], [5], [10]],
                [{ type: 'colorGradation', ranges: [[0, 0, 2, 0]], format: ['rgb(255 0 0)', 'rgb(0 255 0 / 50%)'] }],
            ),
        );
        expect(styles['1_0']?.cellColor).toBe('rgb(128, 128, 0)');
    });

    test('a scale over a cell an earlier rule styled sets its fill from its own stops', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[1]],
                [
                    when('greaterThan', [0], [[0, 0, 0, 0]], { cellColor: '#888888' }),
                    { type: 'colorGradation', ranges: [[0, 0, 0, 0]], format: ['#00ff00', '#0000ff'] },
                ],
            ),
        );
        // 2-color min stop is format[1].
        expect(styles['0_0']?.cellColor).toBe('#0000ff');
    });

    test('the rules apply in their order keys, not in the order they are listed', () => {
        const conditionalFormat = {
            late: { ...when('greaterThan', [0], [[0, 0, 0, 0]], { cellColor: '#0000ff' }), order: 'b' },
            early: { ...when('greaterThan', [0], [[0, 0, 0, 0]], { cellColor: '#00ff00' }), order: 'a' },
        };
        const [sheet] = cellsOf(workbookOf({ cells: { A1: 1 }, records: { conditionalFormat } })).sheets();
        expect(evaluateConditionalFormat(sheet)['0_0']?.cellColor).toBe('#0000ff');
    });
});

describe('engine/conditional-format — comparison rules', () => {
    test('greaterThan applies textColor + cellColor on matching cells only', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[5, 50]],
                [when('greaterThan', [10], [[0, 0, 0, 1]], { textColor: '#ffffff', cellColor: '#ff0000' })],
            ),
        );
        expect(styles['0_0']).toBeUndefined();
        expect(styles['0_1']).toEqual({ textColor: '#ffffff', cellColor: '#ff0000' });
    });

    test('greaterThanOrEqual / lessThanOrEqual include the boundary value', () => {
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[5, 10, 15]],
                [
                    when('greaterThanOrEqual', ['10'], [[0, 0, 0, 2]]),
                    when('lessThanOrEqual', ['10'], [[0, 0, 0, 2]], { textColor: '#0000ff' }),
                ],
            ),
        );
        expect(styles['0_0']).toEqual({ textColor: '#0000ff' });
        expect(styles['0_1']).toEqual({ cellColor: '#ff0000', textColor: '#0000ff' });
        expect(styles['0_2']).toEqual({ cellColor: '#ff0000' });
    });

    test('notEqual matches every cell except the condition value', () => {
        const styles = evaluateConditionalFormat(sheetOf([[0, 7]], [when('notEqual', ['0'], [[0, 0, 0, 1]])]));
        expect(styles['0_0']).toBeUndefined();
        expect(styles['0_1']?.cellColor).toBe('#ff0000');
    });

    test('notBetween matches numeric cells outside the bounds only, boundaries excluded', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[1, 2, 5, 8, 9]], [when('notBetween', ['2', '8'], [[0, 0, 0, 4]])]),
        );
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
        expect(styles['0_1']).toBeUndefined();
        expect(styles['0_2']).toBeUndefined();
        expect(styles['0_3']).toBeUndefined();
        expect(styles['0_4']?.cellColor).toBe('#ff0000');
    });

    test("a later rule without a text color does not erase an earlier rule's text color", () => {
        // Excel resolves each style property by rule precedence, and the xlsx importer relies on a null not clobbering.
        const styles = evaluateConditionalFormat(
            sheetOf(
                [[5]],
                [
                    when('greaterThan', ['0'], [[0, 0, 0, 0]], { textColor: '#ff0000', cellColor: null }),
                    when('greaterThan', ['1'], [[0, 0, 0, 0]], { textColor: null, cellColor: '#00ff00' }),
                ],
            ),
        );
        expect(styles['0_0']).toEqual({ textColor: '#ff0000', cellColor: '#00ff00' });
    });

    test('aboveAverage matches cells strictly greater than the mean', () => {
        const styles = evaluateConditionalFormat(sheetOf([[1, 2, 3, 100]], [when('aboveAverage', [], [[0, 0, 0, 3]])]));
        // mean = 26.5; only 100 is above
        expect(styles).toEqual({ '0_3': { cellColor: '#ff0000' } });
    });

    test('greaterThan skips text cells: ordering rules only match numbers', () => {
        // 'abc' > '5' is true in JS; Excel and Google never apply an ordering rule to a text cell.
        const styles = evaluateConditionalFormat(sheetOf([['abc']], [when('greaterThan', ['5'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']).toBeUndefined();
    });

    test('greaterThan coerces a string threshold and matches numeric cells', () => {
        const styles = evaluateConditionalFormat(sheetOf([[10]], [when('greaterThan', ['9'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
    });

    test('equal coerces both sides so a "5.0" threshold matches numeric cell 5', () => {
        const styles = evaluateConditionalFormat(sheetOf([[5]], [when('equal', ['5.0'], [[0, 0, 0, 0]])]));
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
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

describe('engine/conditional-format — dataBar', () => {
    test('all-positive range renders plus bars sized proportionally to max', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[10], [20], [40]], [{ type: 'dataBar', ranges: [[0, 0, 2, 0]], format: ['#638ec6'] }]),
        );
        const bar = { valueType: 'plus' as const, plusLen: 1, minusLen: 0, format: ['#638ec6'] };
        expect(styles['0_0']?.dataBar).toEqual({ ...bar, valueLen: 0.25 });
        expect(styles['1_0']?.dataBar).toEqual({ ...bar, valueLen: 0.5 });
        expect(styles['2_0']?.dataBar).toEqual({ ...bar, valueLen: 1 });
    });

    test('mixed positive/negative range uses minus + plus bars on the same row split', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[-5], [10]], [{ type: 'dataBar', ranges: [[0, 0, 1, 0]], format: ['#638ec6'] }]),
        );
        expect(styles['0_0']?.dataBar?.valueType).toBe('minus');
        expect(styles['1_0']?.dataBar?.valueType).toBe('plus');
    });

    test('a bar counts the numbers a formula computes', () => {
        const styles = evaluateConditionalFormat(
            sheetOf([[10], ['=A1*4']], [{ type: 'dataBar', ranges: [[0, 0, 1, 0]], format: ['#638ec6'] }]),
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
            end: { lastRow: 0, lastColumn: 0 },
        });
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
    });

    // xlsx sqrefs routinely run far past the used range, and each evaluation costs a ref shift and a parse.
    test('formula rules are not evaluated past the end they are given', () => {
        const seen: string[] = [];
        const styles = evaluateConditionalFormat(sheetOf([[1, 2]], [when('formula', ['=A1>0'], [[0, 0, 99, 2]])]), {
            evaluate: (_f, _sr, _sc, r, c) => {
                seen.push(`${r}_${c}`);
                return true;
            },
            end: { lastRow: 0, lastColumn: 1 },
        });
        expect(seen).toEqual(['0_0', '0_1']);
        expect(styles['0_0']?.cellColor).toBe('#ff0000');
        expect(styles['1_0']).toBeUndefined();
    });

    test('formula rules are not evaluated before the start they are given, and keep their anchor', () => {
        const seen: string[] = [];
        const anchors = new Set<string>();
        evaluateConditionalFormat(sheetOf([[1, 2, 3]], [when('formula', ['=A1>0'], [[0, 0, 99, 2]])]), {
            evaluate: (_f, ar, ac, r, c) => {
                seen.push(`${r}_${c}`);
                anchors.add(`${ar}_${ac}`);
                return true;
            },
            start: { row: 1, column: 1 },
            end: { lastRow: 2, lastColumn: 2 },
        });
        expect(seen).toEqual(['1_1', '1_2', '2_1', '2_2']);
        expect([...anchors]).toEqual(['0_0']);
    });
});

describe('engine/conditional-format — formula rules across several ranges', () => {
    // Rows 0-5 × columns 0-4, each cell holding row * 10 + column; the old engine's evaluator reads the old matrix.
    const values = Array.from({ length: 6 }, (_, r) => Array.from({ length: 5 }, (_, c) => r * 10 + c));
    const data: CellMatrix = values.map((row) => row.map((v) => ({ v, ct: { t: 'n', fa: 'General' } })));
    const formulas = {
        evaluate: createCfFormulaEvaluator(
            new FormulaEngine(),
            createArrayResolver([{ id: 's1', name: 'Sheet1', data }]),
            's1',
        ),
        end: { lastRow: 5, lastColumn: 4 },
    };
    const rectOf = ({ row, column }: SingleRange): [number, number, number, number] => [
        row[0],
        column[0],
        row[1],
        column[1],
    ];
    const formulaRule = (ranges: SingleRange[], formula: string): ConditionalFormatRule => ({
        type: 'default',
        order: 'a0',
        ranges,
        format: { cellColor: '#ff0000' },
        conditionName: 'formula',
        conditionRange: [],
        conditionValue: [formula],
    });
    const styled = (rules: ConditionalFormatRule[]) =>
        Object.keys(
            evaluateConditionalFormat(
                sheetOf(
                    values,
                    rules.map((rule) =>
                        when('formula', rule.type === 'default' ? rule.conditionValue : [], rule.ranges.map(rectOf)),
                    ),
                ),
                formulas,
            ),
        ).sort();

    test('every range evaluates from the top-left of the first range, like one split rule per range', () => {
        const first: SingleRange = { row: [0, 1], column: [0, 0] };
        const second: SingleRange = { row: [2, 5], column: [2, 3] };
        const multi = styled([formulaRule([first, second], '=A1>30')]);
        const split = styled([
            formulaRule([first], '=A1>30'),
            formulaRule([second], `=${functionCopy('A1>30', 2, 2)}`),
        ]);

        expect(multi).toEqual(split);
        expect(multi).toEqual(['3_2', '3_3', '4_2', '4_3', '5_2', '5_3']);
    });

    test('withCfRanges re-expresses a formula rule whose first range moves, so every kept cell keeps its color', () => {
        const rule = formulaRule(
            [
                { row: [0, 1], column: [0, 0] },
                { row: [3, 5], column: [1, 3] },
            ],
            '=A1>30',
        );
        const kept = withCfRanges(rule, [{ row: [4, 5], column: [2, 3] }]);

        expect(kept.ranges).toEqual([{ row: [4, 5], column: [2, 3] }]);
        expect(kept).toMatchObject({ conditionValue: ['=C5>30'] });
        expect(styled([kept])).toEqual(['4_2', '4_3', '5_2', '5_3']);
        expect(styled([rule])).toEqual(expect.arrayContaining(styled([kept])));
    });

    test('withCfRanges maps the new first range back by the shift a row delete gave it', () => {
        const rule = formulaRule([{ row: [2, 4], column: [0, 0] }], '=A3>0');
        // Rows 0-2 deleted: the kept rows 3-4 now sit at 0-1, and their old anchor was row 3.
        expect(withCfRanges(rule, [{ row: [0, 1], column: [0, 0] }], -3, 0)).toMatchObject({
            conditionValue: ['=A4>0'],
        });
    });

    test('withCfRanges only swaps the ranges of a rule without a formula', () => {
        const rule: ConditionalFormatRule = {
            type: 'default',
            order: 'a0',
            ranges: [{ row: [0, 3], column: [0, 0] }],
            format: { cellColor: '#ff0000' },
            conditionName: 'greaterThan',
            conditionRange: [],
            conditionValue: [2],
        };
        expect(withCfRanges(rule, [{ row: [2, 3], column: [0, 0] }])).toEqual({
            ...rule,
            ranges: [{ row: [2, 3], column: [0, 0] }],
        });
    });
});
