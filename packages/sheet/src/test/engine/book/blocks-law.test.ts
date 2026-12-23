import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { EXTRA_WEIGHT, MAX_STYLE_RUNS, MAX_VALUE_SLOTS } from '@workspace/lib/sheets/limits';
import type { CellContent, InputOp, Op, Placed, Rect } from '@workspace/lib/sheets/ops';
import { covers, meets } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { CellLink } from '@workspace/lib/sheets/types';
import { bookFrom, listedBook } from '@workspace/lib/test/sheet-runs';
import { inputOfBlocks } from '../../../engine/book/apply-input';
import { applyOps } from '../../../engine/book/apply-ops';
import { unitsOf } from '../../../engine/book/extras';
import { reachesEngine, Workbook } from '../../../engine/book/workbook';
import { inputOp } from '../../book';
import { seedChunks } from '../../seeds';
import {
    randomAnyOp,
    randomBookContent,
    randomCopyOp,
    randomFormatOp,
    randomLinesOp,
    randomMoveOp,
    randomRecordOp,
    randomReorderOp,
    randomSheetOp,
} from './batches';
import type { Book, Random } from './book-fixtures';
import { below, randomOf } from './book-fixtures';
import { bytes } from './bytes';
import type { Model } from './model';
import { expectReads, modelAfter, modelOf } from './model';
import { refusalOf } from './room-fixtures';

const STEPS = 6;
const LINK: CellLink = { type: 'webpage', address: 'https://eigen.is' };
const CONTENTS: readonly (CellContent | null)[] = [
    null,
    { v: 7 },
    { v: 'x', link: LINK },
    { link: LINK },
    { qp: 1 },
    { s: [{ v: 'ab', bl: 1 }, { v: 'c' }] },
    { f: '=R[-1]C+1' },
    { v: 'typed', qp: 1 },
    { f: '=SUM(R1C1:R3C3)', link: LINK },
];
const SHAPES = [
    'cell',
    'cell',
    'far cell',
    'full row',
    'full column',
    'one row',
    'one row',
    'under links',
    'far columns',
    'block',
    'block',
] as const;
// The ops drawn among the blocks inputs: moves and line edits, which read blocks too, come up most.
const OTHERS: readonly ((random: Random, model: Model) => Op)[] = [
    randomMoveOp,
    randomMoveOp,
    randomMoveOp,
    randomLinesOp,
    randomLinesOp,
    randomLinesOp,
    randomReorderOp,
    randomFormatOp,
    randomRecordOp,
    randomSheetOp,
    randomCopyOp,
    randomAnyOp,
];

// What the books of this run drew and checked, for the floors of the last test.
const drawn = new Map<string, number>();

function count(what: string): void {
    drawn.set(what, (drawn.get(what) ?? 0) + 1);
}

function pick<T>(random: Random, list: readonly T[]): T {
    return list[below(random, list.length)];
}

function randomRect(random: Random, shape: (typeof SHAPES)[number], linkRow: number): Rect {
    const top = below(random, 40);
    const left = below(random, 30);
    switch (shape) {
        case 'cell':
            return [top, left, top, left];
        case 'far cell':
            return [GRID_ROWS - 1 - below(random, 3), left, GRID_ROWS - 1, left];
        case 'full row':
            return [top, 0, top, GRID_COLUMNS - 1];
        case 'full column':
            return [0, left, GRID_ROWS - 1, left];
        case 'one row':
            return [top, left, top, left + below(random, 20)];
        case 'under links': {
            const under = linkRow + 1 + below(random, 3);
            return [under, left, under + below(random, 4), GRID_COLUMNS - 1 - below(random, 2)];
        }
        case 'far columns':
            return [top, GRID_COLUMNS - 1 - below(random, 3), top + below(random, 5), GRID_COLUMNS - 1];
        case 'block':
            return [top, left, top + below(random, 6), left + below(random, 5)];
    }
}

