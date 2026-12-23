// The answers a formula rule's paint reads: held in blocks of one of the rule's ranges, each block asked of the worker
// once for the values of now. A version that changed values alone shows the last answers until the new ones land; one
// that may have moved cells shows none of them. Either takes new rules over the same answers, so their readers render.

import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatRecord, DefaultRuleRecord, Rect } from '@workspace/lib/sheets/ops';
import type { RuleAsk } from '../../../engine/book/book-worker';
import type { ComputeMap } from '../../../engine/conditional-format';
import type { Context } from '../../../state/context';
import { conditionalStyles } from '../../../state/modules/condition-format';
import { RuleAnswers } from '../../../state/rule-answers';
import { settleView } from '../../../state/view';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

const RED = '#ff0000';
const GREEN = '#00ff00';
const ROWS = 12;
const SCREEN: Rect = [0, 0, ROWS - 1, 2];

const formulaRule = (text: string, ranges: Rect[], part: Partial<DefaultRuleRecord> = {}): ConditionalFormatRecord => ({
    type: 'default',
    order: 'a0',
    look: { bg: RED },
    conditionName: 'formula',
    conditionValue: [text],
    ranges,
    ...part,
});

// Column A holds 0, 7, 1, 8, …: every second row is over 5, so an answer a row off is wrong.
const columnA = (rows = ROWS) =>
    Object.fromEntries(Array.from({ length: rows }, (_, r) => [`A${r + 1}`, r % 2 === 0 ? r / 2 : 6 + r]));

// A row highlight over A:C of the whole column, as Excel stores one.
const highlight = () => formulaRule('=RC1>5', [[0, 0, 1048575, 2]]);
const book = (rules: Record<string, ConditionalFormatRecord> = { row: highlight() }, rows = ROWS) =>
    workbookOf({ cells: columnA(rows), records: { conditionalFormat: rules } });

// The cells a row highlight colors when every answer is right, read from the values themselves.
function truth(ctx: Context, rect: Rect = SCREEN): string[] {
    const sheet = ctx.book.sheets()[0];
    const keys: string[] = [];
    for (let r = rect[0]; r <= rect[2]; r += 1) {
        for (let c = rect[1]; c <= rect[3]; c += 1) if (Number(sheet.value(r, 0)) > 5) keys.push(`${r}_${c}`);
    }
    return keys.sort();
}

const colored = (map: ComputeMap) => Object.keys(map).sort();

// A context whose worker answers only when the test says: `asks` are the asks sent, and `answer` lands one, every
// cell of its rectangle colored where `holds` says so.
function waiting(rules: Record<string, ConditionalFormatRecord> = { row: highlight() }, rows = ROWS) {
    const asks: RuleAsk[] = [];
    const answers = new RuleAnswers((ask) => asks.push(ask));
    const ctx = bookContext(book(rules, rows), { rules: answers });
    const answer = ({ id, rect }: RuleAsk, holds: (r: number, c: number) => boolean) => {
        if (!rect) throw new Error('no block asked');
        const [top, left, bottom, right] = rect;
        const bytes = new Uint8Array((bottom - top + 1) * (right - left + 1));
        let at = 0;
        for (let r = top; r <= bottom; r += 1) {
            for (let c = left; c <= right; c += 1) {
                bytes[at] = holds(r, c) ? 1 : 0;
                at += 1;
            }
        }
        return answers.land(id, bytes);
    };
    return { ctx, asks, answer };
}

