import { describe, expect, spyOn, test } from 'bun:test';
import { Evaluator } from '../../eval/evaluator';
import { compare } from '../../eval/operators';
import * as selectionModule from '../../eval/selection';
import { selection } from '../../eval/selection';
import { FUNCTIONS } from '../../functions/library';
import type { Literal, SheetSource } from '../../index';
import { CALC, DIV0, Engine, NA, REF, VALUE } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { CellKind } from '../../store/column';
import { ColumnIndex } from '../../store/column-index';
import { Workbook } from '../../store/workbook';
import { Token } from '../../text/lexer';
import type { ArrayValue, Reference, Scalar } from '../../values/value';
import { isArray, ValueType } from '../../values/value';
import type { Cells } from '../recalc/support';
import { engineOf, evaluate, valueAt } from '../recalc/support';

const ALL = Number.POSITIVE_INFINITY;

const T = true;
const F = false;

// What each of the first `rows` elements of a comparison answers, read by a formula of its own per element: the
// first of them asks the column first, and the others meet its index.
function answers(comparison: string, cells: Cells, rows: number) {
    const probes: Record<string, string> = {};
    for (let r = 1; r <= rows; r += 1) probes[`N${r}`] = `=INDEX(${comparison},${r})`;
    const engine = engineOf({ s1: { ...cells, ...probes }, s2: { A1: 1, A2: 'x', A3: 1 } });
    engine.recalc(ALL);
    return Object.keys(probes).map((label) => valueAt(engine, label));
}

// One sheet whose first columns hold `columns`, top down, and no formula.
function sheetOf(columns: readonly (readonly (Literal | undefined)[])[]): SheetSource {
    return {
        id: 's1',
        name: 'Sheet1',
        cells: (cell) => {
            for (const [c, values] of columns.entries()) {
                for (const [row, value] of values.entries()) if (value !== undefined) cell(row, c, value, null);
            }
        },
    };
}

function evaluatorOf(columns: readonly (readonly (Literal | undefined)[])[]): Evaluator {
    const workbook = new Workbook([sheetOf(columns)], false);
    return new Evaluator(workbook, FUNCTIONS, new Recalc(workbook, FUNCTIONS, 0, 0, false));
}

function areaOf(top: number, bottom: number, column = 0): Reference {
    return { type: ValueType.Reference, sheet: 0, top, left: column, bottom, right: column, next: null };
}

// An array as its stored elements and where their runs end.
function storedOf(value: Scalar | ArrayValue) {
    if (!isArray(value)) return value;
    return {
        rows: value.rows,
        items: Array.from(value.items),
        ends: value.rowEnds === null ? null : [...value.rowEnds],
    };
}

