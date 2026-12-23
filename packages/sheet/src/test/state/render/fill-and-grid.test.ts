// A cell's background and its grid lines, as the grid's own draw paints them: a rule's fill over the cell's own, white
// without either, and one grid path of every painted cell's right and bottom line, stroked once, which a sheet that
// hides its grid lines leaves out. Each case paints a two-by-two window and reads the calls off the 2D context.

import { describe, expect, test } from 'bun:test';
import type { ConditionalFormatRecord } from '@workspace/lib/sheets/ops';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import { Canvas } from '../../../state/canvas';
import type { Context } from '../../../state/context';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { workbookContextFactory } from '../factories/context';

installHappyDom();

type Segment = [x0: number, y0: number, x1: number, y1: number];

class RecordedPath {
    public readonly segments: Segment[] = [];
    private at: [number, number] = [0, 0];

    public moveTo(x: number, y: number) {
        this.at = [x, y];
    }

    public lineTo(x: number, y: number) {
        this.segments.push([...this.at, x, y]);
        this.at = [x, y];
    }

    public rect() {}
}

Object.assign(globalThis, { Path2D: RecordedPath });

type Painted = { fills: { style: unknown; rect: number[] }[]; strokes: Segment[][] };

// The rectangles the painter fills, each with its style, and the grid paths it strokes.
function painted(ctx: Context): Painted {
    const result: Painted = { fills: [], strokes: [] };
    const state: Record<string | symbol, unknown> = {
        fillRect: (...rect: number[]) => result.fills.push({ style: state.fillStyle, rect }),
        stroke: (path?: RecordedPath) => {
            if (path) result.strokes.push(path.segments);
        },
        measureText: () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    };
    const context = new Proxy(state, {
        get: (target, key) => (key in target ? target[key] : () => undefined),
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
        drawHeight: 40,
        offsetLeft: 0,
        offsetTop: 0,
    });
    return result;
}

// A1 spans x 0..74 and y 0..20, B2 x 74..148 and y 20..40, and a sheet pixel paints one to the left and one up.
const grid = (spec: SheetSpec, params: Partial<Context> = {}) => {
    const ctx = workbookContextFactory({
        visibledatarow: [20, 40],
        visibledatacolumn: [74, 148],
        devicePixelRatio: 1,
        ...params,
    });
    ctx.book = reader(workbookOf({ id: ctx.currentSheetId, ...spec }));
    return ctx;
};

const fillRule: ConditionalFormatRecord = {
    type: 'default',
    order: 'a0',
    look: { bg: '#00ff00' },
    conditionName: 'greaterThan',
    conditionValue: ['0'],
    ranges: [[0, 1, 0, 1]],
};

// The color a pixel ends in: the last fill over it.
const colorAt = ({ fills }: Painted, x: number, y: number) =>
    fills.findLast(({ rect: [left, top, width, height] }) => {
        return x >= left && x < left + width && y >= top && y < top + height;
    })?.style;

describe("a cell's background", () => {
    test('each cell is filled with its own color from edge to edge, and stays the white ground without one', () => {
        const paint = painted(grid({ cells: { B1: 1 }, looks: [['A1', { bg: '#ff0000' }]] }));
        expect(paint.fills).toEqual([
            { style: '#ffffff', rect: [-1, -1, 148, 40] },
            { style: '#ff0000', rect: [-1, -1, 74, 20] },
        ]);
    });

    test("a rule's fill paints over the cell's own", () => {
        const paint = painted(
            grid({
                cells: { B1: 1 },
                looks: [['B1', { bg: '#ff0000' }]],
                records: { conditionalFormat: { r: fillRule } },
            }),
        );
        expect(paint.fills).toContainEqual({ style: '#00ff00', rect: [73, -1, 74, 20] });
        expect(colorAt(paint, 73, -1)).toBe('#00ff00');
        expect(colorAt(paint, 72, -1)).toBe('#ffffff');
    });

    test('neighbors a rule gives one color are one fill, which a cell of another color breaks', () => {
        const ctx = grid(
            {
                cells: { A1: 1, B1: 2, C1: 0, D1: 3 },
                records: { conditionalFormat: { r: { ...fillRule, ranges: [[0, 0, 0, 3]] } } },
            },
            { visibledatacolumn: [20, 40, 60, 80] },
        );
        expect(painted(ctx).fills.filter(({ style }) => style === '#00ff00')).toEqual([
            { style: '#00ff00', rect: [-1, -1, 40, 20] },
            { style: '#00ff00', rect: [59, -1, 20, 20] },
        ]);
    });

    test('a rule still being edited is painted before it is stored', () => {
        const ctx = grid({ cells: { B1: 1 } });
        ctx.draftRule = { sheetId: ctx.currentSheetId, id: 'new', rule: fillRule };
        expect(painted(ctx).fills).toContainEqual({ style: '#00ff00', rect: [73, -1, 74, 20] });
    });

    test("a merge's fill, white without one, covers the cells under it", () => {
        const merged = (looks: SheetSpec['looks']) => painted(grid({ cells: { A1: 'x' }, merges: ['A1:B1'], looks }));
        const red = merged([['A1', { bg: '#ff0000' }]]);
        expect([colorAt(red, 0, 0), colorAt(red, 146, 0), colorAt(red, 0, 19)]).toEqual([
            '#ff0000',
            '#ff0000',
            '#ffffff',
        ]);
        const plain = merged([['B1', { bg: '#ff0000' }]]);
        expect([colorAt(plain, 0, 0), colorAt(plain, 146, 0)]).toEqual(['#ffffff', '#ffffff']);
    });

    test("a merge's fill is the one a rule gives its first cell, over that cell's own", () => {
        const paint = painted(
            grid({
                cells: { A1: 1 },
                merges: ['A1:B1'],
                looks: [['A1', { bg: '#ff0000' }]],
                records: { conditionalFormat: { r: { ...fillRule, ranges: [[0, 0, 0, 0]] } } },
            }),
        );
        expect([colorAt(paint, 0, 0), colorAt(paint, 146, 0)]).toEqual(['#00ff00', '#00ff00']);
    });
});

describe('the grid lines', () => {
    test('every cell adds its right and bottom line to one path, stroked once, on the half pixel', () => {
        const { strokes } = painted(grid({ cells: { A1: 'x' } }));
        expect(strokes).toHaveLength(1);
        expect(strokes[0]).toEqual([
            [72.5, -1, 72.5, 19],
            [-1, 18.5, 73, 18.5],
            [146.5, -1, 146.5, 19],
            [73, 18.5, 147, 18.5],
            [72.5, 19, 72.5, 39],
            [-1, 38.5, 73, 38.5],
            [146.5, 19, 146.5, 39],
            [73, 38.5, 147, 38.5],
        ]);
    });

    test('a sheet that hides its grid lines paints none', () => {
        const { strokes } = painted(grid({ cells: { A1: 'x' } }, { showGridLines: false }));
        expect(strokes.flat()).toEqual([]);
    });
});