describe('a paint reads the answers held and asks for the rest', () => {
    test('the worker is asked for each block of the rule the paint reads, once, with the rule as typed', () => {
        const { ctx, asks } = waiting();
        const read = { late: false };
        expect(conditionalStyles(ctx, [SCREEN], read)).toEqual({});
        expect(read.late).toBe(true);
        expect(asks).toEqual([{ id: 1, sheet: 's1', formula: '=RC1>5', rect: [0, 0, 63, 2] }]);
        conditionalStyles(ctx, [SCREEN]);
        conditionalStyles(ctx, [[3, 1, 5, 2]]);
        expect(asks).toHaveLength(1);
    });

    test('an answer colors the cells it holds for, and the read is no longer late', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        answer(asks[0], (r) => r % 2 === 1);
        const read = { late: false };
        expect(colored(conditionalStyles(ctx, [SCREEN], read))).toEqual(truth(ctx));
        expect(read.late).toBe(false);
        expect(asks).toHaveLength(1);
    });

    test('a landed answer names the rows it colors anew: a first answer its block, a later one what differs', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        expect(answer(asks[0], (r) => r > 9)).toEqual([['s1', [0, 0, 63, 2]]]);
        const again = (holds: (r: number, c: number) => boolean) => {
            settleView(ctx, [['s1', [0, 0, 0, 0]]], false);
            conditionalStyles(ctx, [SCREEN]);
            return answer(asks[asks.length - 1], holds);
        };
        expect(again((r) => r > 9)).toEqual([]);
        expect(again((r, c) => r > 11 || (r === 4 && c === 1))).toEqual([['s1', [4, 0, 11, 2]]]);
        // An answer to no ask, such as one dropped since.
        expect(ctx.rules.land(-1, null)).toEqual([]);
    });

    test('a whole book is answered by the worker as the values say', () => {
        const ctx = bookContext(book());
        const read = { late: false };
        expect(colored(conditionalStyles(ctx, [SCREEN], read))).toEqual(truth(ctx));
        expect(read.late).toBe(false);
    });

    test('a rule wider and taller than a block is asked block by block, and answers every cell at its own place', () => {
        const wide = formulaRule('=MOD(ROW()+COLUMN(),3)=0', [[2, 3, 200, 150]]);
        const { ctx, asks } = waiting({ wide }, 4);
        const part: Rect = [60, 60, 70, 70];
        conditionalStyles(ctx, [part]);
        expect(asks.map(({ rect }) => rect)).toEqual([
            [2, 3, 65, 66],
            [2, 67, 65, 130],
            [66, 3, 129, 66],
            [66, 67, 129, 130],
        ]);
        const whole = bookContext(book({ wide }, 4));
        const expected: string[] = [];
        for (let r = part[0]; r <= part[2]; r += 1) {
            for (let c = part[1]; c <= part[3]; c += 1) if ((r + 1 + c + 1) % 3 === 0) expected.push(`${r}_${c}`);
        }
        expect(colored(conditionalStyles(whole, [part]))).toEqual(expected.sort());
    });

    test('the last block of a range ends with the range', () => {
        const short = formulaRule('=TRUE', [[0, 0, 69, 1]]);
        const { ctx, asks } = waiting({ short }, 4);
        conditionalStyles(ctx, [[60, 0, 80, 5]]);
        expect(asks.map(({ rect }) => rect)).toEqual([
            [0, 0, 63, 1],
            [64, 0, 69, 1],
        ]);
    });

    test('two ranges of one rule keep their answers apart', () => {
        const two = formulaRule('=RC1>5', [
            [0, 0, 5, 0],
            [0, 2, 5, 2],
        ]);
        const { ctx, asks, answer } = waiting({ two });
        conditionalStyles(ctx, [SCREEN]);
        expect(asks.map(({ rect }) => rect)).toEqual([
            [0, 0, 5, 0],
            [0, 2, 5, 2],
        ]);
        answer(asks[1], () => true);
        expect(colored(conditionalStyles(ctx, [SCREEN]))).toEqual(['0_2', '1_2', '2_2', '3_2', '4_2', '5_2']);
    });

    test('a later rule wins the cells it shares, whichever answer landed first', () => {
        const first = formulaRule('=TRUE', [[0, 0, 3, 0]], { order: 'a0' });
        const second = formulaRule('=TRUE', [[2, 0, 5, 0]], {
            order: 'a1',
            look: { bg: GREEN },
        });
        const { ctx, asks, answer } = waiting({ first, second });
        conditionalStyles(ctx, [SCREEN]);
        for (const ask of asks.toReversed()) answer(ask, () => true);
        const map = conditionalStyles(ctx, [SCREEN]);
        expect([0, 1, 2, 3, 4, 5].map((r) => map[`${r}_0`]?.bg)).toEqual([RED, RED, GREEN, GREEN, GREEN, GREEN]);
    });
});

describe('a version that changed values alone shows the last answers until the new ones land', () => {
    test('the blocks are asked again, once, and the old colors stay meanwhile', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        answer(asks[0], (r) => r % 2 === 1);
        const before = ctx.rules;
        settleView(ctx, [['s1', [0, 0, 0, 0]]], false);
        expect(ctx.rules).not.toBe(before);
        const read = { late: false };
        expect(colored(conditionalStyles(ctx, [SCREEN], read))).toEqual(truth(ctx));
        expect(read.late).toBe(true);
        expect(asks).toHaveLength(2);
        conditionalStyles(ctx, [SCREEN]);
        expect(asks).toHaveLength(2);
        answer(asks[1], (r) => r === 0);
        const after = { late: false };
        expect(colored(conditionalStyles(ctx, [SCREEN], after))).toEqual(['0_0', '0_1', '0_2']);
        expect(after.late).toBe(false);
    });

    test('an answer asked before the change still shows, and the block stays to ask', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        settleView(ctx, [['s1', [0, 0, 0, 0]]], false);
        answer(asks[0], (r) => r % 2 === 1);
        const read = { late: false };
        expect(colored(conditionalStyles(ctx, [SCREEN], read))).toEqual(truth(ctx));
        expect(read.late).toBe(true);
        expect(asks).toHaveLength(2);
    });

    test('a version that changed nothing, as the one an answer brings, asks nothing', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        answer(asks[0], (r) => r % 2 === 1);
        const before = ctx.rules;
        settleView(ctx, [], false);
        expect(ctx.rules).toBe(before);
        const read = { late: false };
        conditionalStyles(ctx, [SCREEN], read);
        expect(read.late).toBe(false);
        expect(asks).toHaveLength(1);
    });
});

