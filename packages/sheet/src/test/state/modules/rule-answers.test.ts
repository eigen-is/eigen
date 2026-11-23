// A formula rule too slow for a frame is colored late, never dropped: a paint asks the painted cells that have no answer
// for this version, for the frame's 8 ms, and the next frame asks on. Which cells are colored never depends on the
// clock. A version that changed values alone shows the last answers until a cell is asked again; one that may have
// moved cells shows none of them.

import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import type { ConditionalFormatRecord, DefaultRuleRecord, Op, Rect } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import { cellsOf } from '../../../engine/book/handle';
import type { Workbook } from '../../../engine/book/workbook';
import type { ComputeMap } from '../../../engine/conditional-format';
import type { Context } from '../../../state/context';
import type { RuleFrame } from '../../../state/modules/condition-format';
import { conditionalStyles } from '../../../state/modules/condition-format';
import { drawFrame, scrollFrame } from '../../../state/render/frame';
import type { Changed } from '../../../state/view';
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
    format: { textColor: null, cellColor: RED },
    conditionName: 'formula',
    conditionValue: [text],
    ranges,
    ...part,
});

// Column A holds 0, 7, 1, 8, …: every second row is over 5, so an answer a row off is wrong.
const columnA = (rows = ROWS) =>
    Object.fromEntries(Array.from({ length: rows }, (_, r) => [`A${r + 1}`, r % 2 === 0 ? r / 2 : 6 + r]));

// A row highlight over A:C of the whole column, as Excel stores one.
const highlight = () => formulaRule('=$A1>5', [[0, 0, 1048575, 2]]);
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

// A clock a test moves: an ask takes the milliseconds `cost` gives it, by its number from 1 and its formula's stored
// text, and nothing else takes time. `asked` lists the cell of every ask the engine answered.
let now = 0;
function slowAsks(workbook: Workbook, cost: (index: number, stored: string) => number) {
    const asked: string[] = [];
    const compile = workbook.engine.compile.bind(workbook.engine);
    spyOn(workbook.engine, 'compile').mockImplementation((sheet, stored) => {
        const ask = compile(sheet, stored);
        return (row, column) => {
            asked.push(`${row}_${column}`);
            now += cost(asked.length, stored);
            return ask(row, column);
        };
    });
    return asked;
}
const reads = spyOn(performance, 'now').mockImplementation(() => now);
afterAll(() => reads.mockRestore());

// One frame's paint of `rects`.
function paint(ctx: Context, rects: Rect[] = [SCREEN]) {
    const frame: RuleFrame = { until: 0, late: false };
    const map = conditionalStyles(ctx, rects, frame);
    return { map, late: frame.late };
}

// Paints frame after frame until none is late.
function framesUntilWhole(ctx: Context, rects: Rect[] = [SCREEN]) {
    const frames: ComputeMap[] = [];
    for (;;) {
        const { map, late } = paint(ctx, rects);
        frames.push(map);
        if (!late) return frames;
        if (frames.length > 10_000) throw new Error('the frames never end');
    }
}

// A second version of the book, made by hand: the ops land, the values settle, and the view is told what changed.
function version(ctx: Context, workbook: Workbook, ops: Op[], changed: Changed) {
    applyOps(workbook, ops);
    while (workbook.engine.recalc(Number.MAX_SAFE_INTEGER).stopped);
    ctx.book = cellsOf(workbook);
    settleView(ctx, changed);
}

const typed = (row: number, column: number, v: number): Op => ({
    kind: 'input',
    sheet: 's1',
    cells: [[row, column, { v }]],
});

