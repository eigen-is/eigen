import { serialize } from 'bun:jsc';
import { describe, expect, test } from 'bun:test';
import type { News } from '@workspace/formula';
import { CellKind, DIV0, Engine, NA, Telling } from '@workspace/formula';
import type { Run } from '../../../engine/book/value-view';
import { ValueView } from '../../../engine/book/value-view';

const NO_NEWS: News = { texts: [], shapes: [], kept: [], errors: [] };
const run = (column: number, top: number, kinds: number[], length: number, nums = kinds.map(() => 5)): Run => ({
    sheet: 's',
    column,
    top,
    kind: Uint8Array.from(kinds),
    num: Float64Array.from(nums),
    shape: new Int32Array(kinds.length),
    length,
});
const column = (view: ValueView, at: number, rows: number) =>
    Array.from({ length: rows }, (_, row) => view.valueOf('s', row, at));

function viewOf(...runs: Run[]): ValueView {
    const view = new ValueView();
    view.land({ all: ['s'], runs, news: NO_NEWS, text: 0 });
    return view;
}

describe('ValueView.land', () => {
    test('names the rows a post changed, from the first to the last in each column', () => {
        const view = viewOf(run(0, 0, [1, 1, 1, 1], 4, [1, 2, 3, 4]));
        const landed = (...runs: Run[]) => view.land({ runs, news: NO_NEWS, text: 0 });
        expect(landed(run(0, 0, [1, 1, 1, 1], 4, [1, 2, 3, 4]))).toEqual([]);
        expect(landed(run(0, 0, [1, 1, 1, 1], 4, [1, 9, 9, 4]), run(2, 5, [1], 6, [1]))).toEqual([
            ['s', [1, 0, 2, 0]],
            ['s', [5, 2, 5, 2]],
        ]);
        // The same number as a boolean, and a column that ends at row 1 now.
        expect(landed(run(0, 1, [CellKind.Boolean], 4, [9]))).toEqual([['s', [1, 0, 1, 0]]]);
        expect(landed(run(0, 0, [1], 1, [1]))).toEqual([['s', [1, 0, 3, 0]]]);
        expect(view.land({ all: ['s'], runs: [], news: NO_NEWS, text: 0 })).toBe('all');
    });

    // A scale or a filter over a column posts it whole though few rows, or none, read differently.
    test('names only the rows that differ in a run of any length', () => {
        const long = () => Array.from({ length: 5000 }, (_, row) => row);
        const kinds = long().map(() => CellKind.Number);
        const view = viewOf(run(0, 0, kinds, 5000, long()));
        const landed = (nums: number[]) => view.land({ runs: [run(0, 0, kinds, 5000, nums)], news: NO_NEWS, text: 0 });
        expect(landed(long())).toEqual([]);
        expect(landed(long().with(2000, -1).with(3000, -1))).toEqual([['s', [2000, 0, 3000, 0]]]);
    });

    test('names a cell that keeps its id when the text under the id is another one', () => {
        const texts = (text: string): News => ({
            ...NO_NEWS,
            texts: [{ ids: Int32Array.from([3]), ends: Int32Array.from([text.length]), text }],
        });
        const view = new ValueView();
        const post = (text: string) => ({ runs: [run(0, 0, [CellKind.Text], 1, [3])], news: texts(text), text: 0 });
        view.land({ ...post('old'), all: ['s'] });
        expect(view.valueOf('s', 0, 0)).toBe('old');
        expect(view.land(post('new'))).toEqual([['s', [0, 0, 0, 0]]]);
        expect(view.valueOf('s', 0, 0)).toBe('new');
        expect(view.land({ ...post('new'), news: NO_NEWS })).toEqual([]);
    });

    test('a whole column is taken as it is, with no copy', () => {
        const whole = run(0, 0, [1, 1, 1], 3, [1, 2, 3]);
        const view = viewOf(whole);
        expect(column(view, 0, 4)).toEqual([1, 2, 3, null]);
        whole.num[1] = 20;
        expect(view.valueOf('s', 1, 0)).toBe(20);
    });

    test('rows are copied into the column held, which keeps its other rows', () => {
        const view = viewOf(run(0, 0, [1, 1, 1], 3, [1, 2, 3]));
        const rows = run(0, 1, [1], 3, [9]);
        view.land({ runs: [rows], news: NO_NEWS, text: 0 });
        rows.num[0] = 0;
        expect(column(view, 0, 3)).toEqual([1, 9, 3]);
    });

    test('a column grows to the rows a run adds, the rows between left empty', () => {
        const view = viewOf(run(0, 0, [1], 1, [1]));
        view.land({ runs: [run(0, 5, [1], 6, [6])], news: NO_NEWS, text: 0 });
        expect(column(view, 0, 7)).toEqual([1, null, null, null, null, 6, null]);
        expect(view.lastRow('s')).toBe(5);
        // A run into a column the view never held.
        view.land({ runs: [run(3, 2, [1, 1], 4, [7, 8])], news: NO_NEWS, text: 0 });
        expect(column(view, 3, 4)).toEqual([null, null, 7, 8]);
        expect(view.lastColumn('s')).toBe(3);
        expect(view.valueOf('s', 0, 2)).toBeNull();
    });

    test('a column that ends earlier holds nothing past its end, and nothing old when it grows again', () => {
        const view = viewOf(run(0, 0, [1, 1, 1, 1], 4, [1, 2, 3, 4]));
        view.land({ runs: [run(0, 1, [0], 1)], news: NO_NEWS, text: 0 });
        expect(column(view, 0, 4)).toEqual([1, null, null, null]);
        expect(view.nextCell('s', 0, 1, 10)).toBe(-1);
        view.land({ runs: [run(0, 3, [1], 4, [40])], news: NO_NEWS, text: 0 });
        expect(column(view, 0, 4)).toEqual([1, null, null, 40]);
    });

    test('a run below the column end holds no row and only says the length', () => {
        const view = viewOf(run(0, 0, [1, 1, 1], 3, [1, 2, 3]));
        view.land({ runs: [run(0, 900, [], 2)], news: NO_NEWS, text: 0 });
        expect(column(view, 0, 3)).toEqual([1, 2, null]);
        view.land({ runs: [run(4, 900, [], 0)], news: NO_NEWS, text: 0 });
        expect(view.lastColumn('s')).toBe(0);
    });

    test('a post that names every sheet drops the sheets and columns it leaves out', () => {
        const view = viewOf(run(0, 0, [1], 1), run(2, 0, [1], 1));
        view.land({ all: ['t'], runs: [{ ...run(1, 0, [1], 1, [8]), sheet: 't' }], news: NO_NEWS, text: 0 });
        expect(view.valueOf('s', 0, 0)).toBeNull();
        expect([view.lastColumn('s'), view.lastRow('s')]).toEqual([-1, -1]);
        expect(view.valueOf('t', 0, 1)).toBe(8);
    });
});

