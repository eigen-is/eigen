// planPatch, which turns a scroll and a change of cells into the pixels a frame keeps and the boxes it paints again.

import { describe, expect, test } from 'bun:test';
import type { Box } from '../../../state/render/frame';
import { planPatch } from '../../../state/render/frame';
import type { Freeze, FrozenAxis } from '../../../state/types';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';
import { workbookContextFactory } from '../factories/context';

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

const frozenAt = (pos: number): FrozenAxis => ({ pos, boundary: 1 });

const FREEZES: [string, Freeze | undefined][] = [
    ['no freeze', undefined],
    ['frozen rows', { rows: frozenAt(61) }],
    ['frozen columns', { columns: frozenAt(201) }],
    ['frozen rows and columns', { rows: frozenAt(61), columns: frozenAt(201) }],
];

const STEPS = [
    [0, 40],
    [0, -40],
    [40, 0],
    [20, 20],
];

describe('state/render/frame — planPatch', () => {
    // At a fractional pixel ratio two panes that meet share a device pixel, and a pixel copied once per pane moves twice.
    for (const dpr of [1, 1.25, 1.5, 2]) {
        test(`copies each device pixel once at most and repaints each box once, at a pixel ratio of ${dpr}`, () => {
            const ctx = workbookContextFactory({
                devicePixelRatio: dpr,
                tableContentSize: [1000, 600],
            });
            for (const [name, freeze] of FREEZES) {
                for (const [dx, dy] of STEPS) {
                    const plan = planPatch(
                        ctx,
                        freeze,
                        { scrollLeft: 100, scrollTop: 100 },
                        { scrollLeft: 100 + dx, scrollTop: 100 + dy },
                        [],
                        Math.ceil(1000 * dpr),
                        Math.ceil(600 * dpr),
                    );
                    if (!plan) throw new Error(`no plan: ${name}, ${dx},${dy}`);
                    const { copies } = plan;
                    expect(copies.length, `${name}, ${dx},${dy}: no copy`).toBeGreaterThan(0);
                    for (const [i, a] of copies.entries()) {
                        for (const b of copies.slice(i + 1)) {
                            expect(overlaps(a.box, b.box), `${name}, ${dx},${dy}`).toBe(false);
                        }
                    }
                    const stale = plan.stale.map((box) => JSON.stringify(box));
                    expect(new Set(stale).size, `${name}, ${dx},${dy}: a box repainted twice`).toBe(stale.length);
                }
            }
        });
    }

    test('draws the frame whole for a step of part of a device pixel or more than half the canvas', () => {
        const ctx = workbookContextFactory({
            devicePixelRatio: 2,
            tableContentSize: [1000, 600],
        });
        const from = { scrollLeft: 0, scrollTop: 0 };
        expect(planPatch(ctx, undefined, from, { scrollLeft: 0, scrollTop: 0.3 }, [], 2000, 1200)).toBeUndefined();
        expect(planPatch(ctx, undefined, from, { scrollLeft: 0, scrollTop: 400 }, [], 2000, 1200)).toBeUndefined();
    });

    // Rows are 20 px high and the column header 20, so row r fills the pixels from 19 + 20r, its grid line last.
    describe('with changed cells', () => {
        const at = { scrollLeft: 0, scrollTop: 0 };
        const size: [number, number] = [1000, 600];
        const gridOf = (dpr = 1) =>
            bookContext(workbookOf({}), { devicePixelRatio: dpr, tableContentSize: size, currentSheetId: 's1' });
        const plan = (ctx: ReturnType<typeof gridOf>, rows: number[], to = at, freeze?: Freeze) =>
            planPatch(
                ctx,
                freeze,
                at,
                to,
                rows.map((row) => ['s1', [row, 2, row, 2]] as const),
                size[0] * ctx.devicePixelRatio,
                size[1] * ctx.devicePixelRatio,
            );

        test('repaints the row and its neighbors, right of the row header, and moves nothing', () => {
            expect(plan(gridOf(), [5])).toEqual({ copies: [], stale: [{ x0: 45, y0: 99, x1: 1000, y1: 159 }] });
        });

        test('takes the same rows in device pixels, and draws whole at a broken pixel ratio', () => {
            expect(plan(gridOf(2), [5])?.stale).toEqual([{ x0: 90, y0: 198, x1: 2000, y1: 318 }]);
            expect(plan(gridOf(1.25), [5])).toBeUndefined();
            expect(plan(gridOf(1.25), [])).toEqual({ copies: [], stale: [] });
        });

        test('repaints nothing for a row out of view, and for a cell of another sheet', () => {
            expect(plan(gridOf(), [70])).toEqual({ copies: [], stale: [] });
            const other = planPatch(gridOf(), undefined, at, at, [['s2', [5, 0, 5, 0]]], ...size);
            expect(other).toEqual({ copies: [], stale: [] });
        });

        test('a scroll in the same frame moves the pixels, and the row is repainted where it now lies', () => {
            const patch = plan(gridOf(), [10], { scrollLeft: 0, scrollTop: 40 });
            expect(patch?.copies.length).toBeGreaterThan(0);
            expect(patch?.stale.at(-1)).toEqual({ x0: 45, y0: 159, x1: 1000, y1: 219 });
        });

        test('repaints a row in the band of panes that shows it: the frozen one, the other, or neither', () => {
            const freeze: Freeze = { rows: { pos: 60, boundary: 3 } };
            const scrolled = { scrollLeft: 0, scrollTop: 100 };
            const boxes = (row: number) =>
                planPatch(gridOf(), freeze, scrolled, scrolled, [['s1', [row, 0, row, 0]]], ...size)?.stale;
            expect(boxes(1)).toEqual([{ x0: 45, y0: 19, x1: 1000, y1: 79 }]);
            expect(boxes(10)).toEqual([{ x0: 45, y0: 99, x1: 1000, y1: 159 }]);
            // Row 5 is scrolled behind the frozen rows, and so are its neighbors.
            expect(boxes(5)).toEqual([]);
        });

        test('draws the frame whole when the rows fill most of it, and while a rule is in a draft', () => {
            expect(plan(gridOf(), [2, 10, 18])?.stale).toHaveLength(3);
            expect(plan(gridOf(), [2, 6, 10, 14, 18, 22])).toBeUndefined();
            const ctx = gridOf();
            ctx.draftRule = {
                sheetId: 's1',
                id: 'draft',
                rule: { type: 'dataBar', order: 'a0', ranges: [[0, 0, 9, 0]], color: '#ff0000' },
            };
            expect(plan(ctx, [5])).toBeUndefined();
            expect(plan(ctx, [])).toEqual({ copies: [], stale: [] });
        });
    });

    test('repaints the strip a scroll brings in as one box, the row header with the cells', () => {
        const ctx = workbookContextFactory({ devicePixelRatio: 1, tableContentSize: [1000, 600] });
        const from = { scrollLeft: 0, scrollTop: 100 };
        const patch = planPatch(ctx, undefined, from, { scrollLeft: 0, scrollTop: 140 }, [], 1000, 600);
        expect(patch?.stale).toEqual([
            { x0: 0, y0: 19, x1: 1000, y1: 23 },
            { x0: 0, y0: 559, x1: 1000, y1: 600 },
        ]);
    });

    test('never moves the outermost pixels of the canvas in, where a letter just past them has no edge', () => {
        const ctx = workbookContextFactory({ devicePixelRatio: 1, tableContentSize: [1000, 600] });
        const from = { scrollLeft: 0, scrollTop: 100 };
        const patch = planPatch(ctx, undefined, from, { scrollLeft: 0, scrollTop: 140 }, [], 1000, 600);
        const lowest = Math.max(...(patch?.copies ?? []).map(({ box, shiftY }) => box.y1 + shiftY));
        expect(lowest).toBe(599);
    });
});
