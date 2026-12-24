// A place on the grid that one window names, a window of another size finds again: the row and column in the corner past
// the frozen panes, and the thing under the mouse, also over a header, in a frozen pane and past the last cell.

import { describe, expect, test } from 'bun:test';
import { installHappyDom } from '@workspace/ui/test/happy-dom';
import type { Kept } from '../../../state/modules/grid-spot';
import { cornerScroll, cornerSpot, spotAt, spotPoint } from '../../../state/modules/grid-spot';
import { reachView } from '../../../state/view';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

installHappyDom();

// Rows of 20 px and columns of 100.
type Size = { width: number; height: number };
const LARGE = { width: 1_200, height: 800 };
const SMALL = { width: 340, height: 500 };
// The headers as the overlay lays them out, where the arrow's layer starts.
const HEADERS = { width: 44.5, height: 18.5 };
const FROZEN: SheetSpec = { fields: { frozenRows: 2, frozenColumns: 1 } };
const HIDDEN: SheetSpec = { rows: [[[3, 9], { hidden: 1 }]], columns: [[[0, 1], { hidden: 1 }]] };
const FILTERED: SheetSpec = {
    cells: { A1: 'a', A60: 'b' },
    records: {
        filter: { f: { rect: [0, 0, 59, 0] } },
        filterColumn: { c: { filter: 'f', column: 0, rows: [[2, 19]] } },
    },
};

// One window on the sheet with its cell area at the page's corner, so a point left of 0 or above it is on a header.
function screen(spec: SheetSpec, { width, height }: Size, left = 0, top = 0) {
    const ctx = bookContext(workbookOf(spec), { cellmainWidth: width, cellmainHeight: height });
    ctx.scrollTop = top;
    ctx.scrollLeft = left;
    reachView(ctx);
    const area = document.createElement('div');
    area.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
    Object.defineProperties(area, { clientWidth: { value: width }, clientHeight: { value: height } });
    area.scrollLeft = left;
    area.scrollTop = top;
    return {
        corner: () => cornerSpot(ctx, area),
        mouse: (clientX: number, clientY: number) => spotAt(ctx, { clientX, clientY }, area),
        point: (spot: Parameters<typeof spotPoint>[1]) => spotPoint(ctx, spot, area, area),
        goTo: (spot: Parameters<typeof cornerScroll>[1], kept: Kept | null = null) => {
            const to = cornerScroll(ctx, spot, kept, area);
            area.scrollLeft = to.left;
            area.scrollTop = to.top;
            return to;
        },
    };
}

describe('the corner past the frozen panes', () => {
    test.each([
        ['a plain sheet', {}, { row: 15, rowPart: 0.35, column: 3, columnPart: 0.5 }],
        ['frozen panes', FROZEN, { row: 17, rowPart: 0.35, column: 4, columnPart: 0.5 }],
        ['hidden rows and columns', HIDDEN, { row: 22, rowPart: 0.35, column: 5, columnPart: 0.5 }],
        ['rows a filter hides', FILTERED, { row: 33, rowPart: 0.35, column: 3, columnPart: 0.5 }],
    ])('is the same cell on a smaller window, over %s', (_, spec, cell) => {
        const spot = screen(spec, LARGE, 350, 307).corner();
        expect(spot).toMatchObject({ sheetId: 's1', ...cell });
        const small = screen(spec, SMALL);
        expect(small.goTo(spot)).toEqual({ left: 350, top: 307 });
        expect(small.corner()).toEqual(spot);
    });

    test('never names a hidden line, also at its very edge', () => {
        expect(screen(HIDDEN, LARGE, 0, 60).corner()).toMatchObject({ row: 10, rowPart: 0, column: 2, columnPart: 0 });
    });

    // A browser drops the rest of a scroll that lies a hair before a pixel.
    test('is a whole pixel of the screen again, though a part of a line is rounded on the way', () => {
        const spec: SheetSpec = { fields: { defaultRowHeight: 37 } };
        expect(screen(spec, SMALL).goTo(screen(spec, LARGE, 0, 1_000).corner()).top).toBe(1_000);
    });

    test('stops where the grid ends, for a window that is taller than what is left', () => {
        const { goTo } = screen({ rows: [[[100, 1_048_575], { hidden: 1 }]] }, LARGE);
        const end = 100 * 20 + 80 - LARGE.height;
        expect(goTo({ sheetId: 's1', row: 99, rowPart: 0, column: 0, columnPart: 0 }).top).toBe(end);
    });
});

