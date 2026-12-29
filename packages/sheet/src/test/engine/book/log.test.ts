import { describe, expect, spyOn, test } from 'bun:test';
import { GRID_ROWS } from '@workspace/formula/text';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { MAX_BATCH_JSON, MAX_SHORT_TEXT, MAX_TEXT_LENGTH } from '@workspace/lib/sheets/limits';
import type { Batch, Op, Span } from '@workspace/lib/sheets/ops';
import type { CellLink } from '@workspace/lib/sheets/types';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { countCalls } from '@workspace/lib/test/count-calls';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { applyOps } from '../../../engine/book/apply-ops';
import { loadBook } from '../../../engine/book/load-book';
import { Log } from '../../../engine/book/log';
import type { Workbook } from '../../../engine/book/workbook';
import type { SheetSpec } from '../../book';
import { reader, workbookOf } from '../../book';
import { DrawnCases, seedChunks } from '../../seeds';
import { listRule } from '../../state/factories/validations';
import { below, linesOp, moveOp, randomOf } from './book-fixtures';
import { bytes } from './bytes';
import { scaleRule } from './records-fixtures';

let seed = 0;
// A batch's text as a tab stores it: each with a clock of its own.
function textOf(...ops: Op[]): string {
    seed += 1;
    const batch: Batch = { g: 0, now: 45_000 + seed, seed, ops };
    const text = JSON.stringify(batch);
    if (!readEntry(text)) throw new Error(`no valid batch: ${text.slice(0, 200)}`);
    return text;
}
// The ops of an entry the log made.
const opsOf = (made: string | undefined): Op[] | undefined => made && JSON.parse(made).ops;

const typed = (address: [row: number, column: number], v: string | number, sheet = 'S'): Op => ({
    kind: 'input',
    sheet,
    cells: [[...address, { v }]],
});

// A log over a book, beside the tab's own list of entries: `take` places entries as the tab's log holds them, and
// `press` appends the batch a press made. `fresh` is the book a new load of the snapshot and that list gives.
function tabOf(...specs: SheetSpec[]) {
    const snapshot = encodeBook(workbookOf(...specs).content());
    const book = loadBook(snapshot, []);
    if (typeof book === 'string') throw new Error(book);
    const log = new Log(book, 0);
    const entries: (string | null)[] = [];
    const fresh = (): Workbook => {
        const loaded = loadBook(snapshot, entries.map(readEntry));
        if (typeof loaded === 'string') throw new Error(loaded);
        return loaded;
    };
    return {
        book,
        log,
        entries,
        fresh,
        take: (at: number, own: boolean, ...texts: (string | null)[]) => {
            entries.splice(at, 0, ...texts);
            return log.take(at, texts, own);
        },
        end: (own: boolean, ...ops: Op[]) => {
            const text = textOf(...ops);
            entries.push(text);
            return log.take(entries.length - 1, [text], own);
        },
        // An own edit made while the tab held gesture `join` open.
        joins: (join: number, ...ops: Op[]) => {
            const text = textOf(...ops);
            entries.push(text);
            return log.take(entries.length - 1, [text], true, join);
        },
        press: (redo = false) => {
            seed += 1;
            const taken = log.press(redo, 45_000 + seed, seed);
            if (taken.made !== undefined) entries.push(taken.made);
            return taken;
        },
        // The book reads as a fresh load of the log.
        same: () => expect(bytes(book)).toBe(bytes(fresh())),
        value: (row: number, column: number) => reader(book).sheet('S')?.value(row, column),
        merges: () => [...(reader(book).sheet('S')?.records('merge').keys() ?? [])],
    };
}

// The bounds of the ring and of the stacks: entries, and code units of JSON text.
const RING_BATCHES = 200;
const RING_WEIGHT = 16 * 1024 * 1024;
const STACK_STEPS = 200;
const STACK_WEIGHT = 32 * 1024 * 1024;

const spec: SheetSpec = { id: 'S', cells: { A1: 'old', B1: '=NOW()', C1: '=RAND()' } };

// A sheet of `count` list rules, one a row, each listing what `list` gives its row, and the change of rule `row`
// to one whose list is `options`.
function rulesOf(count: number, list = (_row: number) => ['a', 'b']): SheetSpec {
    const keys = generateNKeysBetween(null, null, count);
    const rules = keys.map((order, row) => [
        `v${row}`,
        { ranges: [[row, 5, row, 5]], order, rule: listRule(list(row)) },
    ]);
    return { id: 'S', records: { validation: Object.fromEntries(rules) } };
}
// As many options as weigh the longest text a cell may hold.
const heavy = (row: number) => Array.from({ length: 512 }, (_, i) => `${row}.${i}`.padEnd(MAX_SHORT_TEXT, 'x'));
const ruleSet = (row: number, options: string[]): Op => ({
    kind: 'record',
    sheet: 'S',
    type: 'validation',
    id: `v${row}`,
    set: { rule: listRule(options) },
});

describe('entries the log gained', () => {
    test('at its end land in order, each with its clock', () => {
        const tab = tabOf(spec);
        expect(tab.end(false, typed([0, 0], 'one'))?.wrote).toHaveLength(2);
        expect(tab.end(true, typed([1, 0], 'two'))?.wrote).toHaveLength(2);
        expect(tab.value(0, 0)).toBe('one');
        tab.same();
    });

    test('a late batch that commutes lands on top, and the clock is the last batch of the log', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'mine'));
        const late = tab.take(0, false, textOf(typed([5, 5], 'theirs')));
        // Only the late batch's own cells are told, and the tab's step stays.
        expect(late?.wrote).toEqual([typed([5, 5], 'theirs'), { kind: 'input', sheet: 'S', cells: [[5, 5, null]] }]);
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.same();
    });

    test('a late batch that writes the same cell is a replay: the log order wins, the whole book is told', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'mine'));
        const late = tab.take(0, false, textOf(typed([0, 0], 'theirs')));
        expect(late?.wrote).toBeNull();
        expect(tab.value(0, 0)).toBe('mine');
        expect(tab.log.steps()).toEqual([0, 0]);
        tab.same();
    });

    test('a replay takes the overtaken batches back newest first', () => {
        const tab = tabOf(spec);
        tab.end(false, typed([0, 0], 'one'));
        tab.end(false, typed([0, 0], 'two'));
        // A late row above: the cell the two wrote holds what it held before them, one row down.
        tab.take(0, false, textOf({ kind: 'lines', sheet: 'S', rows: true, insert: true, spans: [[0, 0]] }));
        expect([tab.value(0, 0), tab.value(1, 0)]).toEqual(['two', 'old']);
        tab.same();
    });

    test('a late batch over one the book refused is a replay, as the refused one may now land', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 1 }, merges: ['A3:B4'] });
        const merge = (id: string, rect: [number, number, number, number]): Op => ({
            kind: 'record',
            sheet: 'S',
            type: 'merge',
            id,
            set: { rect },
            whole: 1,
        });
        const [held] = tab.merges();
        const refused = tab.end(true, merge('n', [3, 1, 4, 2]));
        expect(refused?.refusal).toBe('merge-overlap');
        // The late batch deletes the merge that stood in the way.
        const late = tab.take(0, false, textOf({ kind: 'record', sheet: 'S', type: 'merge', id: held }));
        expect(late?.wrote).toBeNull();
        expect(tab.merges()).toEqual(['n']);
        tab.same();
    });

    test('a replay that leaves no batch landed puts the clock back to the one before the ring', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 1 }, merges: ['A3:B4'] });
        const overlap: Op = {
            kind: 'record',
            sheet: 'S',
            type: 'merge',
            id: 'n',
            set: { rect: [3, 1, 4, 2] },
            whole: 1,
        };
        const sheetGone = typed([0, 0], 2, 'gone');
        // A batch that lands, then a late entry of another generation before it and a replay that refuses it.
        tab.end(false, typed([9, 0], 'x'));
        tab.take(0, false, textOf({ kind: 'sheet', delete: ['S'] }), textOf(overlap), textOf(sheetGone));
        tab.same();
    });

    test('an own batch a replay refuses, having landed before, is told as lost', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 1 } });
        const merge = (id: string, rect: [number, number, number, number]): Op => ({
            kind: 'record',
            sheet: 'S',
            type: 'merge',
            id,
            set: { rect },
            whole: 1,
        });
        expect(tab.end(true, merge('mine', [0, 0, 1, 1]))?.refusal).toBeUndefined();
        const late = tab.take(0, false, textOf(merge('theirs', [1, 1, 2, 2])));
        expect(late?.notice).toBe('edit-lost');
        expect(tab.merges()).toEqual(['theirs']);
        tab.same();
    });

    test('an own batch that does not land leaves the whole book to tell, with the reason when it was refused', () => {
        const tab = tabOf(spec);
        expect(tab.end(true, { kind: 'sheet', delete: ['S'] })).toEqual({ wrote: null, refusal: 'last-sheet' });
        expect(tab.take(1, true, 'no batch')).toEqual({ wrote: null });
        expect(tab.take(2, true, textOf(typed([0, 0], 1)).replace('"g":0', '"g":4'))).toEqual({ wrote: null });
        // A peer's is told by its ops alone, and its refusal is its author's to hear.
        const peers = tab.end(false, { kind: 'sheet', delete: ['S'] });
        expect(peers).toEqual({ wrote: [{ kind: 'sheet', delete: ['S'] }] });
        expect(tab.log.steps()).toEqual([0, 0]);
        tab.same();
    });

    test('entries that are no batch, or of another generation, keep their place and change nothing', () => {
        const tab = tabOf(spec);
        tab.take(0, false, null, 'x', textOf(typed([0, 0], 1)).replace('"g":0', '"g":9'));
        tab.end(false, typed([0, 0], 'two'));
        tab.take(1, false, textOf(typed([0, 0], 'late')));
        expect(tab.value(0, 0)).toBe('two');
        tab.same();
    });
});