describe('a version that may have moved cells shows no answer of the last one', () => {
    test('every answer is dropped, an answer on its way too, and the blocks are asked again', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        answer(asks[0], () => true);
        conditionalStyles(ctx, [[64, 0, 70, 2]]);
        const before = ctx.rules;
        settleView(ctx, 'all', true);
        expect(ctx.rules).not.toBe(before);
        // The ask of the second block was on its way: its answer is for cells that may have moved.
        answer(asks[1], () => true);
        expect(conditionalStyles(ctx, [SCREEN, [64, 0, 70, 2]])).toEqual({});
        expect(asks).toHaveLength(4);
    });
});

describe('an answer belongs to the formula over its range, not to the rule that asked it', () => {
    test('a draft in another color, and the rule Done stores, show at once and ask nothing', () => {
        const { ctx, asks, answer } = waiting({});
        const inColor = (fill: string) => {
            const rule = formulaRule('=RC1>5', highlight().ranges, { look: { bg: fill } });
            return { sheetId: 's1', id: 'new', rule };
        };
        conditionalStyles(ctx, [SCREEN], undefined, inColor(RED));
        answer(asks[0], (r) => r % 2 === 1);
        const read = { late: false };
        const recolored = conditionalStyles(ctx, [SCREEN], read, inColor(GREEN));
        expect(colored(recolored)).toEqual(truth(ctx));
        expect(recolored['1_0']?.bg).toBe(GREEN);
        ctx.book = bookContext(book({ new: inColor(GREEN).rule })).book;
        expect(conditionalStyles(ctx, [SCREEN], read)).toEqual(recolored);
        expect(read.late).toBe(false);
        expect(asks).toHaveLength(1);
    });

    test('another formula, another range and another sheet each ask for their own', () => {
        const { ctx, asks, answer } = waiting();
        conditionalStyles(ctx, [SCREEN]);
        answer(asks[0], () => true);
        const draft = (rule: ConditionalFormatRecord) => ({ sheetId: 's1', id: 'row', rule });
        const formula = draft(formulaRule('=RC1>6', highlight().ranges));
        const range = draft(formulaRule('=RC1>5', [[1, 0, 9, 2]]));
        expect(conditionalStyles(ctx, [SCREEN], undefined, formula)).toEqual({});
        expect(conditionalStyles(ctx, [SCREEN], undefined, range)).toEqual({});
        const other = workbookOf({ id: 's2', records: { conditionalFormat: { row: highlight() } } });
        ctx.book = bookContext(other).book;
        ctx.currentSheetId = 's2';
        expect(conditionalStyles(ctx, [SCREEN])).toEqual({});
        expect(asks.map(({ sheet, formula, rect }) => [sheet, formula, rect?.[0]])).toEqual([
            ['s1', '=RC1>5', 0],
            ['s1', '=RC1>6', 0],
            ['s1', '=RC1>5', 1],
            ['s2', '=RC1>5', 0],
        ]);
    });
});

describe('the answers of every rule together stay under a cap', () => {
    test('the formulas typed one after another count too, however small their ranges', () => {
        const { ctx, asks, answer } = waiting({}, 4);
        const typed = (at: number) => {
            const rule = formulaRule(`=LEN("${'x'.repeat(1_000_000)}")>${at}`, [[0, 0, 0, 0]]);
            return conditionalStyles(ctx, [SCREEN], undefined, { sheetId: 's1', id: 'new', rule });
        };
        typed(0);
        answer(asks[0], () => true);
        expect(colored(typed(0))).toEqual(['0_0']);
        // Each holds one cell, and a text of 2 MB.
        for (let at = 1; at <= 34; at += 1) typed(at);
        expect(typed(0)).toEqual({});
    });

    test("the limits typed one after another count too, and a scale's answers go with the rest", () => {
        const asks: RuleAsk[] = [];
        const answers = new RuleAnswers((ask) => asks.push(ask));
        const typed = (at: number) => answers.limit('s1', `=LEN("${'x'.repeat(1_000_000)}")+${at}`, undefined);
        typed(0);
        answers.land(asks[0].id, 1_000_000);
        expect(typed(0)).toBe(1_000_000);
        // Each holds one number, and a text of 2 MB.
        for (let at = 1; at <= 34; at += 1) typed(at);
        expect(typed(0)).toBeNull();
    });

    test('past 64 MB of blocks every answer goes, and a paint asks again', () => {
        const all = formulaRule('=TRUE', [[0, 0, 1048575, 16383]]);
        const { ctx, asks, answer } = waiting({ all }, 4);
        conditionalStyles(ctx, [SCREEN]);
        answer(asks[0], () => true);
        expect(colored(conditionalStyles(ctx, [[0, 0, 0, 0]]))).toEqual(['0_0']);
        // 64 MB is 15,596 blocks of 64 by 64 cells with what each costs beside them.
        for (let first = 64; first < 64 * 130; first += 64) conditionalStyles(ctx, [[first, 0, first, 127 * 64]]);
        const before = asks.length;
        expect(before).toBeGreaterThan(15_596);
        expect(conditionalStyles(ctx, [[0, 0, 0, 0]])).toEqual({});
        expect(asks.length).toBe(before + 1);
    });
});
