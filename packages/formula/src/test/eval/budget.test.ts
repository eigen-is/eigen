import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Evaluator } from '../../eval/evaluator';
import type { Literal } from '../../index';
import { CALC } from '../../index';
import { Recalc } from '../../recalc/recalc';
import { engineOf, stored, valueAt } from '../recalc/support';

// A formula that has done the work it may stops there: its result is #CALC!, nothing it holds can catch that, and
// none of its operations evaluates or charges after the one that was refused. A cell that reads it reads a value.

// Two of these are 127 million characters and a third is past the 2^27 one formula may make.
const texts = 'SUM(LEN(Sheet2!A1:A2048&""))';
const of = (count: number, part: string) => Array.from({ length: count }, () => part).join('+');
const over = of(3, texts);
const long: Record<string, Literal> = {};
for (let i = 0; i < 2048; i += 1) long[`A${i + 1}`] = 'a'.repeat(31000);

afterEach(() => {
    spyOn(Recalc.prototype, 'room').mockRestore();
    spyOn(Recalc.prototype, 'spend').mockRestore();
    spyOn(Evaluator.prototype, 'evaluate').mockRestore();
});

describe('a formula past its work stops', () => {
    test('nothing of it evaluates or charges after the first refusal', () => {
        const spend = Recalc.prototype.spend;
        const evaluate = Evaluator.prototype.evaluate;
        let refused = false;
        let charged = 0;
        let evaluated = 0;
        spyOn(Recalc.prototype, 'spend').mockImplementation(function (this: Recalc, units: number) {
            if (refused) charged += 1;
            try {
                spend.call(this, units);
            } catch (thrown) {
                refused = true;
                throw thrown;
            }
        });
        spyOn(Evaluator.prototype, 'evaluate').mockImplementation(function (this: Evaluator, ...args) {
            if (refused) evaluated += 1;
            return evaluate.apply(this, args);
        });
        const engine = engineOf({ s1: { A1: `=${over}+${of(200, 'SUM(ROW(B1:B1000))')}` }, s2: long });
        engine.recalc();
        expect(valueAt(engine, 'A1')).toBe(CALC);
        expect(refused).toBe(true);
        expect([charged, evaluated]).toEqual([0, 0]);
    });

    test('IFERROR, ISERROR and an array around the part past it are #CALC! whole', () => {
        const engine = engineOf({
            s1: {
                A1: `=IFERROR(${over},7)`,
                A2: `=ISERROR(${over})`,
                A3: `=IF({1,0},5,${over})`,
                A4: `=IFERROR(${of(2, texts)},7)`,
            },
            s2: long,
        });
        engine.recalc();
        expect(['A1', 'A2', 'A3'].map((label) => valueAt(engine, label))).toEqual([CALC, CALC, CALC]);
        expect(valueAt(engine, 'A4')).toBe(2 * 2048 * 31000);
    });

    test('an array whose making passes the work, or one too large to store, stops the formula, under IFERROR too', () => {
        const rows = 'SUM(ROW(Sheet2!A1:A1048576)*1)';
        // 2^20 rows by 17 columns is past the 2^24 elements one array stores, by 16 it is not.
        const grid = (last: string) => `SUM(ROW(Sheet2!A1:A1048576)*COLUMN(Sheet2!A1:${last}1))`;
        const engine = engineOf({
            s1: {
                A1: `=IFERROR(${of(140, rows)},7)`,
                A2: `=IFERROR(${grid('Q')},7)`,
                A3: `=ISERROR(${grid('Q')})`,
                A4: `=IFERROR(${grid('P')},7)`,
            },
            s2: { A1: 1 },
        });
        engine.recalc();
        expect(['A1', 'A2', 'A3', 'A4'].map((label) => valueAt(engine, label))).toEqual([
            CALC,
            CALC,
            CALC,
            ((2 ** 20 * (2 ** 20 + 1)) / 2) * 136,
        ]);
    }, 30_000);

    test('a cell that reads one past its work reads #CALC! as a value, also while that one runs inside it', () => {
        // A1 and A2 compute B1 and B2 while calls of their own are in progress, which go on after the stop.
        const engine = engineOf({
            s1: { A1: '=SUM(1,IFERROR(B1,5),3)', A2: '=COUNT(B2*1,C1:C3)', B1: `=${over}`, B2: `=${over}` },
            s2: long,
        });
        engine.setValue('s1', 0, 2, 1);
        engine.setValue('s1', 1, 2, 2);
        engine.setValue('s1', 2, 2, 3);
        engine.recalc();
        expect(['A1', 'A2', 'B1', 'B2'].map((label) => valueAt(engine, label))).toEqual([9, 3, CALC, CALC]);
    });

    test('a formula past its work ends no pass', () => {
        const cells = { A1: `=${over}`, A2: '=1+1', A3: '=IFERROR(A1,"caught")', A4: '=A2*3' };
        const engine = engineOf({ s1: cells, s2: long });
        engine.recalc();
        expect(['A1', 'A2', 'A3', 'A4'].map((label) => valueAt(engine, label))).toEqual([CALC, 2, 'caught', 6]);
    });

    test('a compiled ask past its work is #CALC! whole, per ask, and the engine goes on', () => {
        const engine = engineOf({ s1: { A1: 1, B1: '=A1+1' }, s2: long });
        engine.recalc();
        const ask = engine.compile('s1', stored(`=IFERROR(${over},7)`, 'C1'));
        const fits = engine.compile('s1', stored(`=IFERROR(${of(2, texts)},7)+SUM(1,2)`, 'C1'));
        expect([ask(0, 2), ask(1, 2), fits(0, 2), ask(2, 2)]).toEqual([CALC, CALC, 2 * 2048 * 31000 + 3, CALC]);
        engine.setValue('s1', 0, 0, 5);
        engine.recalc();
        expect(valueAt(engine, 'B1')).toBe(6);
    });

    test('a whole column read as texts or whole numbers costs the rows its columns store, not its million', () => {
        const room = Recalc.prototype.room;
        let asked = 0;
        spyOn(Recalc.prototype, 'room').mockImplementation(function (this: Recalc, elements: number) {
            asked += elements;
            room.call(this, elements);
        });
        const engine = engineOf({
            s1: { A1: 'a', A2: 'b', B3: 4, C1: '=TEXTJOIN(",",TRUE,A:B)', C2: '=CONCAT(A:A)', C3: '=GCD(B:B)' },
        });
        engine.recalc();
        expect(['C1', 'C2', 'C3'].map((label) => valueAt(engine, label))).toEqual(['a,b,4', 'ab', 4]);
        expect(asked).toBe(3 * 2 + 2 + 3);
    });

    test('a pattern that walks a long text again and again spends the work of its formula', () => {
        const engine = engineOf({
            s1: {
                A1: 'A'.repeat(32767),
                B1: `*${'A'.repeat(16000)}B`,
                B2: `${'A'.repeat(16000)}?B`,
                C1: '=COUNTIF(A1,B1)',
                C2: '=MATCH(B1,A1:A2,0)',
                C3: '=SEARCH(B2,A1)',
                C4: '=COUNTIF(A1,"*A*B")',
            },
        });
        engine.recalc();
        expect(['C1', 'C2', 'C3', 'C4'].map((label) => valueAt(engine, label))).toEqual([CALC, CALC, CALC, 0]);
    });
});
