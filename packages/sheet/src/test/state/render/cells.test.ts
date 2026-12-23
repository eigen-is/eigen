// The corner triangles a cell can carry: a comment's top right, an invalid value's and a forced string's top left.
// One painter and one size draw all three, so a warning reads as the same mark as a comment. Each case paints a
// sheet through the grid's own draw and reads the triangles off the 2D context.

import { describe, expect, test } from 'bun:test';
import { CELL_INDICATOR_SIZE, INDICATOR_RED } from '@workspace/lib/constants/comment-indicator';
import type { CellContent } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { Canvas } from '../../../state/canvas';
import type { Context } from '../../../state/context';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { workbookContextFactory } from '../factories/context';

installHappyDom();

Object.assign(globalThis, {
    Path2D: class {
        public moveTo() {}
        public lineTo() {}
        public rect() {}
    },
});

type Triangle = { colour: unknown; points: [number, number][] };

// Every shape the painter fills, with its colour, through a 2D context that does nothing else.
function paintedTriangles(ctx: Context): Triangle[] {
    const triangles: Triangle[] = [];
    let points: [number, number][] = [];
    const state: Record<string | symbol, unknown> = {
        beginPath: () => {
            points = [];
        },
        moveTo: (x: number, y: number) => points.push([x, y]),
        lineTo: (x: number, y: number) => points.push([x, y]),
    };
    const context = new Proxy(state, {
        get: (target, key) =>
            key in target
                ? target[key]
                : () => {
                      if (key === 'fill') triangles.push({ colour: target.fillStyle, points });
                      return key === 'measureText'
                          ? { width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }
                          : undefined;
                  },
        set: (target, key, value) => {
            target[key] = value;
            return true;
        },
    });
    const element = Object.assign(document.createElement('canvas'), { getContext: () => context });
    new Canvas(element, ctx).drawMain({
        scrollWidth: 0,
        scrollHeight: 0,
        drawWidth: 148,
        drawHeight: 39,
        offsetLeft: 0,
        offsetTop: 0,
    });
    return triangles;
}

const paintedFills = (ctx: Context) => paintedTriangles(ctx).map(({ colour }) => colour);

// A1 spans x 0..74 and y 0..20, and a sheet pixel paints one to the left and one up.
const grid = (spec: SheetSpec) => {
    const ctx = workbookContextFactory({ visibledatarow: [20, 40], visibledatacolumn: [74, 148], devicePixelRatio: 1 });
    ctx.book = reader(workbookOf({ id: ctx.currentSheetId, ...spec }));
    return ctx;
};
const commented = (card: string, a1?: CellContent) =>
    grid({ cells: a1 ? { A1: a1 } : {}, records: { comment: { [card]: { row: 0, column: 0 } } } });

describe('a comment mark', () => {
    // An empty cell and a filled one reach the painter by different paths.
    test.each([[undefined], [{ v: 'x' }]])('takes the colour of its card, on a cell holding %p', (a1) => {
        const ctx = commented('card', a1);
        ctx.commentCards = {
            card: { id: 'card', title: '', description: '', color: '#123456', chatName: 'card.eigenchat' },
        };
        expect(paintedFills(ctx)).toEqual(['#123456']);
    });

    test('is red for a card this tab has not read', () => {
        expect(paintedFills(commented('unknown'))).toEqual([INDICATOR_RED]);
    });

    test('of two cards on one cell, the first by id has the mark, and a cell past the window has none', () => {
        const ctx = grid({
            records: { comment: { b: { row: 0, column: 0 }, a: { row: 0, column: 0 }, far: { row: 5, column: 5 } } },
        });
        ctx.commentCards = {
            a: { id: 'a', title: '', description: '', color: '#aaaaaa', chatName: 'a.eigenchat' },
            b: { id: 'b', title: '', description: '', color: '#bbbbbb', chatName: 'b.eigenchat' },
            far: { id: 'far', title: '', description: '', color: '#cccccc', chatName: 'far.eigenchat' },
        };
        expect(paintedFills(ctx)).toEqual(['#aaaaaa']);
    });
});

describe('a corner mark', () => {
    test("a comment's runs left and down from the cell's top-right corner", () => {
        const [{ points }] = paintedTriangles(commented('card'));
        expect(points).toEqual([
            [73, -1],
            [73 - CELL_INDICATOR_SIZE, -1],
            [73, -1 + CELL_INDICATOR_SIZE],
        ]);
    });

    test("a forced string's mirrors it from the top-left corner, same legs", () => {
        const [{ colour, points }] = paintedTriangles(grid({ cells: { A1: { v: '12', qp: 1 } } }));
        expect(points).toEqual([
            [-1, -1],
            [-1 + CELL_INDICATOR_SIZE, -1],
            [-1, -1 + CELL_INDICATOR_SIZE],
        ]);
        expect(colour).toBe('#487f1e');
    });

    test('a number that is not kept as text has no mark, and a hidden row or column paints none', () => {
        expect(paintedTriangles(grid({ cells: { A1: 12 } }))).toEqual([]);
        const records = { comment: { card: { row: 0, column: 0 } } };
        expect(paintedTriangles(grid({ rows: [[[0, 0], { hidden: 1 }]], records }))).toEqual([]);
        expect(paintedTriangles(grid({ columns: [[[0, 0], { hidden: 1 }]], records }))).toEqual([]);
    });

    test('a row the filter leaves out paints none', () => {
        const ctx = grid({
            records: {
                comment: { out: { row: 0, column: 0 }, shown: { row: 1, column: 0 } },
                filter: { f: { rect: [0, 0, 1, 1] } },
                filterColumn: { c: { filter: 'f', column: 0, rows: [[0, 0]] } },
            },
        });
        // The filtered row has no height, so the row under it is at the top.
        ctx.visibledatarow = [0, 20];
        expect(paintedTriangles(ctx)).toHaveLength(1);
    });
});
