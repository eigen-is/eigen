// The painter draws a tick box or a list chevron on every cell a rule covers, a rule stored once over a whole column
// included, deep below the rows that hold data. It looks the rules up once per paint, cut down to the window.

import { describe, expect, test } from 'bun:test';
import { softHex } from '@workspace/lib/background';
import { INDICATOR_RED } from '@workspace/lib/constants/comment-indicator';
import { REFERENCE_ROW_COUNT, SHEET_COLUMN_HEADER_HEIGHT, SHEET_ROW_HEADER_WIDTH } from '@workspace/lib/sheets';
import type { Rect } from '@workspace/lib/sheets/ops';
import { Canvas } from '../../../state/canvas';
import { cellGlyphAt } from '../../../state/modules/cell-glyph';
import type { Cell, DataValidationRule } from '../../../state/types';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import type { SheetsContext } from '../factories/context';
import { contextFactory } from '../factories/context';
import { listRule, tickBox } from '../factories/validations';

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;
g.getComputedStyle ??= () => ({ getPropertyValue: () => '' });
g.Path2D ??= class {
    public moveTo() {}
    public lineTo() {}
    public rect() {}
};

const ROWS = 6000;
const ROW_HEIGHT = 20;
type Call = { name: string; args: unknown[]; fillStyle: unknown };

const TICK_BOX: DataValidationRule = tickBox();