describe('ValueView.weight', () => {
    test('counts the rows of every column through whole columns, rows copied in, shorter columns and a new book', () => {
        const view = viewOf(run(0, 0, [1, 1, 1], 3), run(2, 0, [1], 1));
        expect(view.weight().slots).toBe(4);
        view.land({ runs: [run(0, 5, [1], 6), run(3, 2, [1, 1], 4)], news: NO_NEWS, text: 0 });
        expect(view.weight().slots).toBe(11);
        view.land({ runs: [run(0, 900, [], 2), run(2, 0, [], 0)], news: NO_NEWS, text: 0 });
        expect(view.weight().slots).toBe(6);
        view.land({ all: ['t'], runs: [{ ...run(1, 0, [1], 1), sheet: 't' }], news: NO_NEWS, text: 0 });
        expect(view.weight().slots).toBe(1);
    });

    test('counts what the tab writes ahead: the rows a column grows by, none for cells emptied or written twice', () => {
        const view = viewOf(run(0, 0, [1, 1], 2));
        view.write('s', [0, 0, 9, 1], 7, null);
        expect(view.weight().slots).toBe(20);
        view.write('s', [0, 0, 9, 1], 8, null);
        view.write('s', [5, 0, 99, 3], null, null);
        view.write('gone', [0, 0, 9, 1], 7, null);
        expect(view.weight().slots).toBe(20);
        view.write('s', [11, 1, 11, 1], null, '=1');
        expect(view.weight().slots).toBe(22);
    });

    test("its text is the last post's with each text written ahead since, a cell at a time, a given value too", () => {
        const view = viewOf();
        view.land({ runs: [], news: NO_NEWS, text: 40 });
        view.write('s', [0, 0, 2, 1], 'four', null);
        view.write('s', [0, 0, 0, 0], 'given', '=1');
        view.write('s', [0, 0, 0, 0], 7, null);
        view.write('gone', [0, 0, 0, 0], 'four', null);
        expect(view.weight().text).toBe(40 + 6 * 4 + 5);
        // A post brings the book's count, and what the worker has yet to take is written again.
        view.land({ runs: [], news: NO_NEWS, text: 50 });
        expect(view.weight().text).toBe(50);
    });
});

