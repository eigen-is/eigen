import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { fn, NUMBERS_A } from '../../functions/registry';
import type { Literal, SheetSource } from '../../index';
import { CALC, Engine } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { StringTable } from '../../store/strings';
import * as precision from '../../values/precision';
import * as textOrder from '../../values/text-order';
import { evaluate, evaluateWith, stored } from '../recalc/support';

// A rank, a k-th value and a count above or below a value are answered from the order of their column: built
// when such a formula asks, once per version of the column, and charged to the formula as its own list was.

const ALL = Number.POSITIVE_INFINITY;

// Column A holds `rows` numbers, B a text of few distinct keys, C a number to look up, and column H `count`
// cells of the formula `typed` at H1.
function sheet(rows: number, typed: string, count: number): Engine {
    const text = stored(typed, 'H1');
    const source: SheetSource = {
        id: 's1',
        name: 'Sheet1',
        cells: (cell) => {
            for (let row = 0; row < rows; row += 1) {
                cell(row, 0, ((row * 7919) % 10007) + 0.5, null);
                cell(row, 1, `k${(row * 37) % 50}`, null);
                cell(row, 2, (row * 31) % 1000, null);
                if (row < count) cell(row, 7, null, text);
            }
        },
    };
    return new Engine([source], 0, 0, false);
}

function values(engine: Engine, count: number): unknown[] {
    return Array.from({ length: count }, (_, row) => engine.valueOf('s1', row, 7));
}

// How many of the sorts a spy saw were of a list as long as a column of `rows` cells: the reverse index sorts its
// own short lists.
function sortsOf(spy: { mock: { contexts: unknown[] } }, rows: number): number {
    return spy.mock.contexts.filter((list) => ArrayBuffer.isView(list) && list.byteLength >= rows * 4).length;
}

// The comparisons of two numbers or two texts that `run` makes: a count or a rank read from the order makes a few per
// formula, a walk of the column one per cell. The one past `most` throws, so a walk fails fast.
function comparisons(most: number, run: () => void): number {
    let count = 0;
    const counted =
        <A extends unknown[]>(compare: (...args: A) => number) =>
        (...args: A): number => {
            count += 1;
            if (count > most) throw new Error(`the comparisons passed ${most}`);
            return compare(...args);
        };
    const [compare15, compareText] = [counted(precision.compare15), counted(textOrder.compareText)];
    const numbers = spyOn(precision, 'compare15').mockImplementation(compare15);
    const texts = spyOn(textOrder, 'compareText').mockImplementation(compareText);
    try {
        run();
        return count;
    } finally {
        numbers.mockRestore();
        texts.mockRestore();
    }
}

// The upper-cased keys of text cells that `run` reads, which an index of a column reads once per cell and a walk once
// per cell for every criterion. The one past `most` throws.
function keysRead(most: number, run: () => void): number {
    let count = 0;
    const upper = StringTable.prototype.upper;
    const spy = spyOn(StringTable.prototype, 'upper').mockImplementation(function (this: StringTable, id: number) {
        count += 1;
        if (count > most) throw new Error(`the keys read passed ${most}`);
        return upper.call(this, id);
    });
    try {
        run();
        return count;
    } finally {
        spy.mockRestore();
    }
}

afterEach(() => {
    spyOn(Float64Array.prototype, 'sort').mockRestore();
    spyOn(Int32Array.prototype, 'sort').mockRestore();
    spyOn(Recalc.prototype, 'spend').mockRestore();
});

