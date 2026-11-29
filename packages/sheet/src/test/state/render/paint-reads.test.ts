// A scroll right paints a tall strip of a few columns, and the text overflow looks out 256 columns past each side of
// every row. The painter asks the book in ranges and runs, so the reads a painted cell costs stay a handful however
// far the walk looks: a pixel-art sheet of looks alone, and a planning sheet of labels, numbers, formulas and merges.
// It counts calls to the sheet handle, not their cost: a door that walks 512 columns inside counts as one read.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { columnIndexToLabel } from '@workspace/lib/sheets';
import type { CellAttrs, Scalar } from '@workspace/lib/sheets/ops';
import { Sheet } from '../../../engine/book/handle';
import { Canvas } from '../../../state/canvas';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';
import { bookContext } from '../factories/book-context';

// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;
g.getComputedStyle ??= () => ({ getPropertyValue: () => '' });
g.Path2D ??= class {
    public moveTo() {}
    public lineTo() {}
    public rect() {}
};

const COLUMNS = 700;
const ROWS = 60;
// The strip a scroll right of one 40 px step paints: every row in view, three columns deep in the sheet.
const STRIP = { rows: 40, left: 320, columns: 3 };
const at = (r: number, c: number) => `${columnIndexToLabel(c)}${r + 1}`;

// Every read of the book's sheet handle, counted by name while a test runs.
const reads = new Map<string, number>();
const methods = Object.getOwnPropertyNames(Sheet.prototype).flatMap((name) => {
    const { value } = Object.getOwnPropertyDescriptor(Sheet.prototype, name) ?? {};
    return name !== 'constructor' && typeof value === 'function' ? [[name, value] as const] : [];
});
beforeEach(() => {
    reads.clear();
    for (const [name, read] of methods) {
        Object.defineProperty(Sheet.prototype, name, {
            configurable: true,
            writable: true,
            value(this: Sheet, ...args: unknown[]) {
                reads.set(name, (reads.get(name) ?? 0) + 1);
                return read.apply(this, args);
            },
        });
    }
});
afterEach(() => {
    for (const [name, read] of methods) {
        Object.defineProperty(Sheet.prototype, name, { configurable: true, writable: true, value: read });
    }
});

// The handle's reads a painted cell, for one paint of the strip.
function readsACell(spec: SheetSpec): number {
    const ctx = bookContext(workbookOf(spec), { devicePixelRatio: 1 });
    const columns = ctx.visibledatacolumn;
    const context = new Proxy({} as Record<string | symbol, unknown>, {
        get: (target, key) =>
            key in target
                ? target[key]
                : (...args: unknown[]) =>
                      key === 'measureText'
                          ? {
                                width: String(args[0]).length * 7,
                                actualBoundingBoxAscent: 8,
                                actualBoundingBoxDescent: 2,
                            }
                          : undefined,
    });
    const canvas = new Canvas({ getContext: () => context } as unknown as HTMLCanvasElement, ctx, {
        until: Number.POSITIVE_INFINITY,
        late: false,
    });
    const left = columns[STRIP.left - 1];
    const frame = {
        scrollWidth: left,
        scrollHeight: 0,
        drawWidth: columns[STRIP.left + STRIP.columns - 1] - left - 1,
        drawHeight: ctx.visibledatarow[STRIP.rows - 1] - 1,
        offsetLeft: 0,
        offsetTop: 0,
    };
    canvas.drawMain(frame);
    reads.clear();
    canvas.drawMain(frame);
    const total = [...reads.values()].reduce((sum, n) => sum + n, 0);
    return total / (STRIP.rows * STRIP.columns);
}

describe('the reads a painted cell costs on a scroll right', () => {
    test('a sheet of colours in blocks, as pixel art is, costs at most 4', () => {
        const looks: [string, CellAttrs][] = [];
        for (let r = 0; r < ROWS; r += 4) {
            for (let c = 0; c < COLUMNS; c += 3) {
                looks.push([`${at(r, c)}:${at(r + 3, c + 2)}`, { bg: (r + c) % 2 === 0 ? '#ff0000' : '#00ff00' }]);
            }
        }
        expect(readsACell({ looks, cells: { A1: 'Skulls', [at(30, 500)]: 1 } })).toBeLessThanOrEqual(4);
    });

    test('a planning sheet of labels, numbers, formulas, empty texts and merges costs at most 5', () => {
        const cells: Record<string, Scalar> = {};
        for (let r = 1; r < ROWS; r += 1) {
            cells[at(r, 0)] = `Order line ${r} of the production plan`;
            for (let c = 2; c < 40; c += 3) cells[at(r, c)] = r * c;
            if (r % 4 === 0) cells[at(r, 300 + (r % 9))] = r % 8 === 0 ? '' : 'Shift';
            if (r % 2 === 0) cells[at(r, 321)] = `=${at(r, 2)}*2`;
            cells[at(r, 600 + (r % 30))] = 'Week total';
        }
        const merges = ['B1:Z1', `${at(0, 310)}:${at(0, 340)}`];
        const looks: [string, CellAttrs][] = [[`A1:${at(ROWS - 1, COLUMNS - 1)}`, { fs: 11, ff: 'Inter' }]];
        expect(readsACell({ cells, merges, looks })).toBeLessThanOrEqual(5);
    });
});