describe('the colors of a screen never depend on the clock', () => {
    // A formula rule under a value rule and over another formula rule, so the order the rules apply in shows.
    const rules = (): Record<string, ConditionalFormatRecord> => ({
        row: highlight(),
        low: formulaRule('=$A1<3', [[0, 1, 1048575, 1]], {
            order: 'a1',
            format: { textColor: GREEN, cellColor: null },
        }),
        both: formulaRule('=A1>7', [[2, 0, 9, 1]], { order: 'a2', format: { textColor: null, cellColor: GREEN } }),
        top: {
            type: 'default',
            order: 'a3',
            format: { textColor: RED, cellColor: null },
            conditionName: 'top10',
            conditionValue: ['2'],
            ranges: [[0, 0, ROWS - 1, 0]],
        },
    });
    const whole = conditionalStyles(bookContext(book(rules())), [SCREEN]);

    test('a frame cut after any one ask leaves the same map once no frame is late', () => {
        expect(Object.keys(whole).length).toBeGreaterThan(20);
        // 12 rows of 3 columns, 12 of one and 8 of two: 64 asks.
        for (let cut = 1; cut <= 64; cut += 1) {
            const workbook = book(rules());
            // 0.6 ms an ask, so the clock is read before every ask, and ask number `cut` uses up the frame.
            const asked = slowAsks(workbook, (index) => (index === cut ? 1000 : 0.6));
            const ctx = bookContext(workbook);
            const ends: number[] = [];
            for (let late = true; late && ends.length < 100; ) {
                const frame = paint(ctx);
                late = frame.late;
                ends.push(asked.length);
                if (!late) expect(frame.map).toEqual(whole);
            }
            expect(ends).toContain(cut);
            expect(asked.length).toBe(64);
        }
    });

    test('frames cut at uneven places leave it too, and no frame colors a cell the whole map does not', () => {
        const workbook = book(rules());
        let seed = 7;
        slowAsks(workbook, () => {
            seed = (seed * 16807) % 2147483647;
            return [0, 0.3, 0.7, 2, 5, 1000][seed % 6];
        });
        const frames = framesUntilWhole(bookContext(workbook));
        expect(frames.length).toBeGreaterThan(5);
        expect(frames.at(-1)).toEqual(whole);
        for (const frame of frames) {
            for (const key of Object.keys(frame)) expect(whole[key]).toBeDefined();
        }
    });

    test('a caller that is no paint passes no frame and asks every cell at once, whatever the clock says', () => {
        const workbook = book(rules());
        slowAsks(workbook, () => 1000);
        expect(conditionalStyles(bookContext(workbook), [SCREEN])).toEqual(whole);
    });
});