describe('the order of a column', () => {
    test('a union that names one range twice is read as both', () => {
        const cells: Record<string, Literal> = {};
        for (let row = 1; row <= 49; row += 1) cells[`A${row}`] = row * 1000;
        expect(evaluate('=LARGE((A1:A49,A1:A49),5)', cells)).toBe(47000);
        expect(evaluate('=LARGE(A1:A49,5)+LARGE(A1:A49,5)', cells)).toBe(90000);
        expect(evaluate('=RANK(47000,(A1:A49,A1:A49))', cells)).toBe(5);
    });

    test('is asked only of a family that counts numbers alone', () => {
        const least = fn('LEASTA', [NUMBERS_A], (numbers) => numbers.sorted()[0]);
        const cells = { A1: 5, A2: 7, A3: 'text', A4: true };
        expect(evaluateWith([least], '=LEASTA(A1:A4)+0*LEASTA(A1:A4)', cells)).toBe(0);
    });

    test('is sorted once for every formula of a pass, and again after a write to the column', () => {
        const sorts = spyOn(Float64Array.prototype, 'sort');
        const engine = sheet(2000, '=COUNTIF($A$1:$A$2000,">"&$A1)+RANK($A1,$A$1:$A$2000)+LARGE($A:$A,3)', 800);
        engine.recalc(ALL);
        expect(sortsOf(sorts, 2000)).toBe(1);
        engine.setValue('s1', 5, 2, 1);
        engine.recalc(ALL);
        expect(sortsOf(sorts, 2000)).toBe(1);
        engine.setValue('s1', 5, 0, 1);
        engine.recalc(ALL);
        expect(sortsOf(sorts, 2000)).toBe(2);
        const held = Array.from({ length: 2000 }, (_, row) => (row === 5 ? 1 : ((row * 7919) % 10007) + 0.5));
        const above = (row: number) => held.filter((number) => number > held[row]).length;
        const third = held.toSorted((a, b) => b - a)[2];
        expect(values(engine, 3)).toEqual([0, 1, 2].map((row) => 2 * above(row) + 1 + third));
    });

    test('nothing is sorted for a lookup, an equality criterion or a sum', () => {
        const numbers = spyOn(Float64Array.prototype, 'sort');
        const whole = spyOn(Int32Array.prototype, 'sort');
        const typed =
            '=MATCH($A1,$A$1:$A$2000,0)+COUNTIF($B$1:$B$2000,$B1)+SUMIF($A$1:$A$2000,$A1)+VLOOKUP($B1,$B:$C,2,FALSE)+SUM($A:$A)+COUNTIF($A:$A,$A1)';
        const engine = sheet(2000, typed, 400);
        engine.recalc(ALL);
        expect(typeof engine.valueOf('s1', 0, 7)).toBe('number');
        expect([sortsOf(numbers, 2000), sortsOf(whole, 2000)]).toEqual([0, 0]);
    });

    test('a number of the column just above or just under the range is not ranked with it', () => {
        const cells = { A1: 20, A2: 5, A3: 3, A4: 1, A5: 4, A6: 10, A7: 'text' };
        expect(evaluate('=RANK(3,A2:A5)', cells)).toBe(3);
        expect(evaluate('=RANK(3,A2:A5)', { ...cells, A1: 'text' })).toBe(3);
        expect(evaluate('=RANK(3,A2:A5)', { ...cells, A6: 'text' })).toBe(3);
        expect(evaluate('=RANK(3,A2:A5)', { ...cells, A1: 'text', A6: 'text' })).toBe(3);
        expect(evaluate('=COUNTIF(A2:A5,">2")', cells)).toBe(3);
    });

    // Texts fill the rows under the range, so only the range's share of the column keeps the column from being sorted.
    test('a range that is the lesser part of its column is read, and the column is not sorted', () => {
        const sorts = spyOn(Float64Array.prototype, 'sort');
        const engine = sheet(2000, '=COUNTIF($A$1:$A$900,">"&$A1)+RANK($A1,$A$1:$A$900)', 50);
        for (let row = 900; row < 2000; row += 1) engine.setValue('s1', row, 0, `t${row}`);
        engine.recalc(ALL);
        const held = Array.from({ length: 900 }, (_, row) => ((row * 7919) % 10007) + 0.5);
        const above = (row: number) => held.filter((number) => number > held[row]).length;
        expect(values(engine, 3)).toEqual([0, 1, 2].map((row) => 2 * above(row) + 1));
        expect(sortsOf(sorts, 900)).toBe(0);
    });

    test('the order of texts is built at the second ask of a version, and never for one ask', () => {
        const sorts = spyOn(Int32Array.prototype, 'sort');
        const one = sheet(2000, '=COUNTIF($B$1:$B$2000,">k3")', 1);
        one.recalc(ALL);
        expect(sortsOf(sorts, 2000)).toBe(0);
        one.setValue('s1', 5, 1, 'k9');
        one.recalc(ALL);
        expect(sortsOf(sorts, 2000)).toBe(0);
        const many = sheet(2000, '=COUNTIF($B$1:$B$2000,">"&$B1)', 800);
        many.recalc(ALL);
        expect(sortsOf(sorts, 2000)).toBe(1);
        const keys = Array.from({ length: 2000 }, (_, row) => `K${(row * 37) % 50}`);
        expect(values(many, 3)).toEqual([0, 1, 2].map((row) => keys.filter((key) => key > keys[row]).length));
    });

    test('a formula spends on the order what it spent on its own list', () => {
        const spent = (typed: string): number => {
            let units = 0;
            const spend = Recalc.prototype.spend;
            spyOn(Recalc.prototype, 'spend').mockImplementation(function (this: Recalc, count: number) {
                units += count;
                spend.call(this, count);
            });
            sheet(3000, typed, 3).recalc(ALL);
            spyOn(Recalc.prototype, 'spend').mockRestore();
            return units;
        };
        const pairs = [
            ['=LARGE($A$1:$A$3000,2)', '=LARGE(($A$1:$A$1000,$A$1001:$A$3000),2)'],
            ['=RANK($A1,$A:$A)', '=RANK($A1,($A$1:$A$1000,$A$1001:$A$3000))'],
            ['=MEDIAN($A$1:$A$3000)', '=MEDIAN($A$1:$A$1000,$A$1001:$A$3000)'],
            [
                '=PERCENTILE($A:$A,0.3)+QUARTILE($A:$A,1)',
                '=PERCENTILE(($A$1:$A$9,$A$10:$A$3000),0.3)+QUARTILE(($A$1:$A$9,$A$10:$A$3000),1)',
            ],
        ];
        for (const [ordered, read] of pairs) expect([ordered, spent(ordered)]).toEqual([ordered, spent(read)]);
        expect(spent(pairs[0][0])).toBe(9000);
    });

    test('a formula past its work is #CALC! from the order as from its list', () => {
        const rows = 2 ** 20;
        const terms = (count: number) => `=${Array.from({ length: count }, () => 'LARGE($A:$A,2)').join('+')}`;
        const within = sheet(rows, terms(128), 1);
        within.recalc(ALL);
        expect(within.valueOf('s1', 0, 7)).toBe(128 * 10006.5);
        const past = sheet(rows, terms(129), 1);
        past.recalc(ALL);
        expect(past.valueOf('s1', 0, 7)).toBe(CALC);
    });

    test('30,000 counts and ranks over 30,000 rows cost the rows, not their square', () => {
        const typed = '=COUNTIF($A$1:$A$30000,">"&$A1)+RANK($A1,$A$1:$A$30000)+COUNTIF($B:$B,"<="&$B1)';
        const engine = sheet(30000, typed, 30000);
        // A few searches of an order per formula, where a walk of the column is 30,000 comparisons.
        const compared = comparisons(30000 * 100, () => engine.recalc(ALL));
        expect(typeof engine.valueOf('s1', 29999, 7)).toBe('number');
        expect(compared).toBeLessThan(30000 * 100);
    });

    test('a count of distinct values over 100,000 rows of fifty keys counts each key by a length', () => {
        const engine = sheet(100000, '=SUMPRODUCT(1/COUNTIF($B$1:$B$100000,$B$1:$B$100000))', 1);
        const read = keysRead(100000 * 4, () => engine.recalc(ALL));
        expect(engine.valueOf('s1', 0, 7)).toBeCloseTo(50, 9);
        expect(read).toBeLessThan(100000 * 4);
    });
});
