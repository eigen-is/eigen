import { describe, expect, spyOn, test } from 'bun:test';
import { CALC } from '@workspace/formula';
import { MOST_TEXT } from '@workspace/formula/text';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, CellContent, InputOp, Placed } from '@workspace/lib/sheets/ops';
import type { ListedCell } from '@workspace/lib/test/sheet-runs';
import { sheetAdd } from '@workspace/lib/test/sheet-runs';
import { applyOps } from '../../../engine/book/apply-ops';
import { commutes } from '../../../engine/book/commutes';
import { Workbook } from '../../../engine/book/workbook';
import { inputOp } from '../../book';
import { bytes, decoded, fold } from './bytes';
import { bookOf, refusalOf, sheetOf } from './room-fixtures';

// The longest text a formula computes and the longest a cell is written; how many cells of the first fit the bound.
const COMPUTED = 32_767;
const TYPED = 131_071;
const FIT = Math.floor(MOST_TEXT / COMPUTED);
const COPIES = 30_000;

// A1 the longest computed text, to be computed.
const seeded = () => ({ ...bookOf(sheetOf('S', { cells: [[0, 0, { f: '=REPT("x",32767)' }]] })), computed: false });

// The review's text bomb typed as one fill: A2 down, each cell a copy of A1.
const fill: InputOp = inputOp('S', { runs: [[[1, 0, COPIES, 0], { f: '=R1C1' }]] });

// One input that writes `content` down column A from row 0 for `rows` rows.
const down = (rows: number, content: CellContent): InputOp => inputOp('S', { runs: [[[0, 0, rows - 1, 0], content]] });

// A book of one empty sheet, named so a 3-D reference can name it.
const blank = () => bookOf(sheetOf('S', { fields: { name: 'Sheet1', order: 'a0' } }));

// One input that writes a text into B1.
const one = (text: string): InputOp => ({ kind: 'input', sheet: 'S', cells: [[0, 1, { v: text }]] });

const long = 'x'.repeat(TYPED);
// A formula that keeps the value it was written with: a 3-D reference, as a file computed it.
const kept = { f: '=SUM(Sheet1:Sheet1!R1C1)', v: long };
const typed = { v: long };
// How many cells of the longest typed text fit, and the characters left over.
const TYPED_FIT = Math.floor(MOST_TEXT / TYPED);
const ROOM = MOST_TEXT - TYPED_FIT * TYPED;