describe('the cells that moved under the tab', () => {
    const above = linesOp(true, true, 0, 1);
    const lower = linesOp(true, true, 5, 1);
    const lastRow = typed([GRID_ROWS - 1, 0], 'last');

    test('a batch on top and a press name their line edits in order and whose they are, and a refused one names none', () => {
        const tab = tabOf(spec);
        const landed = [above, lower];
        expect(tab.end(false, above, typed([9, 9], 1), lower)?.moved).toEqual({ takenBack: [], landed, own: false });
        expect(tab.end(false, typed([9, 9], 2))?.moved).toBeUndefined();
        expect(tab.end(true, above)?.moved).toEqual({ takenBack: [], landed: [above], own: true });
        const back = linesOp(true, false, 0, 1);
        expect(tab.press().moved).toEqual({ takenBack: [], landed: [back], own: true });
        expect(tab.press(true).moved).toMatchObject({ takenBack: [], landed: [above], own: true });
        tab.end(true, typed([9, 9], 3));
        expect(tab.press().moved).toBeUndefined();
        tab.end(false, lastRow);
        // The book refuses an insert that would push the last row's value off the grid.
        expect(tab.end(false, above)).toEqual({ wrote: [above] });
    });

    test("a replay is the peer's, and names the edits it took back newest first, then all that landed", () => {
        const tab = tabOf(spec);
        const columns = linesOp(false, false, 2, 1);
        const theirs = linesOp(true, false, 7, 2);
        tab.end(true, above, columns);
        tab.end(false, lower);
        const moved = tab.take(0, false, textOf(theirs))?.moved;
        expect(moved).toEqual({
            takenBack: [lower, columns, above],
            landed: [theirs, above, columns, lower],
            own: false,
        });
        // One object in both lists, by which an address on a line that lands again finds it.
        expect(moved?.takenBack.map((op) => moved.landed.indexOf(op))).toEqual([3, 2, 1]);
        tab.same();
    });

    test('a sort and a cut-paste are named as a line edit is, a sort the worker built and its undo too', () => {
        const tab = tabOf(spec);
        const sort: Op = { kind: 'reorder', sheet: 'S', rect: [0, 0, 2, 0], rows: true, order: [1, 2, 0] };
        const move = moveOp([0, 0, 0, 0], 4, 1);
        const landed = [sort, move];
        expect(tab.end(false, ...landed)?.moved).toEqual({ takenBack: [], landed, own: false });
        expect(tab.log.derive([sort], 45_000, 1).moved).toEqual({ takenBack: [], landed: [sort], own: true });
        const back = { ...sort, order: [2, 0, 1] };
        expect(tab.log.press(false, 45_000, 1).moved).toEqual({ takenBack: [], landed: [back], own: true });
    });

    test('a replay that refuses an edit it took back lands no line for it', () => {
        const tab = tabOf(spec);
        tab.end(true, above);
        const late = tab.take(0, false, textOf(lastRow));
        expect(late?.notice).toBe('edit-lost');
        expect(late?.moved).toEqual({ takenBack: [above], landed: [], own: false });
        tab.same();
    });
});

describe('the ring', () => {
    test(`holds the newest ${RING_BATCHES} entries: a batch before them answers null, one at its start replays`, () => {
        const tab = tabOf(spec);
        for (let at = 0; at <= RING_BATCHES; at += 1) tab.end(false, typed([at, 0], at));
        expect(tab.log.take(0, [textOf(typed([0, 0], 'late'))], false)).toBeNull();
        const inside = tab.take(1, false, textOf(typed([1, 0], 'late')));
        expect(inside?.wrote).toBeNull();
        expect(tab.value(1, 0)).toBe(1);
        tab.same();
    });

    test('an entry past the end of the log answers null too', () => {
        const tab = tabOf(spec);
        expect(tab.log.take(1, [textOf(typed([0, 0], 1))], false)).toBeNull();
    });

    test('keeps the clock of the last batch that left it, for a replay that lands none', () => {
        const tab = tabOf(spec);
        for (let at = 0; at <= RING_BATCHES; at += 1) tab.end(false, typed([at, 0], at));
        // The whole ring is entries that are no batch, then one more that is: the clock is the left batch's.
        for (let at = 0; at < RING_BATCHES; at += 1) tab.take(tab.entries.length, false, null);
        tab.end(false, { kind: 'sheet', delete: ['S'] });
        tab.take(tab.entries.length - 1, false, null);
        tab.same();
    });

    test('takes no clock from a refused batch that leaves it, for a replay that lands none', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 1 }, merges: ['A3:B4'] });
        // Each overlaps the merge, so the book refuses every one.
        const refused = (): Op => ({
            kind: 'record',
            sheet: 'S',
            type: 'merge',
            id: `q${seed}`,
            set: { rect: [2, 0, 2, 0] },
            whole: 1,
        });
        for (let at = 0; at < RING_BATCHES + 2; at += 1) expect(tab.end(false, refused())).not.toBeNull();
        tab.take(2, false, textOf(refused()));
        tab.same();
    });

    test(`holds at most ${RING_WEIGHT / 2 ** 20} MB of entries and inverses`, () => {
        const tab = tabOf(spec);
        const long = 'x'.repeat(MAX_TEXT_LENGTH - 8);
        const fill = (row: number): Op => ({
            kind: 'input',
            sheet: 'S',
            cells: Array.from({ length: 40 }, (_, column) => [row, column, { v: `${column}${long}` }]),
        });
        // Each batch weighs 5 MB, and nearly nothing as an inverse: the ring holds as many as fit, and one more pushes
        // the first out.
        const fit = Math.floor(RING_WEIGHT / JSON.stringify(fill(0)).length);
        for (let row = 1; row <= fit; row += 1) tab.end(false, fill(row));
        expect(tab.take(0, false, textOf(typed([50, 0], 1)))).not.toBeNull();
        tab.end(false, fill(fit + 1));
        expect(tab.log.take(1, [textOf(typed([51, 0], 1))], false)).toBeNull();
    });

    test('weighs an entry anew each time a replay lands it again', () => {
        const tab = tabOf(spec);
        const long = 'x'.repeat(MAX_TEXT_LENGTH - 8);
        const fill: Op = {
            kind: 'input',
            sheet: 'S',
            cells: Array.from({ length: 40 }, (_, column) => [1, column, { v: `${column}${long}` }]),
        };
        // Two batches of 5 MB, the second with an inverse of 5 MB too: three late batches replay both, and the ring
        // still holds all.
        tab.end(false, fill);
        tab.end(false, fill);
        for (let late = 0; late < 3; late += 1)
            expect(tab.take(0, false, textOf(typed([1, 0], late)))?.wrote).toBeNull();
        expect(tab.take(1, false, textOf(typed([52, 0], 1)))).not.toBeNull();
        tab.same();
    });
});