// Rectangles that share no cell: some right against the one before, and now and then 300 one-row runs in a stack.
function randomRects(random: Random, linkRow: number): Rect[] {
    const rects: Rect[] = [];
    const most = 1 + below(random, random() < 0.2 ? 40 : 6);
    const free = (rect: Rect) => !rects.some((other) => meets(other, rect));
    for (let tries = 0; tries < most * 3 && rects.length < most; tries += 1) {
        const shape = pick(random, SHAPES);
        let what: string = shape;
        let rect = randomRect(random, shape, linkRow);
        if (rects.length > 0 && random() < 0.25) {
            const [top, , bottom, right] = rects[rects.length - 1];
            if (right < GRID_COLUMNS - 1) {
                what = 'beside the last';
                rect = [top, right + 1, bottom, Math.min(GRID_COLUMNS - 1, right + 1 + below(random, 3))];
            }
        }
        if (!free(rect)) continue;
        count(what);
        rects.push(rect);
    }
    if (random() < 0.1) {
        const left = below(random, 20);
        const right = random() < 0.5 ? GRID_COLUMNS - 1 : left + below(random, 30);
        for (let row = 200; row < 500; row += 1) {
            const rect: Rect = [row, left, row, right];
            if (free(rect)) rects.push(rect);
        }
        count('stack of 300');
    }
    return rects;
}

// `filled` is how often a wide rectangle holds something.
function randomContent(random: Random, [top, left, bottom, right]: Rect, filled: number): CellContent | null {
    const cells = (bottom - top + 1) * (right - left + 1);
    if (cells > 200_000) return null;
    if (cells > 5_000) return random() >= filled ? null : random() < 0.5 ? { link: LINK } : { v: 3 };
    return pick(random, CONTENTS);
}

function randomBlocksOp(random: Random, sheet: string, linkRow: number): InputOp {
    const rects = randomRects(random, linkRow);
    // A few filled rows of a wide stack pass the limit on cells, and the model writes each cell of a filled one.
    const filled = rects.length > 100 ? 0.05 : 0.5;
    const runs = rects.map((rect) => [rect, randomContent(random, rect, filled)] as const);
    if (random() >= 0.3) return inputOp(sheet, { runs });
    count('cell listed in a run');
    const [[top, left]] = runs[0];
    return inputOp(sheet, { runs, cells: [[top, left, { v: 'win' }]] });
}

// A random book, half the time with a link in every column of one row of its first sheet.
function randomStart(random: Random): { content: Book; sheet: string; linkRow: number } {
    const book = listedBook(randomBookContent(random));
    const [first, ...others] = book.sheets;
    const linkRow = 60 + below(random, 10);
    if (random() >= 0.5) return { content: bookFrom(book), sheet: first.id, linkRow };
    count('link row');
    const links = Array.from(
        { length: GRID_COLUMNS },
        (_, column): Placed<CellContent> => [linkRow, column, { link: LINK }],
    );
    const cells = [...first.cells.filter(([row]) => row !== linkRow), ...links];
    cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return { content: bookFrom({ ...book, sheets: [{ ...first, cells }, ...others] }), sheet: first.id, linkRow };
}

// The counts the stores keep are those a walk over what they hold gives.
function expectCounts(book: Workbook): void {
    const walked = { slots: 0, runs: 0, bands: 0, extras: 0 };
    for (const [id, part] of book.sheets) {
        for (let column = book.engine.lastColumn(id); column >= 0; column -= 1)
            walked.slots += book.engine.columnLength(id, column);
        const { runs, bands } = part.bands.weight();
        walked.runs += runs;
        walked.bands += bands;
        walked.extras += part.extras.weight();
    }
    const { slots, runs, bands, extras } = book.weight();
    expect({ slots, runs, bands, extras }).toEqual(walked);
}

// Whether the model's cells are over the limit a refusal names: a column's slots reach down to its last value or
// formula, and the formats leave out the looks, so a book over by its looks alone reads as not over.
function isOver(model: Model, refused: RefusalKey): boolean {
    let slots = 0;
    let units = 0;
    for (const { cells } of model.sheets.values()) {
        const lengths = new Map<number, number>();
        for (const [place, content] of cells) {
            units += unitsOf(content);
            if (!reachesEngine(content)) continue;
            const [row, column] = place.split(',').map(Number);
            lengths.set(column, Math.max(lengths.get(column) ?? 0, row + 1));
        }
        for (const length of lengths.values()) slots += length;
    }
    if (refused === 'too-many-cells') return slots > MAX_VALUE_SLOTS;
    return refused === 'too-many-formats' && units * EXTRA_WEIGHT > MAX_STYLE_RUNS;
}