describe("the computed text a workbook holds is bounded on every reader's path", () => {
    test('a typed fill of thirty thousand copies of the longest text stops at the bound', () => {
        const book = new Workbook(seeded());
        applyOps(book, [fill]);
        const text = bytes(book);
        expect(book.engine.valueOf('S', FIT - 1, 0)).toHaveLength(COMPUTED);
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

describe('a batch whose value text would take the workbook past the bound is refused whole', () => {
    for (const [name, content] of [
        ['a kept formula', kept],
        ['a typed text', typed],
    ] as const) {
        for (const rows of [2000, COPIES]) {
            test(`a fill of ${name} over ${rows} rows writes nothing`, () => {
                const book = new Workbook(blank());
                const before = bytes(book);
                expect(refusalOf(() => applyOps(book, [down(rows, content)]))).toBe('too-much-text');
                expect(bytes(book)).toBe(before);
            });
        }

        test(`a fill of ${name} that passes the bound only once it has landed is refused too`, () => {
            const book = new Workbook(blank());
            expect(refusalOf(() => applyOps(book, [down(TYPED_FIT + 1, content)]))).toBe('too-much-text');
            expect(book.engine.valueOf('S', 0, 0)).toBeNull();
        });
    }

    test('a fill past twice the bound is refused before the engine is written', () => {
        const book = new Workbook(blank());
        const writes = [spyOn(book.engine, 'setValue'), spyOn(book.engine, 'fillFormula')];
        for (const content of [typed, kept]) {
            expect(refusalOf(() => applyOps(book, [down(2 * TYPED_FIT + 2, content)]))).toBe('too-much-text');
        }
        for (const write of writes) expect(write).not.toHaveBeenCalled();
    });

    test('a fill that takes a book near the bound past twice it is refused before the engine is written', () => {
        const book = new Workbook(blank());
        applyOps(book, [down(TYPED_FIT, typed)]);
        const write = spyOn(book.engine, 'setValue');
        const more: InputOp = { kind: 'input', sheet: 'S', runs: [[[0, 1, TYPED_FIT + 1, 1], typed]] };
        expect(refusalOf(() => applyOps(book, [more]))).toBe('too-much-text');
        expect(write).not.toHaveBeenCalled();
    });

    test('a batch that takes the workbook to the bound exactly lands, and one character more does not', () => {
        const book = new Workbook(blank());
        applyOps(book, [down(TYPED_FIT, kept)]);
        expect(book.engine.isGiven('S', 0, 0)).toBe(true);
        expect(refusalOf(() => applyOps(book, [one('y'.repeat(ROOM + 1))]))).toBe('too-much-text');
        applyOps(book, [one('y'.repeat(ROOM))]);
        expect(book.weight().text).toBe(MOST_TEXT);
    });

    test('text a batch writes over is given back, so a book at the bound takes new text in its place', () => {
        const book = new Workbook(blank());
        applyOps(book, [down(TYPED_FIT, typed)]);
        applyOps(book, [{ kind: 'input', sheet: 'S', cells: [[0, 0, null]] }]);
        applyOps(book, [{ kind: 'input', sheet: 'S', cells: [[0, 1, typed]] }]);
        expect(book.weight().text).toBe(TYPED_FIT * TYPED);
    });

    test('a sheet added with more text than the bound leaves is refused', () => {
        const book = new Workbook(blank());
        applyOps(book, [down(TYPED_FIT, typed)]);
        const cells: Placed<ListedCell>[] = [[0, 0, { v: 'y'.repeat(ROOM + 1) }]];
        const sheet = sheetOf('T', { fields: { name: 'T', order: 'a1' }, cells });
        expect(refusalOf(() => applyOps(book, [sheetAdd([sheet])]))).toBe('too-much-text');
        expect([...book.sheets.keys()]).toEqual(['S']);
    });

    test('late batches whose text may pass the bound do not commute', () => {
        const book = new Workbook(blank());
        applyOps(book, [down(TYPED_FIT, typed)]);
        const late = (text: string): InputOp => ({ kind: 'input', sheet: 'S', cells: [[0, 5, { v: text }]] });
        expect(commutes(book, [late('y'.repeat(ROOM + 1))], [], [])).toBe(false);
        expect(commutes(book, [late('y'.repeat(ROOM))], [], [])).toBe(true);
    });

    test('a snapshot that holds more text than the bound does not load', () => {
        const cells: Placed<ListedCell>[] = Array.from({ length: TYPED_FIT + 1 }, (_, row) => [row, 0, typed]);
        expect(refusalOf(() => new Workbook(bookOf(sheetOf('S', { cells }))))).toBe('too-much-text');
    });
});

describe('whether a batch lands is the same on every reader, whatever it computed', () => {
    // Readers of one history: a tab that computed the fill, a book loaded from its computed snapshot, a peer that
    // has not computed it yet, and the server's fold, which computes after its batches.
    const readers = (): Workbook[] => {
        const tab = new Workbook(seeded());
        applyOps(tab, [fill]);
        const snapshot = bytes(tab);
        const loaded = new Workbook(decoded(snapshot));
        const peer = new Workbook(seeded());
        applyOps(peer, [fill]);
        return [tab, loaded, peer];
    };
    const computed = FIT * COMPUTED;
    // One input that writes `total` characters of typed text down column B: the longest text, then what is left.
    const typedText = (total: number): InputOp => {
        const rows = Math.floor(total / TYPED);
        const left = total % TYPED;
        return {
            kind: 'input',
            sheet: 'S',
            runs: [[[0, 1, rows - 1, 1], typed]],
            ...(left > 0 && { cells: [[rows, 1, { v: 'y'.repeat(left) }]] }),
        };
    };

    for (const [name, total, refused] of [
        ['one character past what the computed text leaves', MOST_TEXT - computed + 1, undefined],
        ['the bound exactly', MOST_TEXT, undefined],
        ['one character past the bound', MOST_TEXT + 1, 'too-much-text'],
    ] as const) {
        test(`typed text up to ${name} lands on all of them, or on none`, () => {
            const op = typedText(total);
            for (const book of readers()) expect(refusalOf(() => applyOps(book, [op]))).toBe(refused);
            const batches: Batch[] = [
                { g: 1, now: 45_000, seed: 7, ops: [fill] },
                { g: 1, now: 45_000, seed: 7, ops: [op] },
            ];
            const folded = decoded(fold(encodeBook(seeded()), batches));
            expect(folded.sheets[0].cells.some(([column]) => column === 1)).toBe(refused === undefined);
        });
    }

    test('the batch weighs the text the host wrote: computed text does not count', () => {
        const [tab, loaded, peer] = readers();
        for (const book of [tab, loaded, peer]) expect(book.weight().text).toBe(0);
    });
});