describe('the thing under the mouse', () => {
    test.each([
        ['a cell', {}, [230, 110], { row: 20, rowPart: 0.5, column: 4, columnPart: 0.3 }],
        ['a column header', {}, [230, -3.7], { row: -1, rowPart: 0.8, column: 4, columnPart: 0.3 }],
        ['a row header', {}, [-22.25, 110], { row: 20, rowPart: 0.5, column: -1, columnPart: 0.5 }],
        ['the corner of the headers', {}, [-22.25, -3.7], { row: -1, rowPart: 0.8, column: -1, columnPart: 0.5 }],
        ['a cell in both frozen panes', FROZEN, [30, 25], { row: 1, rowPart: 0.25, column: 0, columnPart: 0.3 }],
        ['a cell under frozen rows', FROZEN, [230, 25], { row: 1, rowPart: 0.25, column: 4, columnPart: 0.3 }],
    ])('is the same on every window, over %s', (_, spec, [x, y], cell) => {
        const large = screen(spec, LARGE, 200, 300);
        const spot = large.mouse(x, y);
        expect(spot).toMatchObject(cell);
        const at = { x: x + HEADERS.width, y: y + HEADERS.height };
        expect(large.point(spot)).toEqual(at);
        const small = screen(spec, SMALL);
        small.goTo(large.corner());
        expect(small.point(spot)).toEqual(at);
    });

    test('goes on past the last cell', () => {
        const spec: SheetSpec = { rows: [[[5, 1_048_575], { hidden: 1 }]], columns: [[[2, 16_383], { hidden: 1 }]] };
        const spot = screen(spec, LARGE).mouse(250, 130);
        expect(spot).toMatchObject({ row: 4, rowPart: 2.5, column: 1, columnPart: 1.5 });
        expect(screen(spec, SMALL).point(spot)).toEqual({ x: 294.5, y: 148.5 });
    });

    test.each([
        ['scrolled away under a frozen pane', { row: 5, column: 4 }],
        ['below the screen', { row: 90, column: 4 }],
        ['not laid out', { row: 900_000, column: 4 }],
    ])('has no place while it is %s', (_, cell) => {
        const { point } = screen(FROZEN, SMALL, 300, 100);
        expect(point({ sheetId: 's1', rowPart: 0.5, columnPart: 0.5, ...cell })).toBeNull();
    });
});

describe('a smaller window', () => {
    const corner = { sheetId: 's1', row: 12, rowPart: 0, column: 1, columnPart: 0 };

    test.each<[string, SheetSpec, Kept, { left: number; top: number }]>([
        ['stays for a cell it shows', {}, { r: 13, c: 1 }, { left: 100, top: 240 }],
        // Column H ends at 800 and row 50 at 1000.
        ['shows the whole cell', {}, { r: 49, c: 7 }, { left: 460, top: 500 }],
        ['shows a whole merge', { merges: ['H50:H51'] }, { r: 49, c: 7 }, { left: 460, top: 520 }],
        [
            'shows the arrow at the mouse',
            {},
            { ...corner, row: 50, column: 7, columnPart: 0.5 },
            { left: 442, top: 532 },
        ],
        ['moves no axis for a mouse on its header', {}, { ...corner, row: -1, column: 7 }, { left: 392, top: 240 }],
        ['moves no axis for a frozen line', FROZEN, { r: 0, c: 7 }, { left: 460, top: 200 }],
        ['shows the start of a cell that is wider', { merges: ['F13:M13'] }, { r: 12, c: 5 }, { left: 500, top: 240 }],
    ])('%s', (_, spec, kept, to) => {
        expect(screen(spec, SMALL).goTo(corner, kept)).toEqual(to);
    });
});

describe('a window of the same size shows exactly the same', () => {
    test.each<[string, SheetSpec, (leader: ReturnType<typeof screen>) => Kept]>([
        ['with the mouse 5 px from its edges', {}, ({ mouse }) => mouse(LARGE.width - 5, LARGE.height - 5)],
        ['with the mouse in its corner', FROZEN, ({ mouse }) => mouse(LARGE.width - 1, 60)],
        // Column P goes from 1500 to 1600 and the window ends at 1550, row 55 from 1080 to 1100 and it ends at 1097.
        ['with a selected cell that is partly cut off', {}, () => ({ r: 54, c: 15 })],
        ['with a merge that starts above it', { merges: ['D10:E20'] }, () => ({ r: 16, c: 4 })],
    ])('%s', (_, spec, keptOf) => {
        const leader = screen(spec, LARGE, 350, 297);
        expect(screen(spec, LARGE).goTo(leader.corner(), keptOf(leader))).toEqual({ left: 350, top: 297 });
    });
});