describe('the view reads as the engine it was given by', () => {
    const cells: [number, number, number | string | boolean | typeof NA][] = [
        [0, 0, 1.5],
        [1, 0, 'text'],
        [2, 0, true],
        [3, 0, false],
        [4, 0, NA],
        [6, 0, ''],
        [1, 2, 'text'],
        [9, 3, 4],
    ];
    const engine = new Engine(
        [
            {
                id: 's',
                name: 'S',
                cells: (cell) => {
                    for (const [row, at, value] of cells) cell(row, at, value, null);
                },
            },
        ],
        1,
        1,
        true,
    );
    engine.setFormula('s', 0, 1, '=1/0');
    engine.setFormula('s', 1, 1, '=RC[-1]&"!"');
    engine.setFormula('s', 2, 1, "='[b.xlsx]S'!R1C1", 9);
    engine.recalc();
    const telling = new Telling();
    const runs: Run[] = [0, 1, 2, 3].map((at) => ({
        sheet: 's',
        column: at,
        top: 0,
        ...engine.give('s', at, 0, 99, telling),
    }));
    const view = new ValueView();
    view.land(structuredClone({ all: ['s'], runs, news: telling.take(), text: 0 }));

    test('every value, formula text and given mark', () => {
        for (let row = -1; row < 12; row += 1) {
            for (let at = 0; at < 6; at += 1) {
                expect(view.valueOf('s', row, at)).toEqual(engine.valueOf('s', row, at));
                expect(view.formulaOf('s', row, at)).toBe(engine.formulaOf('s', row, at));
                expect(view.isGiven('s', row, at)).toBe(engine.isGiven('s', row, at));
            }
        }
        expect(view.valueOf('s', 0, 1)).toBe(DIV0);
        expect(view.valueOf('s', 1, 1)).toBe('text!');
        expect(view.isGiven('s', 2, 1)).toBe(true);
    });

    test('every walk down a column, along a row and to the last line', () => {
        for (let at = -1; at < 6; at += 1) {
            for (let row = -1; row < 12; row += 1) {
                for (const last of [-1, 0, 3, 5, 99]) {
                    expect(view.nextCell('s', at, row, last)).toBe(engine.nextCell('s', at, row, last));
                    expect(view.nextInRow('s', row, at, last)).toBe(engine.nextInRow('s', row, at, last));
                }
            }
        }
        expect(view.lastRow('s')).toBe(engine.lastRow('s'));
        expect(view.lastColumn('s')).toBe(engine.lastColumn('s'));
    });

    test('a sheet the view does not hold reads as empty', () => {
        expect([view.valueOf('x', 0, 0), view.formulaOf('x', 0, 0), view.isGiven('x', 0, 0)]).toEqual([
            null,
            null,
            false,
        ]);
        expect([
            view.nextCell('x', 0, 0, 9),
            view.nextInRow('x', 0, 0, 9),
            view.lastRow('x'),
            view.lastColumn('x'),
        ]).toEqual([-1, -1, -1, -1]);
    });

    test('a shape told again as one this build can evaluate is no longer given', () => {
        const again = new ValueView();
        const shape = { ids: Int32Array.of(1), ends: Int32Array.of(2), text: '=1' };
        const formula: Run = { ...run(0, 0, [1], 1), shape: Int32Array.of(1) };
        again.land({ all: ['s'], runs: [formula], news: { ...NO_NEWS, shapes: [shape], kept: [1] }, text: 0 });
        expect(again.isGiven('s', 0, 0)).toBe(true);
        again.land({ runs: [], news: { ...NO_NEWS, shapes: [{ ...shape, text: '=2' }] }, text: 0 });
        expect([again.isGiven('s', 0, 0), again.formulaOf('s', 0, 0)]).toEqual([false, '=2']);
    });
});

describe('the texts a view holds', () => {
    // The megabytes of all the view holds, its strings and arrays written out whole.
    const megabytes = (view: ValueView) => serialize(view).byteLength / 2 ** 20;

    test('stay within a bound over many posts of new texts under the same ids, each id reading its last', () => {
        const count = 100_000;
        const ids = Int32Array.from({ length: count }, (_, id) => id);
        const ends = Int32Array.from({ length: count }, (_, at) => 10 * (at + 1));
        const cells = run(0, 0, new Array(count).fill(CellKind.Text), count, Array.from(ids));
        const view = new ValueView();
        const first = { ids, ends, text: 'first.....'.repeat(count) };
        view.land({ all: ['s'], runs: [cells], news: { ...NO_NEWS, texts: [first] }, text: 0 });
        const before = megabytes(view);
        // Each post tells every id but the first ten a text of ten letters, a megabyte in all.
        const later = ids.subarray(10);
        for (let edit = 1; edit <= 100; edit += 1) {
            const text = String.fromCharCode(65 + (edit % 26)).repeat(10 * later.length);
            view.land({ runs: [], news: { ...NO_NEWS, texts: [{ ids: later, ends, text }] }, text: 0 });
            expect(megabytes(view) - before).toBeLessThan(5);
        }
        expect(view.valueOf('s', 3, 0)).toBe('first.....');
        expect(view.valueOf('s', count - 1, 0)).toBe('W'.repeat(10));
    });
});