describe('a frame asks for its 8 ms and the next frame asks on', () => {
    test('the first ask of a frame always runs, and a frame past its time is late', () => {
        const workbook = book();
        const asked = slowAsks(workbook, (index) => (index === 1 ? 1000 : 3));
        const ctx = bookContext(workbook);
        const first = paint(ctx);
        expect(first.late).toBe(true);
        expect(asked).toEqual(['0_0']);
        expect(colored(first.map)).toEqual([]);
        // 3 ms an ask: the asks at 0, 3 and 6 ms are inside the frame's 8.
        const second = paint(ctx);
        expect(asked).toEqual(['0_0', '0_1', '0_2', '1_0']);
        expect(colored(second.map)).toEqual(['1_0']);
        expect(second.late).toBe(true);
    });

    test('a paint of a version that has every answer asks nothing and reads no clock', () => {
        const workbook = book();
        const asked = slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        expect(framesUntilWhole(ctx).length).toBe(12);
        expect(asked.length).toBe(36);
        reads.mockClear();
        const frame: RuleFrame = { until: 0, late: false };
        // A step of the view alone, such as a moved selection, is a new context over the same book.
        expect(colored(conditionalStyles({ ...ctx }, [SCREEN], frame))).toEqual(truth(ctx));
        expect(asked.length).toBe(36);
        expect(reads).not.toHaveBeenCalled();
        expect(frame).toEqual({ until: 0, late: false });
        // A part of the screen, as a scroll or a pane paints one, finds the same answers.
        expect(colored(paint(ctx, [[5, 1, 7, 2]]).map)).toEqual(['5_1', '5_2', '7_1', '7_2']);
        expect(asked.length).toBe(36);
    });

    test('the paints of one frame share its time: once it is late, no pane asks', () => {
        const workbook = book();
        const asked = slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        const frame: RuleFrame = { until: 0, late: false };
        conditionalStyles(ctx, [[0, 0, 5, 2]], frame);
        expect(asked.length).toBe(3);
        expect(frame.late).toBe(true);
        conditionalStyles(ctx, [[6, 0, 11, 2]], frame);
        expect(asked.length).toBe(3);
    });

    test('a pane that starts inside the time of its frame asks until that time, not for 8 ms of its own', () => {
        const workbook = book();
        const asked = slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        const frame: RuleFrame = { until: 0, late: false };
        conditionalStyles(ctx, [[0, 0, 0, 1]], frame);
        expect(frame.late).toBe(false);
        conditionalStyles(ctx, [[6, 0, 11, 2]], frame);
        expect(asked.length).toBe(3);
        expect(frame.late).toBe(true);
    });

    test('cheap asks read the clock once in 64, slow ones before every ask', () => {
        const rows = 300;
        const column = () => book({ row: formulaRule('=$A1>5', [[0, 0, rows - 1, 0]]) }, rows);
        reads.mockClear();
        conditionalStyles(bookContext(column()), [[0, 0, rows - 1, 0]], { until: 0, late: false });
        // Before asks 1, 2, 66, 130, 194 and 258, and once for the rule's cost.
        expect(reads).toHaveBeenCalledTimes(7);

        const slow = column();
        const asked = slowAsks(slow, () => 2);
        const frame: RuleFrame = { until: 0, late: false };
        conditionalStyles(bookContext(slow), [[0, 0, rows - 1, 0]], frame);
        // 2 ms an ask: the asks at 0 to 8 ms run, so the block is the frame's time and at most one ask.
        expect(asked.length).toBe(5);
        expect(frame.late).toBe(true);
    });

    test('a cheap rule behind a slow one is whole on the second frame', () => {
        const workbook = book({
            slow: formulaRule('=$A1>5', [[0, 0, 1048575, 2]]),
            cheap: formulaRule('=$A1<3', [[0, 0, 1048575, 2]], {
                order: 'a1',
                format: { textColor: GREEN, cellColor: null },
            }),
        });
        const asked = slowAsks(workbook, (_index, stored) => (stored.includes('>') ? 3 : 0));
        const ctx = bookContext(workbook);
        const green = (map: ComputeMap) => Object.values(map).filter((style) => style.textColor === GREEN).length;
        expect(green(paint(ctx).map)).toBe(0);
        expect(green(paint(ctx).map)).toBe(9);
        // Three slow asks on the first frame, then the 36 cheap ones before the slow rule's next three.
        expect(asked.length).toBe(3 + 36 + 3);
    });
});

describe('answers are held in blocks of a range, each cell its own', () => {
    test('a rule wider and taller than a block answers every cell at its own place', () => {
        const rows = 200;
        const wide = formulaRule('=MOD(ROW()*7+COLUMN()*3,5)<2', [[3, 2, rows, 150]]);
        const expected: string[] = [];
        for (let r = 3; r <= rows; r += 1) {
            for (let c = 2; c <= 150; c += 1) if (((r + 1) * 7 + (c + 1) * 3) % 5 < 2) expected.push(`${r}_${c}`);
        }
        expected.sort();
        expect(colored(conditionalStyles(bookContext(book({ wide })), [[0, 0, rows + 5, 155]]))).toEqual(expected);
        const workbook = book({ wide });
        slowAsks(workbook, () => 0.05);
        const ctx = bookContext(workbook);
        // Parts that cross the blocks' edges, painted apart as a scroll paints them.
        const parts: Rect[] = [
            [60, 60, 70, 70],
            [0, 0, 66, 66],
            [120, 100, 205, 155],
            [0, 0, rows + 5, 155],
        ];
        for (const part of parts) {
            const inside = (key: string) => {
                const [r, c] = key.split('_').map(Number);
                return r >= part[0] && r <= part[2] && c >= part[1] && c <= part[3];
            };
            expect(colored(framesUntilWhole(ctx, [part]).at(-1) ?? {})).toEqual(expected.filter(inside));
        }
    });

    test('two ranges of one rule keep their answers apart', () => {
        // Two ranges from one corner, as a rule over A1:A10 that was later widened to A1:F10 can hold.
        const two = formulaRule('=$A1>5', [
            [0, 0, 9, 0],
            [0, 0, 9, 5],
        ]);
        const workbook = book({ two });
        slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        expect(colored(framesUntilWhole(ctx, [[0, 0, 9, 5]]).at(-1) ?? {})).toEqual(truth(ctx, [0, 0, 9, 5]));
    });
});