describe('a column compared with one value', () => {
    test('a number key equals on 15 digits, and never a text that reads as the number', () => {
        const cells = { A1: 0.3, A2: '=0.1+0.2', A3: '0.3', A4: 1, A5: 0.3, A6: '=A4*2' };
        expect(answers('A1:A6=0.3', cells, 6)).toEqual([T, T, F, F, T, F]);
        expect(answers('0.3=A1:A6', cells, 6)).toEqual([T, T, F, F, T, F]);
        expect(answers('A1:A6<>0.3', cells, 6)).toEqual([F, F, T, T, F, T]);
        expect(answers('A1:A6=2', cells, 6)).toEqual([F, F, F, F, F, T]);
        const long = { A1: 1234567890123457, A2: 1234567890123490, A3: '1234567890123456', B1: 1234567890123456 };
        expect(answers('A1:A3=B1', long, 3)).toEqual([T, F, F]);
    });

    test('a text key equals in any letter case, takes no wildcard, and one no cell holds equals nothing', () => {
        const cells = { A1: 'ab', A2: 'AB', A3: 'a*', A4: 'x', A5: 7, A6: 'İ', A7: 'i' };
        expect(answers('A1:A7="Ab"', cells, 7)).toEqual([T, T, F, F, F, F, F]);
        expect(answers('A1:A7="a*"', cells, 7)).toEqual([F, F, T, F, F, F, F]);
        expect(answers('A1:A7="nokey"', cells, 7)).toEqual([F, F, F, F, F, F, F]);
        expect(answers('"nokey"<>A1:A7', cells, 7)).toEqual([T, T, T, T, T, T, T]);
        expect(answers('A1:A7="7"', cells, 7)).toEqual([F, F, F, F, F, F, F]);
        expect(answers('A1:A7="I"', cells, 7)).toEqual([F, F, F, F, F, F, T]);
    });

    test('a boolean key equals booleans only', () => {
        const cells = { A1: true, A2: 1, A3: 'TRUE', A4: false, A6: true };
        expect(answers('A1:A6=TRUE', cells, 6)).toEqual([T, F, F, F, F, T]);
        expect(answers('A1:A6<>TRUE', cells, 6)).toEqual([F, T, T, T, T, F]);
        expect(answers('A1:A6=FALSE', cells, 6)).toEqual([F, F, F, T, T, F]);
    });

    test('a key a blank equals takes the empty cells, the tail of the range under the last cell too', () => {
        const cells = { A1: 0, A2: '', A3: false, A5: 1, A6: 'x' };
        expect(answers('A1:A8=0', cells, 8)).toEqual([T, F, F, T, F, F, T, T]);
        expect(answers('A1:A8=""', cells, 8)).toEqual([F, T, F, T, F, F, T, T]);
        expect(answers('A1:A8=FALSE', cells, 8)).toEqual([F, F, T, T, F, F, T, T]);
        expect(answers('A1:A8=C1', cells, 8)).toEqual([T, T, T, T, F, F, T, T]);
        expect(answers('C1<>A1:A8', cells, 8)).toEqual([F, F, F, F, T, T, F, F]);
        expect(answers('A1:A8<>0', cells, 8)).toEqual([F, T, T, F, T, T, F, F]);
        expect(answers('A1:A8=1', cells, 8)).toEqual([F, F, F, F, T, F, F, F]);
        // The column's last cell holds a formula whose value is a blank.
        expect(answers('A1:A4=0', { A1: 1, A3: '=Z9' }, 4)).toEqual([F, T, T, T]);
    });

    test('a cell that holds an error answers it, and an error key comes first only from the left', () => {
        const cells = { A1: 1, A2: NA, A3: '=1/0', A4: 1 };
        expect(answers('A1:A5=1', cells, 5)).toEqual([T, NA, DIV0, T, F]);
        expect(answers('A1:A5<>1', cells, 5)).toEqual([F, NA, DIV0, F, T]);
        expect(answers('1=A1:A5', cells, 5)).toEqual([T, NA, DIV0, T, F]);
        expect(answers('A1:A5=#VALUE!', cells, 5)).toEqual([VALUE, NA, DIV0, VALUE, VALUE]);
        expect(answers('#VALUE!=A1:A5', cells, 5)).toEqual([VALUE, VALUE, VALUE, VALUE, VALUE]);
        expect(answers('A1:A5<>#VALUE!', { A1: 1, A2: 'x' }, 5)).toEqual([VALUE, VALUE, VALUE, VALUE, VALUE]);
    });

    test('ranges of unequal height, one that starts below row 1, one past the column, and a column that is not', () => {
        const cells = { A1: 1, A2: 2, A3: 1, B1: 2, B2: 2, B3: 2, B4: 2, B5: 2 };
        expect(answers('(A1:A3=1)*(B1:B5=2)', cells, 5)).toEqual([1, 0, 1, NA, NA]);
        expect(answers('A2:A3=1', cells, 2)).toEqual([F, T]);
        expect(answers('A3:A9=1', cells, 7)).toEqual([T, F, F, F, F, F, F]);
        expect(answers('A7:A9=0', cells, 3)).toEqual([T, T, T]);
        expect(answers('Z1:Z4=0', cells, 4)).toEqual([T, T, T, T]);
        expect(answers('Z1:Z4<>0', cells, 4)).toEqual([F, F, F, F]);
        expect(answers('Z1:Z4=1', cells, 4)).toEqual([F, F, F, F]);
        expect(answers('Z1:Z4=#N/A', cells, 4)).toEqual([NA, NA, NA, NA]);
        expect(answers('Sheet2!A1:A4=1', cells, 4)).toEqual([T, F, T, F]);
        expect(answers('SUM(--(A:A=1))', cells, 1)).toEqual([2]);
        expect(answers('SUM(--(A:A=0))', cells, 1)).toEqual([1048573]);
    });

    test('formulas among the keys are computed before the comparison reads them', () => {
        const cells = { A1: '=A2+1', A2: '=A3+1', A3: 1, C1: '=A1' };
        expect(answers('A1:A3=C1', cells, 3)).toEqual([T, F, F]);
        expect(answers('C1=A1:A3', cells, 3)).toEqual([T, F, F]);
    });

    test('the first match, the last one, a match of TRUE, a sum, a third factor and a lookup read the answers', () => {
        const cells = {
            ...{ A1: 'a', A2: 'b', A3: 'a', A4: 'b', A5: 'a', A6: 'b' },
            ...{ B1: 1, B2: 2, B3: 2, B4: 2, B5: 2, B6: 1 },
            ...{ C1: 10, C2: 20, C3: 30, C4: 40, C5: 50, C6: 60 },
        };
        expect(evaluate('=MATCH(1,(A1:A6="a")*(B1:B6=2),0)', cells)).toBe(3);
        expect(evaluate('=XMATCH(1,(A1:A6="a")*(B1:B6=2),0,-1)', cells)).toBe(5);
        expect(evaluate('=MATCH(TRUE,B1:B6=2,0)', cells)).toBe(2);
        expect(evaluate('=MATCH(1,(A1:A6="c")*(B1:B6=2),0)', cells)).toEqual(NA);
        expect(evaluate('=SUM((A1:A6="a")*(B1:B6=2))', cells)).toBe(2);
        expect(evaluate('=SUM((A1:A6="a")*(B1:B6=2)*(C1:C6<>30))', cells)).toBe(1);
        expect(evaluate('=INDEX(C1:C6,MATCH(1,(A1:A6="b")*(B1:B6=1),0))', cells)).toBe(60);
        expect(evaluate('=XLOOKUP(1,(A1:A6="a")*(B1:B6=2),C1:C6)', cells)).toBe(30);
        expect(evaluate('=SUMPRODUCT((A1:A6="b")*(B1:B6=2),C1:C6)', cells)).toBe(60);
        expect(evaluate('=SUMPRODUCT((A1:A6="b")*(B1:B6=2)*C1:C6)', cells)).toBe(60);
        expect(evaluate('=ROWS(A1:A6="a")&COLUMNS("a"=A1:A6)', cells)).toBe('61');
    });

    test('a comparison through the column of its own cell is a loop, as any read of it is', () => {
        const engine = engineOf({ s1: { A1: '=SUM(--(A1:A3=1))', A2: 1 } });
        engine.recalc(ALL);
        expect(valueAt(engine, 'A1')).toBe(REF);
    });

    test('an edit of a key cell or of the key is read by the next pass', () => {
        const engine = engineOf({
            s1: { A1: 'a', A2: 'b', A3: 'a', B1: 1, B2: 1, B3: 2, D1: 'a', D2: 2 },
            s2: { A1: '=MATCH(1,(Sheet1!A1:A3=Sheet1!D1)*(Sheet1!B1:B3=Sheet1!D2),0)', A2: '=Sheet2!A1' },
        });
        engine.recalc(ALL);
        expect(valueAt(engine, 'A1', 's2')).toBe(3);
        engine.setValue('s1', 0, 1, 2);
        engine.recalc(ALL);
        expect(valueAt(engine, 'A1', 's2')).toBe(1);
        engine.setValue('s1', 0, 3, 'b');
        engine.recalc(ALL);
        expect(valueAt(engine, 'A1', 's2')).toEqual(NA);
        engine.setValue('s1', 1, 1, 2);
        engine.recalc(ALL);
        expect(valueAt(engine, 'A2', 's2')).toBe(2);
    });
});