describe('undo and redo', () => {
    test('a step and its redo return the bytes', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 'old', B1: '=A1&"!"' }, looks: [['A1:A2', { bl: 1 }]] });
        const before = bytes(tab.fresh());
        tab.end(true, typed([0, 0], 'new'), { kind: 'format', sheet: 'S', ranges: [[0, 0, 3, 3]], clear: ['bl'] });
        const after = encodeBook(tab.book.content());
        expect(tab.log.steps()).toEqual([1, 0]);
        expect(opsOf(tab.press().made)).toEqual([
            { kind: 'format', sheet: 'S', ranges: [[0, 0, 1, 0]], set: { bl: 1 } },
            typed([0, 0], 'old'),
        ]);
        expect(tab.log.steps()).toEqual([0, 1]);
        // The clock is the press's, so the bytes are compared on the cells.
        const cells = (text: string) => JSON.stringify(JSON.parse(text).sheets);
        expect(cells(bytes(tab.book))).toBe(cells(before));
        tab.same();
        tab.press(true);
        expect(tab.log.steps()).toEqual([1, 0]);
        expect(cells(encodeBook(tab.book.content()))).toBe(cells(after));
        tab.same();
    });

    test('a move that cuts rules, to its sheet and another, and its redo return the bytes; a peer between keeps every reader one book', () => {
        const list = listRule(['a', 'b']);
        const rules: SheetSpec['records'] = {
            validation: { v: { ranges: [[0, 0, 5, 1]], order: 'a0', rule: list } },
            conditionalFormat: {
                c: {
                    type: 'default',
                    conditionName: 'formula',
                    ranges: [[0, 0, 9, 0]],
                    order: 'a0',
                    conditionValue: ['=RC[1]>1'],
                    look: { bg: '#ff0000' },
                },
            },
        };
        const cells = (text: string) => JSON.stringify(JSON.parse(text).sheets);
        for (const toSheet of ['S', 'T']) {
            const tab = tabOf({ id: 'S', cells: { A1: 1, B1: 2 }, records: rules }, { id: 'T' });
            const before = cells(bytes(tab.book));
            tab.end(true, { kind: 'move', sheet: 'S', from: [0, 0, 2, 0], toSheet, toRow: 20, toColumn: 3 });
            const after = cells(bytes(tab.book));
            tab.same();
            tab.press();
            expect(cells(bytes(tab.book))).toBe(before);
            tab.same();
            tab.press(true);
            expect(cells(bytes(tab.book))).toBe(after);
            tab.same();
            // A peer's rule written before the move, arriving late, replays the log: the move takes that rule too.
            const peer = textOf({
                kind: 'record',
                sheet: 'S',
                type: 'validation',
                id: 'p',
                set: { ranges: [[1, 0, 1, 0]], order: 'a1', rule: list },
                whole: 1,
            });
            tab.take(0, false, peer);
            tab.same();
            expect(reader(tab.book).sheet(toSheet)?.records('validation').get('p')?.ranges).toEqual([[21, 3, 21, 3]]);
        }
    });

    test('held presses each build on the one before', () => {
        const tab = tabOf(spec);
        for (const v of ['a', 'b', 'c']) tab.end(true, typed([0, 0], v));
        tab.press();
        tab.press();
        expect(tab.value(0, 0)).toBe('a');
        tab.press(true);
        expect(tab.value(0, 0)).toBe('b');
        expect(tab.log.steps()).toEqual([2, 1]);
        tab.same();
    });

    test('an own edit ends the redo steps', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'a'));
        tab.press();
        tab.end(true, typed([1, 0], 'b'));
        expect(tab.log.steps()).toEqual([1, 0]);
        expect(tab.press(true)).toEqual({ wrote: [] });
    });

    test('a press on a stack that was empty all along is silent, and changes nothing', () => {
        const tab = tabOf(spec);
        expect(tab.press()).toEqual({ wrote: [] });
        expect(tab.press(true)).toEqual({ wrote: [] });
        expect(tab.entries).toEqual([]);
    });

    test("a peer's write between stays: the step goes back only where the cell holds what the edit left", () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'mine'), typed([1, 0], 'mine too'));
        tab.end(false, typed([0, 0], 'theirs'), typed([2, 0], 'theirs too'));
        tab.press();
        expect([tab.value(0, 0), tab.value(1, 0), tab.value(2, 0)]).toEqual(['theirs', null, 'theirs too']);
        tab.same();
        // A step a peer left nothing of uses up its press, and says why, as a stack a peer cut does.
        tab.end(true, typed([4, 0], 'mine'));
        tab.end(false, typed([4, 0], 'theirs'));
        const entries = tab.entries.length;
        expect(tab.press()).toEqual({ wrote: [], notice: 'undo-lost' });
        expect(tab.entries).toHaveLength(entries);
        expect(tab.log.steps()).toEqual([0, 0]);
        tab.end(true, typed([6, 0], 'mine'));
        tab.press();
        tab.end(false, typed([6, 0], 'theirs'));
        expect(tab.press(true)).toEqual({ wrote: [], notice: 'redo-lost' });
    });

    test("a peer's rows shift a step to where its cells went, and drop one whose cells they deleted", () => {
        const tab = tabOf(spec);
        tab.end(true, typed([5, 0], 'deleted'));
        tab.end(true, typed([9, 0], 'moved'));
        tab.end(false, linesOp(true, false, 4, 3));
        expect(tab.value(6, 0)).toBe('moved');
        // The newest step went with its cell, and the one below is gone.
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.press();
        expect(tab.value(6, 0)).toBeNull();
        tab.same();
        expect(tab.press().notice).toBe('undo-lost');
    });

    test("any peer's batch ends the steps that renumber places, the newest and all below, on both stacks", () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'below'));
        tab.end(true, linesOp(true, true, 0, 1));
        tab.end(true, typed([7, 0], 'above'));
        tab.end(true, typed([8, 0], 'redo me'));
        tab.press();
        expect(tab.log.steps()).toEqual([3, 1]);
        tab.end(false, typed([20, 20], 'peer'));
        expect(tab.log.steps()).toEqual([1, 1]);
        tab.press();
        // The stack is empty because a peer cut it, and says so until the tab's next own edit.
        expect(tab.press().notice).toBe('undo-lost');
        tab.press(true);
        tab.press(true);
        expect(tab.press(true).notice).toBeUndefined();
        tab.end(true, typed([9, 0], 'mine'));
        for (let step = 0; step < 3; step += 1) tab.press();
        expect(tab.log.steps()).toEqual([0, 3]);
        expect(tab.press().notice).toBeUndefined();
        tab.same();
    });

    test("of two structural steps a peer's batch ends the newer one and every step below it", () => {
        const tab = tabOf(spec);
        tab.end(true, linesOp(true, true, 0, 1));
        tab.end(true, typed([7, 0], 'a'));
        tab.end(true, linesOp(true, true, 0, 1));
        tab.end(true, typed([8, 0], 'b'));
        tab.end(false, typed([20, 20], 'peer'));
        expect(tab.log.steps()).toEqual([1, 0]);
    });

    test('a structural step alone goes back whole while no peer wrote', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 'old', B1: '=A1&"!"' } });
        const before = bytes(tab.fresh());
        tab.end(true, linesOp(true, true, 0, 2));
        expect(tab.value(2, 0)).toBe('old');
        tab.press();
        expect(tab.value(0, 0)).toBe('old');
        const cells = (text: string) => JSON.stringify(JSON.parse(text).sheets);
        expect(cells(bytes(tab.book))).toBe(cells(before));
        tab.same();
    });

    test('a replay empties both stacks, and the next press on each says a peer did', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'a'));
        tab.end(true, typed([1, 0], 'b'));
        tab.press();
        tab.take(0, false, textOf(typed([0, 0], 'late')));
        expect(tab.log.steps()).toEqual([0, 0]);
        expect(tab.press().notice).toBe('undo-lost');
        expect(tab.press(true).notice).toBe('redo-lost');
    });

    test('a step the book refuses is told with the reason and is gone', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 1 }, merges: ['A3:B4'] });
        const [held] = tab.merges();
        tab.end(true, { kind: 'record', sheet: 'S', type: 'merge', id: held });
        // A peer's merge now stands where the step would put the old one back.
        tab.end(false, { kind: 'record', sheet: 'S', type: 'merge', id: 'p', set: { rect: [3, 1, 4, 2] }, whole: 1 });
        const entries = tab.entries.length;
        const refused = tab.press();
        expect(refused.refusal).toBe('merge-overlap');
        expect(refused.made).toBeUndefined();
        expect(tab.entries).toHaveLength(entries);
        expect(tab.log.steps()).toEqual([0, 0]);
        tab.same();
    });

    test('a refused step leaves no entry in the ring: a late batch after it replays the log as it is', () => {
        const tab = tabOf({ id: 'S', cells: { A1: 1 }, merges: ['A3:B4'] });
        const [held] = tab.merges();
        tab.end(true, { kind: 'record', sheet: 'S', type: 'merge', id: held });
        tab.end(false, { kind: 'record', sheet: 'S', type: 'merge', id: 'p', set: { rect: [3, 1, 4, 2] }, whole: 1 });
        expect(tab.press().refusal).toBe('merge-overlap');
        tab.end(false, { kind: 'record', sheet: 'S', type: 'merge', id: 'p' });
        tab.end(true, typed([7, 0], 'mine'));
        tab.take(tab.entries.length - 1, false, textOf(typed([8, 8], 'late')));
        expect(tab.value(7, 0)).toBe('mine');
        tab.same();
    });

    test("a peer's rows shift the limits of a scale a step puts back", () => {
        const scale = (high: string) => scaleRule([[0, 0, 2, 0]], { number: '=R2C6' }, { number: high });
        const tab = tabOf({ id: 'S', records: { conditionalFormat: { r: scale('=[T]!R4C2') } } }, { id: 'T' });
        const held = () => tab.book.records.records('S', 'conditionalFormat').get('r');
        tab.end(true, {
            kind: 'record',
            sheet: 'S',
            type: 'conditionalFormat',
            id: 'r',
            set: scale('=R9C9'),
            whole: 1,
        });
        tab.end(false, { kind: 'lines', sheet: 'T', rows: true, insert: true, spans: [[0, 1]] });
        tab.press();
        expect(held()).toEqual(scale('=[T]!R6C2'));
        tab.same();
    });

    test("a peer's rows shift what a step wrote too: a peer's write at the shifted cell stays, one at the old place does not cut it", () => {
        const shifted = tabOf(spec);
        shifted.end(true, typed([9, 0], 'mine'));
        shifted.end(false, linesOp(true, true, 0, 3));
        shifted.end(false, typed([12, 0], 'peer'));
        shifted.press();
        expect(shifted.value(12, 0)).toBe('peer');
        shifted.same();
        const old = tabOf(spec);
        old.end(true, typed([9, 0], 'mine'));
        old.end(false, linesOp(true, true, 0, 3));
        old.end(false, typed([9, 0], 'peer'));
        old.press();
        expect([old.value(9, 0), old.value(12, 0)]).toEqual(['peer', null]);
        old.same();
    });

    test("a link a step set follows a peer's rows above its cells, and the press and its redo still take it", () => {
        const tab = tabOf(spec);
        const link = (top: number): CellLink => ({ type: 'range', ref: { sheet: 'S', rect: [top, 0, top + 2, 0] } });
        const linkAt = () => tab.book.sheets.get('S')?.extras.at(0, 3)?.link;
        tab.end(true, { kind: 'format', sheet: 'S', ranges: [[0, 3, 0, 3]], set: { link: link(4) } });
        tab.end(false, linesOp(true, true, 1, 2));
        expect(linkAt()).toEqual(link(6));
        expect(tab.press().notice).toBeUndefined();
        expect(linkAt()).toBeUndefined();
        tab.same();
        tab.press(true);
        expect(linkAt()).toEqual(link(6));
        tab.same();
    });

    test(`keeps the newest ${STACK_STEPS} steps`, () => {
        const tab = tabOf(spec);
        for (let at = 0; at < STACK_STEPS + 5; at += 1) tab.end(true, typed([at, 0], at));
        expect(tab.log.steps()).toEqual([STACK_STEPS, 0]);
        tab.press();
        tab.press();
        expect(tab.log.steps()).toEqual([STACK_STEPS - 2, 2]);
        // The oldest steps left: the last one still there is the sixth edit.
        for (let at = 0; at < STACK_STEPS - 2; at += 1) tab.press();
        expect([tab.value(4, 0), tab.value(5, 0)]).toEqual([4, null]);
    });
});