describe('the painter gives every pane the frame it was handed', () => {
    Object.assign(globalThis, {
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
        Path2D: class {
            public moveTo() {}
            public lineTo() {}
            public rect() {}
        },
    });
    // A canvas that draws nothing and measures a text by its length.
    const context = new Proxy<Record<string | symbol, unknown>>(
        {},
        {
            get: (target, key) =>
                key in target ? target[key] : (text: unknown) => ({ width: String(text).length * 7 }),
            set: (target, key, value) => Reflect.set(target, key, value),
        },
    );
    const canvas = { width: 800, height: 400, getContext: () => context } as unknown as HTMLCanvasElement;
    const laidOut = (workbook: Workbook) =>
        bookContext(workbook, { devicePixelRatio: 1, tableContentSize: [800, 400] });

    test('a whole frame asks for its 8 ms and says it is late', () => {
        const workbook = book();
        const asked = slowAsks(workbook, () => 3);
        const ctx = laidOut(workbook);
        const rules: RuleFrame = { until: 0, late: false };
        drawFrame(canvas, ctx, { scrollLeft: 0, scrollTop: 0 }, undefined, rules);
        expect(asked.length).toBe(3);
        expect(rules.late).toBe(true);
    });

    test('a scrolled frame asks the rows that came into view for its 8 ms, and says it is late', () => {
        const workbook = book({ row: highlight() }, 60);
        const asked = slowAsks(workbook, (index) => (index <= 60 ? 0 : 3));
        const ctx = laidOut(workbook);
        const top = { scrollLeft: 0, scrollTop: 0 };
        drawFrame(canvas, ctx, top, undefined, { until: 0, late: false });
        // 20 rows of 3 columns are in view.
        expect(asked.length).toBe(60);
        const rules: RuleFrame = { until: 0, late: false };
        expect(scrollFrame(canvas, ctx, undefined, top, { scrollLeft: 0, scrollTop: 100 }, rules)).toBe(true);
        expect(asked.length).toBe(63);
        expect(rules.late).toBe(true);
    });
});

describe('the answers of every rule together stay under a cap', () => {
    test('past 64 MB of blocks every answer goes, and a paint asks its own cells again', () => {
        const workbook = book({ grid: formulaRule('=$A1>5', [[0, 0, 1048575, 16383]]) });
        const asked = slowAsks(workbook, () => 0);
        const ctx = bookContext(workbook);
        const corner: Rect[] = [[1, 0, 1, 0]];
        expect(colored(conditionalStyles(ctx, corner))).toEqual(['1_0']);
        // One cell of each of 15,000 blocks of 64 by 64 cells: 61 MB of cells, under 64 MB with what a block costs.
        for (let block = 1; block < 15_000; block += 1) {
            conditionalStyles(ctx, [
                [Math.floor(block / 200) * 64, (block % 200) * 64, Math.floor(block / 200) * 64, (block % 200) * 64],
            ]);
        }
        expect(asked.length).toBe(15_000);
        conditionalStyles(ctx, corner);
        expect(asked.length).toBe(15_000);
        // 800 more blocks pass the cap.
        for (let block = 15_000; block < 15_800; block += 1) {
            conditionalStyles(ctx, [
                [Math.floor(block / 200) * 64, (block % 200) * 64, Math.floor(block / 200) * 64, (block % 200) * 64],
            ]);
        }
        expect(colored(conditionalStyles(ctx, corner))).toEqual(['1_0']);
        expect(asked.length).toBe(15_801);
        conditionalStyles(ctx, corner);
        expect(asked.length).toBe(15_801);
        settleView(ctx, 'all');
    });
});