// A 2D context that records every call with the fill colour it was made in, and a canvas element that hands it out.
function recordingCanvas() {
    const calls: Call[] = [];
    const state: Record<string | symbol, unknown> = {};
    const context = new Proxy(state, {
        get: (target, key) =>
            key in target
                ? target[key]
                : (...args: unknown[]) => {
                      calls.push({ name: String(key), args, fillStyle: target.fillStyle });
                      return key === 'measureText'
                          ? { width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
                          : undefined;
                  },
        set: (target, key, value) => {
            target[key] = value;
            return true;
        },
    });
    const element = { getContext: () => context } as unknown as HTMLCanvasElement;
    return { element, calls };
}

// The context's own sheet, as the book the painter reads holds it, with one rule over `ranges`.
function bookOf(ctx: SheetsContext, rule: DataValidationRule, ranges: Rect[], spec: SheetSpec = {}) {
    const validation = { ticks: { ranges, order: 'a0', rule } };
    return reader(workbookOf({ id: ctx.currentSheetId, ...spec, records: { validation } }));
}

function sheetContext(): SheetsContext {
    const data: (Cell | null)[][] = Array.from({ length: ROWS }, () => [null, null, null]);
    data[5000][1] = { v: true, m: 'TRUE', ct: { fa: 'General', t: 'b' } };
    const ctx = contextFactory({
        visibledatarow: Array.from({ length: ROWS }, (_, r) => (r + 1) * ROW_HEIGHT),
        visibledatacolumn: [74, 148, 222],
        devicePixelRatio: 1,
    }) as SheetsContext;
    ctx.sheets[0].data = data;
    ctx.sheets[0].dataValidations = {
        ticks: { ranges: [{ row: [0, REFERENCE_ROW_COUNT - 1], column: [1, 1] }], order: 'a0', rule: TICK_BOX },
    };
    ctx.book = bookOf(ctx, TICK_BOX, [[0, 1, REFERENCE_ROW_COUNT - 1, 1]], { cells: { B5001: true } });
    return ctx;
}

// Rows 4995 to 5004 of the sheet, ten rows of twenty pixels.
function paintAround5000(ctx: SheetsContext) {
    const canvas = recordingCanvas();
    new Canvas(canvas.element, ctx).drawMain({
        scrollWidth: 0,
        scrollHeight: 4995 * ROW_HEIGHT,
        drawWidth: 222,
        drawHeight: 10 * ROW_HEIGHT - 1,
        offsetLeft: 0,
        offsetTop: 0,
    });
    return canvas.calls;
}

// A tick box is 10 px a side, and its stroke stays inside it.
const BOX_STROKE = 9;

const tickBoxes = (calls: Call[]) => calls.filter(({ name, args }) => name === 'strokeRect' && args[2] === BOX_STROKE);

describe('the painter and a whole-column tick box', () => {
    test('draws a tick box on every row of the window at row 5000, and ticks the TRUE one', () => {
        const calls = paintAround5000(sheetContext());
        // The window's ten rows, and the one the painter starts below its bottom edge.
        expect(tickBoxes(calls)).toHaveLength(11);
        const ticks = calls.filter(
            ({ name, args }, i) =>
                name === 'strokeRect' && args[2] === BOX_STROKE && calls[i + 1]?.name === 'beginPath',
        );
        expect(ticks).toHaveLength(1);
    });

    test('draws none where the rule does not reach', () => {
        const ctx = sheetContext();
        ctx.book = bookOf(ctx, TICK_BOX, [[0, 1, 999, 1]], { cells: { B5001: true } });
        expect(tickBoxes(paintAround5000(ctx))).toHaveLength(0);
    });
});

// Column B spans x 74..148 and its text box 74..146, so a centred 10px box starts at 105, a left one at 76 and a right
// one at 134, each stroked half a pixel in. The rows are 20px, and the box sits in the middle of its own.
describe('the painter and a tick box with its own values', () => {
    const YES_NO: DataValidationRule = tickBox('Yes', 'No');

    function sheetWith(cells: (Cell | null)[]) {
        const ctx = contextFactory({
            visibledatarow: cells.map((_, r) => (r + 1) * ROW_HEIGHT),
            visibledatacolumn: [74, 148, 222],
            devicePixelRatio: 1,
        }) as SheetsContext;
        ctx.sheets[0].data = cells.map((cell) => [null, cell, null]);
        ctx.sheets[0].dataValidations = {
            ticks: { ranges: [{ row: [0, cells.length - 1], column: [1, 1] }], order: 'a0', rule: YES_NO },
        };
        const spec: SheetSpec = {
            cells: Object.fromEntries(
                cells.flatMap((cell, r) => (cell?.v === undefined ? [] : [[`B${r + 1}`, cell.v]])),
            ),
            looks: cells.flatMap((cell, r) =>
                cell?.ht === undefined && cell?.vt === undefined
                    ? []
                    : [[`B${r + 1}`, { ht: cell.ht, vt: cell.vt }] as const],
            ),
        };
        ctx.book = bookOf(ctx, YES_NO, [[0, 1, cells.length - 1, 1]], spec);
        return ctx;
    }
    function paintSheet(ctx: SheetsContext, offsetLeft: number, offsetTop: number) {
        const canvas = recordingCanvas();
        new Canvas(canvas.element, ctx).drawMain({
            scrollWidth: 0,
            scrollHeight: 0,
            drawWidth: 222,
            drawHeight: ctx.visibledatarow.length * ROW_HEIGHT - 1,
            offsetLeft,
            offsetTop,
        });
        return canvas.calls;
    }
    const paint = (cells: (Cell | null)[]) => paintSheet(sheetWith(cells), 0, 0);
    const boxesAt = (calls: Call[]) => tickBoxes(calls).map(({ args }) => [args[0], args[1]]);
    const texts = (calls: Call[]) => calls.filter(({ name }) => name === 'fillText').map(({ args }) => args[0]);
    const redMarks = (calls: Call[]) =>
        calls.filter((call) => call.name === 'fill' && call.fillStyle === INDICATOR_RED);

    test('draws the box alone, centred across and at the bottom, ticked, unticked and empty alike', () => {
        const calls = paint([{ v: 'Yes', m: 'Yes' }, { v: 'No', m: 'No' }, null]);
        expect(boxesAt(calls)).toEqual([
            [105.5, 7.5],
            [105.5, 27.5],
            [105.5, 47.5],
        ]);
        expect(texts(calls)).toEqual([]);
        expect(redMarks(calls)).toHaveLength(0);
        // Only the Yes box carries a tick, drawn as a path after its stroke.
        const ticked = calls.filter(
            ({ name, args }, i) =>
                name === 'strokeRect' && args[2] === BOX_STROKE && calls[i + 1]?.name === 'beginPath',
        );
        expect(ticked.map(({ args }) => args[1])).toEqual([7.5]);
    });

    test("the cell's own alignment moves the box to that side, and a code of none of the three centres it", () => {
        const calls = paint([
            { v: 'Yes', m: 'Yes', ht: 1 },
            { v: 'No', m: 'No', ht: 2 },
            { v: 'No', m: 'No', ht: 7 },
            { ht: 7 },
        ]);
        expect(boxesAt(calls).map(([x]) => x)).toEqual([76.5, 134.5, 105.5, 105.5]);
        expect(texts(calls)).toEqual([]);
    });

    test('a value the rule does not name paints as text with the invalid mark, and no box', () => {
        const calls = paint([
            { v: 'Maybe', m: 'Maybe' },
            { v: 'Yes', m: 'Yes' },
        ]);
        expect(boxesAt(calls)).toEqual([[105.5, 27.5]]);
        expect(texts(calls)).toEqual(['Maybe']);
        expect(redMarks(calls)).toHaveLength(1);
    });

    // The grid as the browser lays it out: the canvas draws the cells past the headers, and the cell area, which
    // measures a press, starts a pixel and a half before them, as the row and column headers' own elements end there.
    test('every pixel of a painted box takes a press, and no pixel beside it, wherever the cell aligns it', () => {
        const ctx = sheetWith([
            { v: 'Yes', m: 'Yes' },
            { v: 'No', m: 'No', ht: 1, vt: 1 },
            { v: 'Yes', m: 'Yes', ht: 2, vt: 2 },
            { v: 'No', m: 'No', ht: 7 },
        ]);
        const boxes = tickBoxes(paintSheet(ctx, SHEET_ROW_HEADER_WIDTH, SHEET_COLUMN_HEADER_HEIGHT));
        expect(boxes).toHaveLength(4);
        const pressed = (x: number, y: number) =>
            cellGlyphAt(ctx, x - (SHEET_ROW_HEADER_WIDTH - 1.5), y - (SHEET_COLUMN_HEADER_HEIGHT - 1.5)) === 'checkbox';
        for (const { args } of boxes) {
            // A one pixel stroke covers half a pixel on each side of its path, and a pixel counts by its centre.
            const [x0, y0, width, height] = args.map(Number);
            const left = x0 - 0.5;
            const top = y0 - 0.5;
            const inside = (at: number, from: number, size: number) => at + 0.5 >= from && at + 0.5 < from + size + 1;
            const wrong: string[] = [];
            for (let y = Math.floor(top) - 3; y < top + height + 4; y += 1) {
                for (let x = Math.floor(left) - 3; x < left + width + 4; x += 1) {
                    const painted = inside(x, left, width) && inside(y, top, height);
                    if (pressed(x, y) !== painted) wrong.push(`${x - left},${y - top}`);
                }
            }
            expect(wrong).toEqual([]);
        }
    });
});

// A list rule checks the text a cell shows, so a number under a format matches the item that reads as it shows.
describe('the painter and a list rule', () => {
    test('marks a cell whose shown text is no item of the list, and only that one', () => {
        const LIST: DataValidationRule = listRule(['1.00', '2.00']);
        const ctx = contextFactory({
            visibledatarow: [ROW_HEIGHT, 2 * ROW_HEIGHT],
            visibledatacolumn: [74, 148, 222],
            devicePixelRatio: 1,
        }) as SheetsContext;
        ctx.book = bookOf(ctx, LIST, [[0, 1, 1, 1]], { cells: { B1: 1, B2: 3 }, looks: [['B1:B2', { fa: '0.00' }]] });
        const canvas = recordingCanvas();
        new Canvas(canvas.element, ctx).drawMain({
            scrollWidth: 0,
            scrollHeight: 0,
            drawWidth: 222,
            drawHeight: 2 * ROW_HEIGHT - 1,
            offsetLeft: 0,
            offsetTop: 0,
        });
        const marks = canvas.calls.filter((call) => call.name === 'fill' && call.fillStyle === INDICATOR_RED);
        expect(marks).toHaveLength(1);
    });
});

// A list with a color paints each option a cell shows as a pill: the color at 14% over the paper, its text the color
// darkened, gray for an option with none. A value that is no option paints as text with the invalid mark.
describe('the painter and a list with colors', () => {
    test('paints a pill per pick, left to right, and a value that is no option as text', () => {
        const LIST = listRule(
            [{ text: 'Open', color: '#2b7fff' }, { text: 'Done', color: '#00c950' }, 'Waiting'],
            true,
        );
        const ctx = contextFactory({
            visibledatarow: [1, 2, 3, 4].map((row) => row * ROW_HEIGHT),
            visibledatacolumn: [74, 148, 222],
            devicePixelRatio: 1,
        }) as SheetsContext;
        ctx.book = bookOf(ctx, LIST, [[0, 1, 3, 1]], {
            cells: { B1: 'Open', B2: 'Waiting', B3: 'Later', B4: 'Open,Done' },
        });
        const canvas = recordingCanvas();
        new Canvas(canvas.element, ctx).drawMain({
            scrollWidth: 0,
            scrollHeight: 0,
            drawWidth: 222,
            drawHeight: 4 * ROW_HEIGHT - 1,
            offsetLeft: 0,
            offsetTop: 0,
        });
        const { calls } = canvas;
        const pills = calls.filter(({ name }) => name === 'roundRect');
        const fills = calls.filter(({ name }, i) => name === 'fill' && calls[i - 1]?.name === 'roundRect');
        const [blue, gray, green] = [softHex('#2b7fff'), '#f1f5f9', softHex('#00c950')];
        expect(fills.map(({ fillStyle }) => fillStyle)).toEqual([blue, gray, blue, green]);
        const texts = calls
            .filter(({ name }) => name === 'fillText')
            .map(({ args, fillStyle }) => [args[0], fillStyle]);
        expect(texts).toEqual([
            ['Open', '#0f397a'],
            ['Waiting', '#0f172a'],
            ['Later', expect.any(String)],
            ['Open', '#0f397a'],
            ['Done', '#005f22'],
        ]);
        const [, , first, second] = pills.map(({ args }) => args.map(Number));
        expect(second[0]).toBe(first[0] + first[2] + 3);
        expect(calls.filter((call) => call.name === 'fill' && call.fillStyle === INDICATOR_RED)).toHaveLength(1);
    });
});