describe('an edit the worker built for the tab', () => {
    const derive = (tab: ReturnType<typeof tabOf>, ...ops: Op[]) => {
        seed += 1;
        const taken = tab.log.derive(ops, 45_000 + seed, seed);
        if (taken.made !== undefined) tab.entries.push(taken.made);
        return taken;
    };

    test('is the newest undo step and ends the redo steps, as an own edit does', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'mine'));
        tab.press();
        expect(tab.log.steps()).toEqual([0, 1]);
        expect(opsOf(derive(tab, typed([1, 0], 'built')).made)).toEqual([typed([1, 0], 'built')]);
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.same();
    });

    test(`leaves the ring past its bound as a press does: a batch before the newest ${RING_BATCHES} answers null`, () => {
        const tab = tabOf(spec);
        for (let at = 0; at <= RING_BATCHES; at += 1) derive(tab, typed([at, 0], at));
        expect(tab.log.take(0, [textOf(typed([0, 1], 'late'))], false)).toBeNull();
        tab.same();
    });
});

describe('the undo law', () => {
    const drawn = new DrawnCases();
    // Wide enough to hold every row a session's inserts push down.
    const ROWS = 120;
    const COLUMNS = 3;

    // Of the values in `live`, those the book holds, by where they stand.
    const held = (tab: ReturnType<typeof tabOf>, live: ReadonlySet<string>) => {
        const found = new Map<string, [number, number]>();
        for (let row = 0; row < ROWS; row += 1) {
            for (let column = 0; column < COLUMNS; column += 1) {
                const v = tab.value(row, column);
                if (typeof v === 'string' && live.has(v)) found.set(v, [row, column]);
            }
        }
        return found;
    };

    test.each(seedChunks(75, 25))(
        'after every press each cell a peer wrote stays as the peer left it, gestures held or not, seeds %i to %i',
        (first, last) => {
            for (let run = first; run <= last; run += 1) {
                const random = randomOf(run);
                const tab = tabOf({ id: 'S', cells: { A1: 'old', A3: 'old', B5: 'old' } });
                // The values peers wrote, each once, that no edit or press of the tab has written over or removed since.
                let live = new Set<string>();
                // Some own edits are made in a held gesture, which a new one now and then replaces.
                let gesture = 0;
                // The value the tab typed last, and where.
                let own: { v: string; row: number } | undefined;
                for (let move = 0; move < 40; move += 1) {
                    const roll = random();
                    const cell: [number, number] = [below(random, 8), below(random, COLUMNS)];
                    const lines = () => linesOp(true, random() < 0.5, below(random, 8), 1 + below(random, 2));
                    if (random() < 0.2) gesture += 1;
                    if (roll < 0.7) {
                        if (roll < 0.3) own = { v: `o${run}.${move}`, row: cell[0] };
                        if (roll < 0.15) {
                            tab.joins(gesture, typed(cell, `o${run}.${move}`));
                            drawn.count('own cell in a gesture');
                        } else if (roll < 0.3) {
                            tab.end(true, typed(cell, `o${run}.${move}`));
                            drawn.count('own cell');
                        } else if (roll < 0.35) {
                            tab.end(true, lines());
                            drawn.count('own lines');
                        } else if (roll < 0.6) {
                            // Now and then over the tab's last value, which lines may have moved.
                            const over = own && random() < 0.3 ? held(tab, new Set([own.v])).get(own.v) : undefined;
                            if (over) drawn.count(over[0] === own?.row ? 'peer over own' : 'peer over own that moved');
                            tab.end(false, typed(over ?? cell, `p${run}.${move}`));
                            live.add(`p${run}.${move}`);
                            drawn.count('peer cell');
                        } else {
                            tab.end(false, lines());
                            drawn.count('peer lines');
                        }
                        live = new Set(held(tab, live).keys());
                        continue;
                    }
                    const before = held(tab, live);
                    const redo = random() < 0.4;
                    const { made, notice } = tab.press(redo);
                    const after = held(tab, live);
                    // A step that renumbers places moves the cells below it, and only a structural step does.
                    const moves = made !== undefined && JSON.parse(made).ops.some((op: Op) => op.kind === 'lines');
                    const press = redo ? 'redo' : 'undo';
                    if (made === undefined) drawn.count(notice ?? `${press} of nothing`);
                    else drawn.count(`${press} ${moves ? 'of lines' : 'of cells'}`);
                    for (const [v, place] of before) {
                        if (made !== undefined)
                            drawn.count(`peer value past a press ${moves ? 'of lines' : 'of cells'}`);
                        if (moves) expect(after.has(v)).toBe(true);
                        else expect([v, after.get(v)]).toEqual([v, place]);
                    }
                    // A value the press put back is the tab's write now.
                    live = new Set(before.keys());
                }
                tab.same();
            }
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            'own cell in a gesture': 230,
            'own cell': 213,
            'own lines': 70,
            'peer cell': 391,
            'peer lines': 146,
            'peer over own that moved': 7,
            'peer over own': 58,
            'peer value past a press of cells': 754,
            'peer value past a press of lines': 63,
            'redo of cells': 32,
            'redo of lines': 3,
            'redo of nothing': 132,
            'redo-lost': 1,
            'undo of cells': 175,
            'undo of lines': 16,
            'undo of nothing': 34,
            'undo-lost': 54,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});

describe('the falsifier of the design', () => {
    // Messages queued behind a busy worker with no hold on the tab: X typed, a press, then Y typed at index 1.
    test('A: a retype in the cell an undo restores is overtaken by the undo, and every reader agrees', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'typo'));
        const made = tab.log.press(false, 45_900, 9).made ?? '';
        const retype = tab.take(1, true, textOf(typed([0, 0], 'right')));
        tab.entries.push(made);
        expect(retype?.wrote).toBeNull();
        expect(tab.value(0, 0)).toBe('old');
        expect(tab.log.steps()).toEqual([0, 0]);
        tab.same();
    });

    test('B: a retype in another cell lands on top, is the newest undo step and ends the redo steps', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'typo'));
        const made = tab.log.press(false, 45_900, 9).made ?? '';
        const retype = tab.take(1, true, textOf(typed([5, 0], 'right')));
        tab.entries.push(made);
        expect(retype?.wrote).toHaveLength(2);
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.same();
        tab.press();
        expect([tab.value(0, 0), tab.value(5, 0)]).toEqual(['old', null]);
        tab.same();
    });
});