describe('a version that changed values alone shows the last answers until a cell is asked again', () => {
    test('an edit to a cell no rule reads asks the screen again, and every frame on the way shows the right colors', () => {
        const workbook = book();
        const asked = slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        framesUntilWhole(ctx);
        asked.length = 0;
        version(ctx, workbook, [typed(8, 25, 1)], [['s1', [8, 25, 8, 25]]]);
        const frames = framesUntilWhole(ctx);
        for (const frame of frames) expect(colored(frame)).toEqual(truth(ctx));
        // Measured: all 36 painted cells are asked again, three a frame.
        expect(asked.length).toBe(36);
        expect(frames.length).toBe(12);
    });

    test('an edit a rule reads keeps the old color on a cell until its turn, then shows the new one', () => {
        const workbook = book();
        slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        framesUntilWhole(ctx);
        const before = truth(ctx);
        // Row 2 loses its color, row 11 gets one.
        version(ctx, workbook, [typed(1, 0, 0), typed(10, 0, 9)], [['s1', [1, 0, 10, 0]]]);
        expect(colored(paint(ctx).map)).toEqual(before);
        expect(colored(paint(ctx).map)).toEqual(before.filter((key) => !key.startsWith('1_')));
        expect(colored(framesUntilWhole(ctx).at(-1) ?? {})).toEqual(truth(ctx));
    });

    test('with a new version every frame, the cells that never had an answer are asked before the others again', () => {
        const workbook = book();
        const asked = slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        for (let frame = 0; frame < 12; frame += 1) {
            version(ctx, workbook, [typed(8, 25, frame)], [['s1', [8, 25, 8, 25]]]);
            paint(ctx);
        }
        expect(new Set(asked).size).toBe(36);
        expect(colored(paint(ctx).map)).toEqual(truth(ctx));
    });
});

describe('a version that may have moved cells shows no answer of the last one', () => {
    const lines = (index: number, insert: boolean): Op => ({
        kind: 'lines',
        sheet: 's1',
        rows: true,
        insert,
        index,
        count: 1,
    });
    // The view after the version, frame by frame: no cell is ever colored that the new book does not color, and the
    // first frame colors only the row it asked.
    function pinned(ops: (workbook: Workbook) => Op[]) {
        const workbook = book();
        slowAsks(workbook, () => 3);
        const ctx = bookContext(workbook);
        framesUntilWhole(ctx);
        const rule = workbook.records.records('s1', 'conditionalFormat').get('row');
        version(ctx, workbook, ops(workbook), 'all');
        // The rule over the whole column keeps its record, so its answers would still be found.
        expect(workbook.records.records('s1', 'conditionalFormat').get('row')).toBe(rule);
        const right = truth(ctx);
        const frames = framesUntilWhole(ctx);
        for (const frame of frames) for (const key of colored(frame)) expect(right).toContain(key);
        expect(colored(frames[0])).toEqual(right.filter((key) => key.startsWith('0_')));
        expect(colored(frames.at(-1) ?? {})).toEqual(right);
        expect(frames.length).toBe(12);
    }

    test('a row insert', () => pinned(() => [lines(1, true)]));

    test('a row delete', () => pinned(() => [lines(0, false)]));

    test('a sort, which writes each value at its new row', () => {
        pinned((workbook) => {
            const sheet = cellsOf(workbook).sheets()[0];
            const values = Array.from({ length: ROWS }, (_, r) => Number(sheet.value(r, 0))).sort((a, b) => b - a);
            return values.map((v, r) => typed(r, 0, v));
        });
    });

    test('a filter that hides rows', () => {
        pinned(() => [
            { kind: 'record', sheet: 's1', type: 'filter', id: 'filter', whole: 1, set: { rect: [0, 0, ROWS - 1, 2] } },
            {
                kind: 'record',
                sheet: 's1',
                type: 'filterColumn',
                id: 'column',
                whole: 1,
                set: { filter: 'filter', column: 0, rows: [[2, 3]] },
            },
        ]);
    });
});
