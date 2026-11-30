import { describe, expect, test } from 'bun:test';
import { CALC } from '@workspace/formula';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, InputOp } from '@workspace/lib/sheets/ops';
import { applyOps } from '../../../engine/book/apply-ops';
import { Workbook } from '../../../engine/book/workbook';
import { bytes, fold } from './bytes';
import { bookOf, sheetOf } from './room-fixtures';

// The characters of text the formulas of a workbook may hold, and how many cells of the longest text fit in it.
const MOST_TEXT = 2 ** 24;
const FIT = Math.floor(MOST_TEXT / 32_767);
const COPIES = 30_000;

// A1 the longest text a cell holds, to be computed.
const seeded = () => ({ ...bookOf(sheetOf('S', { cells: [[0, 0, { f: '=REPT("x",32767)' }]] })), computed: false });

// The review's text bomb typed as one fill: A2 down, each cell a copy of A1.
const fill: InputOp = { kind: 'input', sheet: 'S', runs: [[[1, 0, COPIES, 0], { f: '=R1C1' }]] };

describe("the computed text a workbook holds is bounded on every reader's path", () => {
    test('a typed fill of thirty thousand copies of the longest text stops at the bound', () => {
        const book = new Workbook(seeded());
        applyOps(book, [fill]);
        const text = bytes(book);
        expect(book.engine.valueOf('S', FIT - 1, 0)).toHaveLength(32_767);
        expect(book.engine.valueOf('S', FIT, 0)).toBe(CALC);
        expect(book.engine.valueOf('S', COPIES, 0)).toBe(CALC);
        expect(text.length).toBeLessThan(MOST_TEXT + 2 ** 20);
    });

    test("the server's fold of a peer's batch writes the same snapshot as the peer's book", () => {
        const peer = new Workbook(seeded());
        applyOps(peer, [fill]);
        const batch: Batch = { g: 1, now: 45_000, seed: 7, ops: [fill] };
        expect(fold(encodeBook(seeded()), [batch])).toBe(bytes(peer));
    });
});