// A sheet with a picture to drag.
const box = { index: 'a0', x: 0, y: 0, width: 100, height: 50, mediaName: 'a.png' };
const pictured: SheetSpec = { id: 'S', cells: { A1: 'old' }, merges: ['E1:F2'], records: { image: { i1: box } } };
// The clock is the last press's, so the bytes are compared on the sheets.
const sheets = (text: string) => JSON.stringify(JSON.parse(text).sheets);

describe('a held gesture', () => {
    const moved = (x: number, y = 0, id = 'i1'): Op => ({
        kind: 'record',
        sheet: 'S',
        type: 'image',
        id,
        set: { x, y },
    });
    const image = (tab: ReturnType<typeof tabOf>, id = 'i1') => reader(tab.book).sheet('S')?.records('image').get(id);

    test('its writes are one undo step and one redo step, which return the bytes before and after it', () => {
        const tab = tabOf(pictured);
        const before = bytes(tab.fresh());
        for (let x = 1; x <= 30; x += 1) tab.joins(1, moved(x * 10, x));
        const after = bytes(tab.fresh());
        expect(tab.log.steps()).toEqual([1, 0]);
        const undone = tab.press();
        expect(sheets(bytes(tab.book))).toBe(sheets(before));
        tab.same();
        expect(tab.log.steps()).toEqual([0, 1]);
        tab.press(true);
        expect(sheets(bytes(tab.book))).toBe(sheets(after));
        tab.same();
        expect(tab.log.steps()).toEqual([1, 0]);
        // A field set again and again goes back once, to the value it had first.
        expect(JSON.parse(undone.made ?? '{}').ops).toEqual([
            { kind: 'record', sheet: 'S', type: 'image', id: 'i1', set: { x: 0, y: 0 } },
        ]);
    });

    test('of 300 writes to one field goes back as one write does', () => {
        const once = tabOf(pictured);
        once.joins(1, moved(3000));
        const many = tabOf(pictured);
        for (let x = 1; x <= 300; x += 1) many.joins(1, moved(x * 10));
        const made = (tab: ReturnType<typeof tabOf>) => JSON.parse(tab.press().made ?? '{}').ops;
        expect(made(many)).toEqual(made(once));
        expect(image(many)?.x).toBe(0);
    });

    test('its first write is a step of its own, and a write after its release is too', () => {
        const tab = tabOf(pictured);
        tab.end(true, typed([0, 0], 'before'));
        tab.joins(1, moved(10));
        tab.joins(1, moved(20));
        tab.end(true, moved(30));
        expect(tab.log.steps()).toEqual([3, 0]);
        tab.press();
        expect(image(tab)?.x).toBe(20);
        tab.press();
        expect([image(tab)?.x, tab.value(0, 0)]).toEqual([0, 'before']);
    });

    test('a write of another gesture starts a step of its own', () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        tab.joins(2, moved(20));
        tab.joins(2, moved(30));
        expect(tab.log.steps()).toEqual([2, 0]);
        tab.press();
        expect(image(tab)?.x).toBe(10);
    });

    test('an own write that changes nothing, of the gesture or not, keeps the join', () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        tab.joins(1, moved(10));
        tab.end(true, moved(10));
        tab.end(true, { kind: 'input', sheet: 'S', runs: [[[5, 5, 9, 9], null]] });
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([1, 0]);
    });

    // A step that makes or deletes a record goes back whole or not at all, so a field change joined to it would no
    // longer go back field by field once a peer changed the record.
    test('only writes that change fields of records join: a delete, a make or a cell is a step of its own and ends the join', () => {
        const tab = tabOf(pictured);
        const before = sheets(bytes(tab.fresh()));
        tab.joins(1, { kind: 'record', sheet: 'S', type: 'image', id: 'i1', set: { x: 13, angle: 26 } });
        tab.joins(1, { kind: 'record', sheet: 'S', type: 'image', id: 'i1' });
        tab.joins(1, { kind: 'record', sheet: 'S', type: 'image', id: 'i2', set: { ...box, index: 'a1' }, whole: 1 });
        tab.joins(1, moved(20, 0, 'i2'));
        tab.joins(1, moved(30, 0, 'i2'));
        tab.joins(1, typed([3, 0], 'beside'));
        tab.joins(1, moved(40, 0, 'i2'));
        expect(tab.log.steps()).toEqual([6, 0]);
        tab.press();
        tab.press();
        expect([image(tab, 'i2')?.x, tab.value(3, 0)]).toEqual([30, null]);
        tab.press();
        expect(image(tab, 'i2')?.x).toBe(0);
        tab.press();
        expect(image(tab, 'i2')).toBeUndefined();
        tab.press();
        expect(image(tab)).toEqual({ ...box, x: 13, angle: 26 });
        tab.press();
        expect(sheets(bytes(tab.book))).toBe(before);
        tab.same();
    });

    test('a make of the record it changes goes back alone, to the fields the gesture left', () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        tab.joins(1, { kind: 'record', sheet: 'S', type: 'image', id: 'i1', set: { ...box, x: 50 }, whole: 1 });
        tab.joins(1, moved(60));
        expect(tab.log.steps()).toEqual([3, 0]);
        tab.press();
        tab.press();
        expect(image(tab)).toEqual({ ...box, x: 10 });
        tab.same();
    });

    test("its joined step is no step that renumbers places, so a peer's batch leaves it", () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        tab.joins(1, moved(20));
        tab.end(false, typed([5, 0], 'peer'));
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.press();
        expect([image(tab)?.x, tab.value(5, 0)]).toEqual([0, 'peer']);
        tab.same();
    });

    // A peer's batch between: the joined inverse would put back what the gesture found, over the peer's write.
    test("a peer's batch between two of its writes ends the join, and the peer's write survives the undo", () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        tab.end(false, moved(10, 99));
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([2, 0]);
        tab.press();
        expect([image(tab)?.x, image(tab)?.y]).toEqual([10, 99]);
        tab.press();
        expect([image(tab)?.x, image(tab)?.y]).toEqual([0, 99]);
        tab.same();
    });

    test('a press between two of its writes ends the join', () => {
        const tab = tabOf(pictured);
        tab.end(true, typed([0, 3], 'older'));
        tab.joins(1, moved(10));
        tab.joins(1, moved(20));
        tab.press();
        tab.joins(1, moved(30));
        tab.joins(1, moved(40));
        expect(tab.log.steps()).toEqual([2, 0]);
        tab.press();
        expect([image(tab)?.x, tab.value(0, 3)]).toEqual([0, 'older']);
        tab.same();
    });

    test('a press that drops its joined step as too large to send ends the join, so the next write joins no older step', () => {
        const tab = tabOf(rulesOf(130, heavy));
        tab.end(true, typed([0, 3], 'older'));
        // Each write's inverse names one long list; the joined step's names them all.
        for (let row = 0; row < 130; row += 1) tab.joins(1, ruleSet(row, ['c', 'd']));
        expect(tab.press().notice).toBe('step-too-large');
        tab.joins(1, ruleSet(0, ['e', 'f']));
        expect(tab.log.steps()).toEqual([2, 0]);
    });

    test('its clears of cells are a step each, so no two of them make a step too large to send', () => {
        const long = 'x'.repeat(MAX_TEXT_LENGTH - 8);
        const cells = Object.fromEntries(Array.from({ length: 130 }, (_, row) => [`A${row + 1}`, `${row}${long}`]));
        const tab = tabOf({ ...pictured, cells });
        // Each half's inverse is within the batch bound; the two together are not.
        tab.joins(1, { kind: 'input', sheet: 'S', runs: [[[0, 0, 64, 0], null]] });
        tab.joins(1, { kind: 'input', sheet: 'S', runs: [[[65, 0, 129, 0], null]] });
        expect(tab.log.steps()).toEqual([2, 0]);
        expect(tab.press().notice).toBeUndefined();
        expect(tab.press().notice).toBeUndefined();
        tab.same();
    });

    test('an edit the worker built between two of its writes ends the join', () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        seed += 1;
        const built = tab.log.derive([typed([1, 0], 'built')], 45_000 + seed, seed);
        if (built.made !== undefined) tab.entries.push(built.made);
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([3, 0]);
        tab.press();
        expect([image(tab)?.x, tab.value(1, 0)]).toEqual([10, 'built']);
        tab.same();
    });

    test('an own write the book refuses between two of its writes ends the join', () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        const overlap: Op = {
            kind: 'record',
            sheet: 'S',
            type: 'merge',
            id: 'm9',
            set: { rect: [0, 4, 0, 4] },
            whole: 1,
        };
        expect(tab.joins(1, overlap)?.refusal).toBe('merge-overlap');
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([2, 0]);
        tab.press();
        expect(image(tab)?.x).toBe(10);
        tab.same();
    });

    test('two records it moves together each go back to where they were', () => {
        const tab = tabOf({ ...pictured, records: { image: { i1: box, i2: { ...box, index: 'a1', x: 500 } } } });
        const both = (x: number): Op[] => [moved(x), moved(x + 500, 0, 'i2')];
        for (let x = 1; x <= 3; x += 1) tab.joins(1, ...both(x * 10));
        tab.press();
        const images = reader(tab.book).sheet('S')?.records('image');
        expect([images?.get('i1')?.x, images?.get('i2')?.x]).toEqual([0, 500]);
        tab.same();
    });

    test('an own edit too large to undo between two of its writes ends the join', () => {
        const long = 'x'.repeat(MAX_TEXT_LENGTH - 8);
        const cells = Object.fromEntries(Array.from({ length: 130 }, (_, row) => [`A${row + 1}`, `${row}${long}`]));
        const tab = tabOf({ ...pictured, cells });
        tab.joins(1, moved(10));
        expect(tab.joins(1, { kind: 'input', sheet: 'S', runs: [[[0, 0, 129, 0], null]] })?.notice).toBe('no-undo');
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([2, 0]);
    });

    test("a peer's entry that is no batch ends the join too", () => {
        const tab = tabOf(pictured);
        tab.joins(1, moved(10));
        tab.take(tab.entries.length, false, null);
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([2, 0]);
    });

    test('ends the redo steps at its first write', () => {
        const tab = tabOf(pictured);
        tab.end(true, typed([0, 0], 'mine'));
        tab.press();
        tab.joins(1, moved(10));
        tab.joins(1, moved(20));
        expect(tab.log.steps()).toEqual([1, 0]);
    });
});