describe('the answers come from the index of the column', () => {
    test('the rows that hold the key are asked of the index, and so are the empty cells and the errors', () => {
        const rows = spyOn(ColumnIndex, 'rows');
        const cells = {
            A1: 1,
            A2: 2,
            A3: 1,
            D1: '=SUM(--(A1:A3=1))',
            D2: '=SUM(--(2=A1:A3))',
            D3: '=SUM(--(A1:A3<>1))',
        };
        const engine = engineOf({ s1: cells });
        engine.recalc(ALL);
        expect([valueAt(engine, 'D1'), valueAt(engine, 'D2'), valueAt(engine, 'D3')]).toEqual([2, 1, 1]);
        expect(rows).toHaveBeenCalledTimes(3);
        expect(rows.mock.results.map((result) => result.value)).toEqual([null, [1], [0, 2]]);
        rows.mockClear();
        const sparse = { A1: 0, A3: NA, A4: '', A6: false, A7: 1 };
        const formula = '=SUM(IFERROR(--(A1:A9=1),0))+SUM(IFERROR(--(A1:A9=0),0))+SUM(--ISNA(A1:A9=Z9))';
        expect(evaluate(formula, sparse)).toBe(1 + 5 + 1);
        // Each list is read from the cells at its first ask. The first comparison asks for the rows of 1 and the
        // errors, the next for the rows of 0, the empty stretches and the errors, the last for the rows of 0, ""
        // and FALSE, the stretches and the errors.
        expect(rows.mock.results.map((result) => result.value)).toEqual([
            ...[null, null],
            ...[null, null, [2]],
            ...[[0], null, null, [1, 2, 4, 5], [2]],
        ]);
        rows.mockRestore();
    });

    test('a key a blank equals asks only for its own rows, and leaves the lists of the other keys unbuilt', () => {
        const ctx = evaluatorOf([
            [...Array.from({ length: 200 }, (_, row) => (row % 3 === 0 ? undefined : row)), '', 'x'],
        ]);
        const column = ctx.workbook.sheets[0].columns[0];
        const rows = spyOn(ColumnIndex, 'rows');
        const area = areaOf(0, 299);
        for (const blank of [0, '', null, false]) {
            column.version += 1;
            selection(ctx, area, blank, true, false);
            selection(ctx, area, blank, true, false);
            expect(rows.mock.results.at(-1)?.value).not.toBeNull();
            // A number and a text asked once each at this version: their first ask, so the cells are read.
            for (const key of [7, 'x']) {
                rows.mockClear();
                selection(ctx, area, key, true, false);
                expect(rows.mock.results.map((result) => result.value)).toEqual([null]);
            }
        }
        rows.mockRestore();
    });

    test('a text no cell holds is answered at once, and the first ask of a text that one does is still its first', () => {
        const ctx = evaluatorOf([['a', 'b', undefined, 'a']]);
        const column = ctx.workbook.sheets[0].columns[0];
        expect(ColumnIndex.rows(column, ctx.workbook.strings, CellKind.Text, 0, -1)).toEqual([]);
        expect(ColumnIndex.rows(column, ctx.workbook.strings, CellKind.Text, 0, -1)).toEqual([]);
        const a = ctx.workbook.strings.find('A');
        expect(ColumnIndex.rows(column, ctx.workbook.strings, CellKind.Text, 0, a)).toBeNull();
        expect(ColumnIndex.rows(column, ctx.workbook.strings, CellKind.Text, 0, a)).toEqual([0, 3]);
    });

    test('a comparison spends the runs it stores, the same at a first ask as from the index', () => {
        const ctx = evaluatorOf([[...Array.from({ length: 5000 }, (_, row) => row % 50), NA, 'x']]);
        const column = ctx.workbook.sheets[0].columns[0];
        const rows = spyOn(ColumnIndex, 'rows');
        const spend = spyOn(ctx.recalc, 'spend');
        const area = areaOf(0, 9999);
        for (const key of [7, 0, null, '', false, DIV0]) {
            const runs = key === DIV0 ? 3 : typeof key === 'number' || key === null ? 203 : 4;
            column.version += 1;
            for (const indexed of [false, true]) {
                const made = selection(ctx, area, key, key !== 7, false);
                expect(rows.mock.results.at(-1)?.value !== null).toBe(indexed);
                expect(isArray(made) && made.rowEnds?.length).toBe(runs);
                expect(spend.mock.calls.at(-1)).toEqual([runs]);
            }
        }
        expect(spend).toHaveBeenCalledTimes(12);
        rows.mockRestore();
        spend.mockRestore();
    });

    test('with the index and without it the array is the same, runs and all, and each run is as long as it can be', () => {
        const pool: readonly (Literal | undefined)[] = [
            ...[1, 1, 2, 0, 0.3, 0.1 + 0.2, 1e15, 1e15 + 1, 'a', 'A', 'ab', '', '1', ' 1', 'TRUE', true, false],
            ...[undefined, undefined, undefined, 'ß', 'SS', 'İ', 'i', 123456789012345.6, 123456789012345.7],
        ];
        const keys: readonly Scalar[] = [...pool.map((value) => value ?? null), 'nokey', 3, DIV0];
        let state = 7;
        const dice = (below: number) => {
            state = (Math.imul(state, 1103515245) + 12345) >>> 0;
            return (state >>> 8) % below;
        };
        let indexed = 0;
        let blankOrError = 0;
        const rows = spyOn(ColumnIndex, 'rows');
        for (let book = 0; book < 400; book += 1) {
            const length = dice(book % 5 === 4 ? 120 : 40);
            // Columns with an error now and then or in every third cell, empty every other row or in long stretches.
            const empty = (row: number) =>
                book % 4 === 1 ? row % 2 === 1 : book % 4 === 2 ? Math.trunc(row / (3 + (book % 7))) % 2 === 0 : false;
            const values = Array.from({ length }, (_, row) =>
                empty(row)
                    ? undefined
                    : (book % 3 === 0 && dice(9) === 0) || (book % 6 === 5 && dice(3) === 0)
                      ? [NA, DIV0][dice(2)]
                      : pool[dice(pool.length)],
            );
            const ctx = evaluatorOf([values]);
            const column = ctx.workbook.sheets[0].columns[0];
            for (let ask = 0; ask < 12; ask += 1) {
                const top = dice(6);
                const area = areaOf(top, top + dice(50));
                const key = keys[dice(keys.length)];
                const equal = dice(2) === 0;
                const keyFirst = dice(2) === 0;
                // The first ask of a list at a version reads the cells, the next ones the index. Another key asked
                // first, once or twice, leaves some lists asked or built and others not, so one array reads both.
                if (column !== undefined) column.version += 1;
                const other = keys[dice(keys.length)];
                for (let first = dice(3); first > 0; first -= 1) selection(ctx, area, other, equal, keyFirst);
                rows.mockClear();
                const scanned = storedOf(selection(ctx, area, key, equal, keyFirst));
                const again = storedOf(selection(ctx, area, key, equal, keyFirst));
                expect(again).toEqual(scanned);
                if (rows.mock.results.at(-1)?.value !== null && rows.mock.calls.length > 0) {
                    indexed += 1;
                    if (key === null || key === 0 || key === '' || key === false || column.errors > 0)
                        blankOrError += 1;
                }
                const high = area.bottom - area.top + 1;
                const made = selection(ctx, area, key, equal, keyFirst);
                const at = (row: number): Scalar => {
                    if (!isArray(made)) return made;
                    const ends = made.rowEnds;
                    if (ends === null) return ctx.first(made.items[row]);
                    return ctx.first(made.items[ends.findIndex((end) => end > row)]);
                };
                if (isArray(made)) {
                    expect(made.rows).toBe(high);
                    for (let i = 1; i < made.items.length; i += 1) expect(made.items[i]).not.toBe(made.items[i - 1]);
                }
                for (let row = 0; row < high; row += 1) {
                    const cell = column === undefined ? null : ctx.workbook.value(column, top + row);
                    const wanted = keyFirst
                        ? compare(equal ? Token.Equal : Token.NotEqual, key, cell, false)
                        : compare(equal ? Token.Equal : Token.NotEqual, cell, key, false);
                    expect(at(row)).toBe(wanted);
                }
            }
        }
        rows.mockRestore();
        expect([indexed > 1000, blankOrError > 500]).toEqual([true, true]);
    });

    test('an array stores one element per run, so a formula of many long comparisons has the room to compute', () => {
        const long: SheetSource = {
            id: 's1',
            name: 'Sheet1',
            cells: (cell) => {
                for (let row = 0; row < 1048576; row += 1) cell(row, 0, 1, null);
                const term = 'SUM(--(R1C1:R1048576C1=1))';
                cell(0, 2, null, `=${Array.from({ length: 70 }, () => term).join('+')}`);
                // What matches every other row stores every row, and is refused as it was.
                cell(0, 3, null, `=${Array.from({ length: 70 }, () => 'SUM((R1C5:R1048576C5=1)*1)').join('+')}`);
                for (let row = 0; row < 1048576; row += 2) cell(row, 4, 1, null);
            },
        };
        const engine = new Engine([long], 0, 0, false);
        engine.recalc(ALL);
        expect(engine.valueOf('s1', 0, 2)).toBe(70 * 1048576);
        expect(engine.valueOf('s1', 0, 3)).toEqual(CALC);
    }, 120_000);

    test('a capped pass is charged the runs of a comparison, on either side, and never the rows of its column', () => {
        const cells: Record<string, Literal> = { F1: 1 };
        for (let row = 1; row <= 20000; row += 1) cells[`A${row}`] = row;
        for (let row = 1; row <= 20; row += 1) cells[`D${row}`] = '=SUM(--(A1:A20000=7))+F1';
        for (let row = 21; row <= 40; row += 1) cells[`D${row}`] = '=SUM(--(7=A1:A20000))+F1';
        const engine = engineOf({ s1: cells });
        // The cap is below the rows of the column: the first ask, which reads the cells, is charged its runs too.
        expect(engine.recalc(2000).stopped).toBe(false);
        for (let row = 1; row <= 40; row += 1) expect(valueAt(engine, `D${row}`)).toBe(2);
    });

    test('what the index lists is the answer: no cell is compared with the key', () => {
        const engine = engineOf({ s1: { A1: 5, A2: 7, A3: 7, D1: '=SUM(--(A1:A3=7))', D2: '=MATCH(TRUE,A1:A3=7,0)' } });
        // An index that lists the first row for every key: the answer follows it, against the cells.
        const rows = spyOn(ColumnIndex, 'rows').mockReturnValue([0]);
        engine.recalc(ALL);
        rows.mockRestore();
        expect([valueAt(engine, 'D1'), valueAt(engine, 'D2')]).toEqual([1, 1]);
    });

    test('a range the formula has no work left for stops it, before its operator runs', () => {
        // The texts leave two elements of the formula's work: a range of three passes it, an array of two does not.
        const cells: Record<string, Literal> = { B1: 1, B2: 2, B3: 3 };
        for (let row = 1; row <= 4096; row += 1) cells[`A${row}`] = 'a'.repeat(row === 1 ? 32763 : 32765);
        const texts = 'SUM(LEN(Sheet2!A1:A4096&""))';
        const engine = engineOf({
            s1: { A1: `=${texts}+ROWS(Sheet2!B1:B3+{1;2})`, A2: `=${texts}+ROWS({1;2}*1)` },
            s2: cells,
        });
        engine.recalc(ALL);
        expect([valueAt(engine, 'A1'), valueAt(engine, 'A2')]).toEqual([CALC, 4096 * 32765]);
    });
});