// The model after the op and the op's inverse, or nothing when it is refused: with the model's key, or over a limit,
// which the model does not weigh.
function land(book: Workbook, model: Model, op: Op): { next: Model; inverse: Op[] } | undefined {
    const next = modelAfter(model, { ...model, ops: [op] });
    let inverse: Op[] = [];
    const refused = refusalOf(() => {
        inverse = applyOps(book, [op]);
    });
    if (typeof next === 'string') {
        if (refused === next) return undefined;
        throw new Error(`${op.kind}: the book ${refused ?? 'lands it'}, the model ${next}`);
    }
    if (!refused) return { next, inverse };
    if (!isOver(next, refused)) throw new Error(`${op.kind}: the book ${refused}, the model lands it`);
    count('refused over the limit');
    return undefined;
}

// What blocks of a sheet hold is what the model's cells hold there, and written back after a clear it gives the same
// bytes, as the inverse of the clear does.
function expectBlocks(book: Workbook, model: Model, sheet: string, rects: readonly Rect[], text: string): void {
    const part = book.sheets.get(sheet);
    const held = part && inputOfBlocks(book, sheet, part.extras, rects);
    const read = new Set<string>();
    for (const [[top, left, bottom, right]] of held?.runs ?? []) {
        for (let row = top; row <= bottom; row += 1)
            for (let column = left; column <= right; column += 1) read.add(`${row},${column}`);
    }
    for (const [row, column] of held?.cells ?? []) read.add(`${row},${column}`);
    const expected = [...(model.sheets.get(sheet)?.cells.keys() ?? [])].filter((place) => {
        const [row, column] = place.split(',').map(Number);
        return rects.some((rect) => covers(rect, row, column));
    });
    expect([...read].sort()).toEqual(expected.sort());
    const clear = inputOp(sheet, { runs: rects.map((rect) => [rect, null]) });
    const undo = applyOps(book, [clear]);
    if (held) applyOps(book, [held]);
    expect(bytes(book)).toBe(text);
    applyOps(book, [clear]);
    applyOps(book, undo);
    expect(bytes(book)).toBe(text);
    count('blocks read');
}

// Inputs over many rectangles at once, some down one column, some as wide or as tall as the grid and some under a link
// in every column, among moves and line edits, which read blocks too, and ops of every kind.
describe('engine/book — the law of blocks', () => {
    test.each(seedChunks(16, 1))('ops over disjoint rectangles land and undo as the model says, seed %i', (seed) => {
        const random = randomOf(seed * 7919 + 13);
        const { content, sheet, linkRow } = randomStart(random);
        const book = new Workbook(content);
        let model = modelOf(content);
        let before = bytes(book);
        expectReads(book, model);
        for (let step = 0; step < STEPS; step += 1) {
            const op = random() < 0.5 ? randomBlocksOp(random, sheet, linkRow) : pick(random, OTHERS)(random, model);
            // The appliers and the frame weigh the book between writes: each time its counts must hold. An added sheet
            // is weighed before the book lists it.
            book.over = (more) => {
                if (op.kind !== 'sheet') expectCounts(book);
                return Workbook.prototype.over.call(book, more);
            };
            const landed = land(book, model, op);
            expectCounts(book);
            if (!landed) {
                expect(bytes(book)).toBe(before);
                continue;
            }
            model = landed.next;
            expectReads(book, model);
            const after = bytes(book);
            applyOps(book, landed.inverse);
            expectCounts(book);
            expect(bytes(book)).toBe(before);
            applyOps(book, [op]);
            expect(bytes(book)).toBe(after);
            count(`${op.kind} undone`);
            before = after;
            if (random() < 0.5) expectBlocks(book, model, sheet, randomRects(random, linkRow), after);
        }
    });

    test('the seeds above drew every case', () => {
        const floors: [string, number][] = [
            ['cell', 47],
            ['far cell', 23],
            ['full row', 20],
            ['full column', 15],
            ['one row', 38],
            ['under links', 13],
            ['far columns', 22],
            ['block', 47],
            ['beside the last', 54],
            ['stack of 300', 7],
            ['link row', 5],
            ['cell listed in a run', 7],
            ['refused over the limit', 4],
            ['input undone', 21],
            ['move undone', 3],
            ['lines undone', 4],
            ['reorder undone', 2],
            ['sheet undone', 5],
            ['record undone', 2],
            ['format undone', 2],
            ['blocks read', 18],
        ];
        const short = floors.filter(([what, floor]) => (drawn.get(what) ?? 0) < floor);
        expect(short.map(([what, floor]) => `${what}: ${drawn.get(what) ?? 0} < ${floor}`)).toEqual([]);
    });
});
