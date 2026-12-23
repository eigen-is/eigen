// A shared edge two neighbors both declare (A1.r vs B1.l) must paint deterministically: the
// higher-index neighbor's facing side wins, regardless of the order drawCellBorders happens to
// walk the map in. Without the rule the last stroke wins and the winner flips with the viewport
// (forEachInRect's walk mode), so the edge changes color on zoom. Under spilling text only a
// span's outer sides show.

import { describe, expect, test } from 'bun:test';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { drawCellBorders } from '../../../state/render/borders';
import type { CellOverflowMap, RenderPass } from '../../../state/render/types';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import type { SheetsContext } from '../factories/context';
import { contextFactory } from '../factories/context';

const RED = { style: 1, color: '#f00' };
const BLUE = { style: 13, color: '#00f' };

type Stroke = { color: string; width: number; from: [number, number]; to: [number, number] };

// The strokes of a paint of A1:D4 over a sheet of these looks.
function strokesOf(
    looks: readonly (readonly [string, CellAttrs])[],
    more: SheetSpec = {},
    cellOverflowMap: CellOverflowMap = {},
): Stroke[] {
    const ctx = contextFactory() as SheetsContext;
    const sheet = reader(workbookOf({ looks, ...more })).sheet('s1');
    if (!sheet) throw new Error('No sheet');
    const strokes: Stroke[] = [];
    let strokeStyle = '';
    let lineWidth = 0;
    let move: [number, number] = [0, 0];
    let line: [number, number] = [0, 0];
    const renderCtx = {
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        stroke() {
            strokes.push({ color: strokeStyle, width: lineWidth, from: move, to: line });
        },
        setLineDash() {},
        moveTo(x: number, y: number) {
            move = [x, y];
        },
        lineTo(x: number, y: number) {
            line = [x, y];
        },
        set strokeStyle(v: string) {
            strokeStyle = v;
        },
        set lineWidth(v: number) {
            lineWidth = v;
        },
    };
    const pass = {
        sheetCtx: ctx,
        sheet,
        mergeAt: (r: number, c: number) => sheet.merge(r, c),
        lookSpans: [...sheet.lookSpans([0, 0, 3, 3])],
        renderCtx: renderCtx as unknown as CanvasRenderingContext2D,
        offsetLeft: 0,
        offsetTop: 0,
        scrollWidth: 0,
        scrollHeight: 0,
        rowStart: 0,
        rowEnd: 3,
        colStart: 0,
        colEnd: 3,
        cellOverflowMap,
    } as unknown as RenderPass;
    drawCellBorders(pass);
    return strokes;
}

const verticals = (s: Stroke[]) => s.filter((k) => k.from[0] === k.to[0]);
const horizontals = (s: Stroke[]) => s.filter((k) => k.from[1] === k.to[1]);

describe('drawCellBorders shared-edge determinism', () => {
    test('the right neighbour left side wins the vertical edge over this cell right side', () => {
        const strokes = strokesOf([
            ['A1', { bdr: RED }],
            ['B1', { bdl: BLUE }],
        ]);
        // A1.r is skipped, B1.l wins: no red vertical stroke, the blue one is present.
        expect(verticals(strokes).some((k) => k.color === '#f00')).toBe(false);
        expect(verticals(strokes).some((k) => k.color === '#00f')).toBe(true);
    });

    test('the lower neighbour top side wins the horizontal edge over this cell bottom side', () => {
        const strokes = strokesOf([
            ['B1', { bdb: RED }],
            ['B2', { bdt: BLUE }],
        ]);
        // B1.b is skipped, B2.t wins.
        expect(horizontals(strokes).some((k) => k.color === '#f00')).toBe(false);
        expect(horizontals(strokes).some((k) => k.color === '#00f')).toBe(true);
    });

    test('a lone right side with no facing neighbour still draws, and one past the window does not count', () => {
        expect(verticals(strokesOf([['A1', { bdr: RED }]])).some((k) => k.color === '#f00')).toBe(true);
        const atEdge = strokesOf([
            ['D1', { bdr: RED }],
            ['E1', { bdl: BLUE }],
            ['A2', { bdl: BLUE }],
        ]);
        expect(verticals(atEdge).map(({ color }) => color)).toEqual(['#f00', '#00f']);
    });
});

describe('drawCellBorders under spilling text', () => {
    test('a span keeps the left side of its first column and the right side of its last, each at its width', () => {
        const strokes = strokesOf([['A1:C1', { bdl: RED, bdr: BLUE }]], {}, { 0: [{ source: 0, stc: 0, edc: 2 }] });
        expect(verticals(strokes).map(({ color, width, from }) => [color, width, from[0]])).toEqual([
            ['#f00', 1, -1.5],
            ['#00f', 3, 220.5],
        ]);
    });
});

describe('drawCellBorders over a merge', () => {
    test('a cell of a merge shows only the sides on its outer edge, and the diagonal runs the whole merge', () => {
        const strokes = strokesOf([['A1:B2', { bdl: RED, bdr: BLUE, bdd: RED }]], { merges: ['A1:B2'] });
        // The left side on A1 and A2, the right on B1 and B2, and one diagonal from A1's corner to B2's.
        expect(verticals(strokes).map(({ color }) => color)).toEqual(['#f00', '#00f', '#f00', '#00f']);
        const diagonals = strokes.filter((k) => k.from[0] !== k.to[0] && k.from[1] !== k.to[1]);
        expect(diagonals).toHaveLength(1);
        expect(diagonals[0].to[0] - diagonals[0].from[0]).toBeGreaterThan(74);
    });

    test.each<[string, SheetSpec]>([
        ['a person hid', { rows: [[[1, 1], { hidden: 1 }]] }],
        [
            'the filter leaves out',
            {
                records: {
                    filter: { f: { rect: [0, 0, 3, 0] } },
                    filterColumn: { c: { filter: 'f', column: 0, rows: [[1, 1]] } },
                },
            },
        ],
    ])('a row %s draws no border, and takes none from the row above', (_, spec) => {
        const strokes = strokesOf(
            [
                ['A1', { bdb: BLUE }],
                ['A2', { bdt: RED, bdb: RED }],
            ],
            spec,
        );
        expect(strokes.map(({ color }) => color)).toEqual(['#00f']);
    });
});