describe('the law of a held gesture', () => {
    const drawn = new DrawnCases();
    // Each mix of a gesture's writes, from changes of fields alone to deletes, makes and cells among them.
    const mixes = ['', 'n', 'd', 'm', 'c', 'dm', 'ndmc'].flatMap((kinds) =>
        seedChunks(100, 100).map(([first, last]) => [kinds, first, last] as const),
    );
    const twin: SheetSpec = { ...pictured, records: { image: { i1: box, i2: { ...box, index: 'a1', angle: 15 } } } };

    // Whether the presses after the writes return the sheets before them, and how many steps the writes made.
    const play = (writes: readonly Op[][], join: boolean) => {
        const tab = tabOf(twin);
        const before = sheets(bytes(tab.fresh()));
        for (const ops of writes) {
            if (join) tab.joins(1, ...ops);
            else tab.end(true, ...ops);
        }
        const [steps] = tab.log.steps();
        for (let press = 0; press < steps; press += 1) tab.press();
        return { back: sheets(bytes(tab.book)) === before, steps };
    };

    test.each(mixes)(
        'its presses return the sheets before it whenever a step a write does, of writes of the kinds "%s", seeds %i to %i',
        (kinds, first, last) => {
            const failed: number[] = [];
            for (let run = first; run <= last; run += 1) {
                const random = randomOf(run);
                const writes = Array.from({ length: 2 + below(random, 5) }, (_, write) =>
                    Array.from({ length: 1 + below(random, 2) }, (): Op => {
                        const id = random() < 0.5 ? 'i1' : 'i2';
                        const roll = random();
                        if (kinds.includes('d') && roll < 0.08) {
                            drawn.count('delete');
                            return { kind: 'record', sheet: 'S', type: 'image', id };
                        }
                        if (kinds.includes('m') && roll < 0.16) {
                            drawn.count('make');
                            const set = { ...box, x: below(random, 50) };
                            return { kind: 'record', sheet: 'S', type: 'image', id, set, whole: 1 };
                        }
                        if (kinds.includes('c') && roll < 0.22) {
                            drawn.count('cell');
                            return typed([below(random, 2), below(random, 2)], `w${write}`);
                        }
                        const set: Record<string, number | null> = { x: below(random, 90) };
                        if (random() < 0.5) set.y = below(random, 90);
                        if (random() < 0.5)
                            set.angle = kinds.includes('n') && random() < 0.4 ? null : below(random, 90);
                        drawn.count(set.angle === null ? 'field cleared' : 'fields');
                        return { kind: 'record', sheet: 'S', type: 'image', id, set };
                    }),
                );
                const alone = play(writes, false);
                if (!alone.back) {
                    drawn.count(`not back alone "${kinds}"`);
                    continue;
                }
                const held = play(writes, true);
                drawn.count(`held to it "${kinds}"`);
                if (held.steps === 1) drawn.count('joined whole');
                else if (held.steps < alone.steps) drawn.count('joined in part');
                if (!held.back) failed.push(run);
            }
            expect(failed).toEqual([]);
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            cell: 88,
            delete: 72,
            'field cleared': 118,
            fields: 1690,
            'held to it ""': 50,
            'held to it "c"': 50,
            'held to it "d"': 47,
            'held to it "dm"': 48,
            'held to it "m"': 50,
            'held to it "n"': 50,
            'held to it "ndmc"': 47,
            'joined in part': 99,
            'joined whole': 191,
            make: 103,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});

describe('the weights', () => {
    const long = 'x'.repeat(MAX_TEXT_LENGTH - 8);
    // A column of long texts, each its own: 130 of them pass the batch bound.
    const texts = (count: number): SheetSpec => ({
        id: 'S',
        cells: Object.fromEntries(Array.from({ length: count }, (_, row) => [`A${row + 1}`, `${row}${long}`])),
    });

    test('an edit whose inverse is past the batch bound is done without a step, and told', () => {
        const tab = tabOf(texts(130));
        const done = tab.end(true, { kind: 'input', sheet: 'S', runs: [[[0, 0, 129, 0], null]] });
        expect(done?.notice).toBe('no-undo');
        expect(tab.value(0, 0)).toBeNull();
        expect(tab.log.steps()).toEqual([0, 0]);
    });

    test("an own delete too large to undo still moves the older steps, as a peer's would", () => {
        const tab = tabOf(texts(130));
        tab.end(true, typed([200, 1], 'older'));
        expect(tab.end(true, linesOp(true, false, 0, 130))?.notice).toBe('no-undo');
        expect(tab.value(70, 1)).toBe('older');
        tab.press();
        expect(tab.value(70, 1)).toBeNull();
        tab.same();
    });

    test('a step whose batch text is past the bound is dropped unapplied, and told', () => {
        // The inverse alone is ten characters within the bound; the batch around it is not.
        const wide: Op = { kind: 'input', sheet: 'S', runs: [[[0, 0, 126, 1], null]] };
        const withB1 = (length: number): SheetSpec => ({
            id: 'S',
            cells: { ...texts(127).cells, B1: 'y'.repeat(length) },
        });
        const room = MAX_BATCH_JSON - 10 - JSON.stringify(applyOps(workbookOf(withB1(1)), [wide])).length;
        expect(room).toBeGreaterThan(0);
        const tab = tabOf(withB1(1 + room));
        expect(tab.end(true, wide)?.notice).toBeUndefined();
        expect(tab.log.steps()).toEqual([1, 0]);
        const entries = tab.entries.length;
        expect(tab.press()).toEqual({ wrote: [], notice: 'step-too-large' });
        expect(tab.value(0, 0)).toBeNull();
        expect(tab.entries).toHaveLength(entries);
        expect(tab.log.steps()).toEqual([0, 0]);
        tab.same();
    });

    test(`the stacks hold at most ${STACK_WEIGHT / 2 ** 20} MB: the oldest steps leave first`, () => {
        const tab = tabOf({ id: 'S' });
        const fill = (row: number): Op => ({
            kind: 'input',
            sheet: 'S',
            cells: Array.from({ length: 100 }, (_, column) => [row, column, { v: `${column}${long}` }]),
        });
        // Each edit weighs 12.5 MB as written: the stacks hold as many as fit, and one more pushes the first out.
        const fit = Math.floor(STACK_WEIGHT / JSON.stringify(fill(0)).length);
        for (let row = 0; row <= fit; row += 1) tab.end(true, fill(row));
        expect(tab.log.steps()).toEqual([fit, 0]);
    });

    test("a held gesture's step weighs what its joined text is, so it pushes the oldest steps out as it grows", () => {
        const tab = tabOf(rulesOf(62));
        const fill = (row: number): Op => ({
            kind: 'input',
            sheet: 'S',
            cells: Array.from({ length: 100 }, (_, column) => [row, column, { v: `${column}${long}` }]),
        });
        const fit = Math.floor(STACK_WEIGHT / JSON.stringify(fill(0)).length);
        for (let row = 0; row < fit; row += 1) tab.end(true, fill(row));
        // Each write weighs one long text, and the gesture's step all of them: more than the room the fills left.
        for (let row = 0; row < 62; row += 1) tab.joins(1, ruleSet(row, heavy(row)));
        expect(tab.log.steps()).toEqual([fit, 0]);
        const last = () => reader(tab.book).sheet('S')?.records('validation').get('v61')?.rule;
        expect(last()).toEqual(listRule(heavy(61)));
        tab.press();
        expect(last()).toEqual(listRule(['a', 'b']));
    });

    test('a step a press took and the redo steps an edit ended weigh nothing more', () => {
        const tab = tabOf({ id: 'S' });
        const fill = (row: number): Op => ({
            kind: 'input',
            sheet: 'S',
            cells: Array.from({ length: 100 }, (_, column) => [row, column, { v: `${column}${long}` }]),
        });
        const fit = Math.floor(STACK_WEIGHT / JSON.stringify(fill(0)).length);
        for (let row = 0; row < fit; row += 1) tab.end(true, fill(row));
        for (let row = 0; row < fit; row += 1) tab.press();
        expect(tab.log.steps()).toEqual([0, fit]);
        tab.end(true, typed([500, 0], 'small'));
        for (let row = 0; row < fit; row += 1) tab.end(true, fill(row));
        expect(tab.log.steps()).toEqual([fit + 1, 0]);
    });

    test("the steps a peer's lines or a replay took off weigh nothing more", () => {
        const tab = tabOf({ id: 'S' });
        const fill = (row: number): Op => ({
            kind: 'input',
            sheet: 'S',
            cells: Array.from({ length: 100 }, (_, column) => [row, column, { v: `${column}${long}` }]),
        });
        const fit = Math.floor(STACK_WEIGHT / JSON.stringify(fill(0)).length);
        for (let row = 0; row < fit; row += 1) tab.end(true, fill(row));
        tab.end(false, linesOp(true, false, 0, fit));
        expect(tab.log.steps()).toEqual([0, 0]);
        for (let row = 0; row < fit; row += 1) tab.end(true, fill(row));
        expect(tab.log.steps()).toEqual([fit, 0]);
        // A late batch in the newest edit's cell.
        tab.take(tab.entries.length - 1, false, textOf(typed([fit - 1, 0], 'late')));
        expect(tab.log.steps()).toEqual([0, 0]);
        // Into empty rows, so each step weighs what it did before.
        for (let row = fit; row < 2 * fit; row += 1) tab.end(true, fill(row));
        expect(tab.log.steps()).toEqual([fit, 0]);
    });
    // One own format step down each of `count` columns, over every row a span below cuts.
    const formatted = (count: number) => {
        const tab = tabOf({ id: 'S' });
        for (let column = 0; column < count; column += 1) {
            tab.end(true, { kind: 'format', sheet: 'S', ranges: [[0, column, 399_999, column]], set: { bl: 1 } });
        }
        return tab;
    };
    // Every other row from `from`, so no two spans touch.
    const cuts = (insert: boolean, count: number, from = 2): Op => ({
        kind: 'lines',
        sheet: 'S',
        rows: true,
        insert,
        spans: Array.from({ length: count }, (_, at): Span => [from + 2 * at, from + 2 * at]),
    });

    test("a peer's insert of 500,000 spans weighs the steps it cuts again, and the oldest leave past the bound", () => {
        const tab = formatted(10);
        tab.end(false, cuts(true, 500_000));
        const [undo, redo] = tab.log.steps();
        expect([undo > 0, undo < 10, redo]).toEqual([true, true, 0]);
        tab.same();
        // The undo steps leave before any redo step, as they do when an edit pushes past the bound.
        const pressed = formatted(10);
        pressed.press();
        pressed.end(false, cuts(true, 500_000));
        expect(pressed.log.steps()).toEqual([undo - 1, 1]);
    });

    test("rounds of a peer's insert and delete of the same rows cut the steps finer, and the bound still holds", () => {
        const tab = formatted(10);
        // One round leaves the ten steps within the bound, and a second over other rows takes them past it.
        tab.end(false, cuts(true, 65_536));
        tab.end(false, cuts(false, 65_536));
        expect(tab.log.steps()).toEqual([10, 0]);
        tab.end(false, cuts(true, 65_536, 200_000));
        tab.end(false, cuts(false, 65_536, 200_000));
        expect(tab.log.steps()[0]).toBeLessThan(10);
        tab.same();
    });
});

describe('the cost of a press', () => {
    // Whole columns: a press read cell by cell would visit 64 million places, asking the engine for each value.
    const COLUMNS: [number, number] = [0, 63];

    test('an undo and its redo of a clear over whole columns cost what the cells held, not their area', async () => {
        const tab = tabOf(spec);
        tab.end(true, { kind: 'input', sheet: 'S', runs: [[[0, COLUMNS[0], GRID_ROWS - 1, COLUMNS[1]], null]] });
        const reads = await countCalls(
            1_000,
            (count) => count(spyOn(tab.book.engine, 'valueOf')),
            () => {
                tab.press();
                expect(tab.value(0, 0)).toBe('old');
                tab.press(true);
            },
        );
        expect(reads).toBeLessThan(1_000);
        expect(tab.value(0, 0)).toBeNull();
        tab.same();
    });

    test('an undo and its redo of a link down a column keep the link a peer set inside it', () => {
        const tab = tabOf(spec);
        const link = { type: 'webpage', address: 'https://eigen.is' } as const;
        const peer = { ...link, address: 'https://peer.example' };
        tab.end(true, { kind: 'format', sheet: 'S', ranges: [[0, 5, 19_999, 5]], set: { link } });
        tab.end(false, { kind: 'format', sheet: 'S', ranges: [[5, 5, 5, 5]], set: { link: peer } });
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.press();
        expect(reader(tab.book).sheet('S')?.content(5, 5)?.link).toEqual(peer);
        expect(reader(tab.book).sheet('S')?.content(6, 5)?.link).toBeUndefined();
        tab.press(true);
        expect(reader(tab.book).sheet('S')?.content(6, 5)?.link).toEqual(link);
        tab.same();
    });

    test('an edit that writes nothing new, such as a clear of empty cells, is no step', () => {
        const tab = tabOf(spec);
        tab.end(true, typed([0, 0], 'mine'));
        tab.end(true, { kind: 'input', sheet: 'S', runs: [[[5, 0, GRID_ROWS - 1, COLUMNS[1]], null]] });
        expect(tab.log.steps()).toEqual([1, 0]);
        tab.press();
        expect(tab.value(0, 0)).toBe('old');
        tab.same();
    });
});