describe('every other comparison is read cell by cell', () => {
    test('a block with no room for its elements is #CALC! as one value, for an equality as for an order', () => {
        // A diagonal of 4,097 cells stores 4,097 rows of 4,097 columns: more than one array may.
        const block = 'Sheet2!R1C1:R4097C4097';
        const shapes = (op: string) => [`=${block}${op}1`, `=#N/A${op}${block}`, `=ROWS(${block}${op}R1C1:R3C1)`];
        const formulas = ['=', '<>', '<'].flatMap(shapes);
        const engine = new Engine(
            [
                {
                    id: 's1',
                    name: 'Sheet1',
                    cells: (cell) => {
                        for (const [row, text] of formulas.entries()) cell(row, 2, null, text);
                    },
                },
                {
                    id: 's2',
                    name: 'Sheet2',
                    cells: (cell) => {
                        for (let at = 0; at < 4097; at += 1) cell(at, at, 1, null);
                    },
                },
            ],
            0,
            0,
            false,
        );
        engine.recalc(ALL);
        const values = formulas.map((_, row) => engine.valueOf('s1', row, 2));
        expect(values).toEqual([CALC, NA, 3, CALC, NA, 3, CALC, NA, 3]);
    });

    test('an order, a row, a block, two ranges and a range against an array take no selection', () => {
        const taken = spyOn(selectionModule, 'selection');
        const cells = { A1: 1, A2: 2, A3: 1, B1: 1, B2: 1, B3: 1, C1: 1 };
        expect(evaluate('=SUM(--(A1:A3<2))+SUM(--(A1:A3>=2))+SUM(--(A1:A3<=1))+SUM(--(2>A1:A3))', cells)).toBe(7);
        expect(evaluate('=SUM(--(A1:C1=1))+SUM(--(1<>A1:C1))', cells)).toBe(3);
        expect(evaluate('=SUM(--(A1:B3=1))+SUM(--(1<>A1:B3))', cells)).toBe(6);
        expect(evaluate('=SUM(--(A1:A3=B1:B3))+SUM(--(A1:A3<>B1:B3))', cells)).toBe(3);
        expect(evaluate('=SUM(--(A1:A3={1,2}))+SUM(--({1;2;3}=A1:A3))', cells)).toBe(5);
        expect(evaluate('=SUM(--(A1:A3+0=1))+SUM(A1:A3*2)+SUM(A1:A3&"")', cells)).toBe(10);
        expect(evaluate('=SUM(--(A1=1))+SUM(--(A1:A1=1))', cells)).toBe(2);
        expect(taken).not.toHaveBeenCalled();
        expect(evaluate('=SUM(--(A1:A3=1))', cells)).toBe(2);
        expect(taken).toHaveBeenCalledTimes(1);
        taken.mockRestore();
    });
});
