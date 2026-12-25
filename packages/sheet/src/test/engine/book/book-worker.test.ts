// The body of the worker that holds an editor's workbook, driven with no worker: what it posts for a load, for the
// entries of the log of each kind and for a recalc, that every message is answered and counted, what a late entry, a
// press of undo and a book behind its log post, and what a formula rule answers over a rectangle.

import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS } from '@workspace/formula/text';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, ConditionalFormatRecord, Op } from '@workspace/lib/sheets/ops';
import type { FromWorker, RuleAsk } from '../../../engine/book/book-worker';
import { BookWorker } from '../../../engine/book/book-worker';
import type { Intent } from '../../../engine/book/derive';
import { ValueView } from '../../../engine/book/value-view';
import type { SheetSpec } from '../../book';
import { inputOp, workbookOf } from '../../book';

type BookPost = Extract<FromWorker, { t: 'book' }>;

// A body with the posts it made, each as it crosses to another thread, and the arrays it handed over.
function bodyOf(...specs: SheetSpec[]) {
    const posts: FromWorker[] = [];
    const sent: FromWorker[] = [];
    const body = new BookWorker((message, transfer) => {
        posts.push(structuredClone(message, { transfer }));
        sent.push(message);
    });
    const book = workbookOf(...specs);
    body.take({ t: 'load', snapshot: encodeBook(book.content()), entries: [] });
    const books = () => posts.filter((post): post is BookPost => post.t === 'book');
    // The log as the tab holds it: each entry sent is placed there, and a press's batch is appended.
    const entries: string[] = [];
    const log = (at: number, own: boolean, ...ops: Op[]): BookPost => {
        const typed: Batch = { g: 0, now: 45_000 + entries.length, seed: 7, ops };
        entries.splice(at, 0, JSON.stringify(typed));
        body.take({ t: 'log', at, entries: [entries[at]], own });
        const [last] = books().slice(-1);
        return last;
    };
    // A peer's batch at the end of the log, and the tab's own.
    const batch = (...ops: Op[]): BookPost => log(entries.length, false, ...ops);
    const own = (...ops: Op[]): BookPost => log(entries.length, true, ...ops);
    const press = (redo = false): BookPost => {
        body.take({ t: 'undo', redo, now: 45_900, seed: 9 });
        const [last] = books().slice(-1);
        if (last.made !== undefined) entries.push(last.made);
        return last;
    };
    const derive = (intent: Intent): BookPost => {
        body.take({ t: 'derive', intent, now: 45_950, seed: 3 });
        const [last] = books().slice(-1);
        if (last.made !== undefined) entries.push(last.made);
        return last;
    };
    return { body, posts, sent, books, batch, own, log, press, derive, entries };
}

// The parts of each sheet a post carries.
const parts = (post: BookPost) => (post.dress?.sheets ?? []).map(({ id, ...held }) => [id, Object.keys(held).sort()]);
// The runs of values a post carries: sheet, column, first row and how many rows.
const runs = (post: BookPost) =>
    post.values.runs.map(({ sheet, column, top, kind }) => [sheet, column, top, kind.length]);

describe('a load', () => {
    test('posts every part of every sheet in tab order and every column that holds a cell whole, as a fresh start', () => {
        const { books } = bodyOf({ id: 'a', cells: { A1: 1, C2: 'x' } }, { id: 'b', cells: { B3: '=1+1' } });
        const [post] = books();
        expect(post.fresh).toBe(true);
        expect(post.refusal).toBeUndefined();
        expect(post.dress?.order).toEqual(['a', 'b']);
        expect(parts(post)).toEqual([
            ['a', ['bands', 'columns', 'extras', 'records', 'rows']],
            ['b', ['bands', 'columns', 'extras', 'records', 'rows']],
        ]);
        expect(post.values.all).toEqual(['a', 'b']);
        expect(runs(post)).toEqual([
            ['a', 0, 0, 1],
            ['a', 2, 0, 2],
            ['b', 1, 0, 3],
        ]);
    });

    test('of sheets that each hold one cell in the last column posts one column a sheet', () => {
        const far = (id: string): SheetSpec => ({ id, cells: { XFD1: 1 } });
        const { books } = bodyOf(far('a'), far('b'), far('c'));
        expect(runs(books()[0])).toEqual([
            ['a', GRID_COLUMNS - 1, 0, 1],
            ['b', GRID_COLUMNS - 1, 0, 1],
            ['c', GRID_COLUMNS - 1, 0, 1],
        ]);
    });

    test('of a computed book is settled and leaves nothing to compute', () => {
        const { body, books } = bodyOf({ cells: { A1: 1 } });
        expect(books()[0].settled).toBe(true);
        body.recalc();
        expect(books()).toHaveLength(1);
    });

    test('of a book with formulas to compute is not settled until the recalc has posted the values it changed', () => {
        const { body, books } = bodyOf();
        const content = workbookOf({ id: 's', cells: { A1: 2 } }).content();
        const formula: Batch = {
            g: 0,
            now: 1,
            seed: 1,
            ops: [inputOp('s', { cells: [[0, 1, { f: '=RC[-1]*3' }]] })],
        };
        body.take({ t: 'load', snapshot: encodeBook(content), entries: [JSON.stringify(formula)] });
        expect(books()[1].settled).toBe(false);
        body.recalc();
        const [, , values] = books();
        expect([values.fresh, values.settled, values.dress]).toEqual([false, true, undefined]);
        expect(runs(values)).toEqual([['s', 1, 0, 1]]);
        expect(values.values.runs[0].num[0]).toBe(6);
        body.recalc();
        expect(books()).toHaveLength(3);
    });

    test('a text that is no book answers with the reason and the blank book', () => {
        const posts: FromWorker[] = [];
        const body = new BookWorker((message) => posts.push(message));
        body.take({ t: 'load', snapshot: '{', entries: [] });
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({ t: 'book', fresh: true, refusal: 'unreadable', settled: true });
        expect(posts[0].t === 'book' && posts[0].dress?.order).toEqual(['sheet-1']);
    });

    test('a second load replaces the book, and tells every text again', () => {
        const { body, books } = bodyOf({ id: 'a', cells: { A1: 'old' } });
        body.take({
            t: 'load',
            snapshot: encodeBook(workbookOf({ id: 'z', cells: { A1: 'new' } }).content()),
            entries: [
                JSON.stringify({ g: 0, now: 45_000, seed: 1, ops: [inputOp('z', { cells: [[1, 0, { v: 'old' }]] })] }),
            ],
        });
        const [, post] = books();
        expect([post.fresh, post.dress?.order, post.values.all]).toEqual([true, ['z'], ['z']]);
        expect(post.values.news.texts.map(({ text }) => text)).toEqual(['newold']);
    });

    test('a second load of the same document tells its texts and formulas again, for the copy that starts over', () => {
        const { body, books } = bodyOf({ id: 'a', cells: { A1: 'same', B1: '=A1&"!"' } });
        const snapshot = encodeBook(workbookOf({ id: 'a', cells: { A1: 'same', B1: '=A1&"!"' } }).content());
        body.take({ t: 'load', snapshot, entries: [] });
        const [first, second] = books();
        const told = (post: BookPost) => [post.values.news.texts, post.values.news.shapes].map((tells) => tells.length);
        expect(told(second)).toEqual(told(first));
        const view = new ValueView();
        view.land(second.values);
        expect([view.valueOf('a', 0, 0), view.valueOf('a', 0, 1), view.formulaOf('a', 0, 1)]).toEqual([
            'same',
            'same!',
            '=RC[-1]&"!"',
        ]);
    });
});

describe('a batch', () => {
    const spec: SheetSpec = { id: 's', cells: { A1: 1, A2: 2, B1: '=A1+A2', C1: 'text' } };

    test('of typed values posts the rows it wrote and no dress, then the recalc the values it changed', () => {
        const { body, batch, books } = bodyOf(spec);
        const landed = batch(inputOp('s', { cells: [[0, 0, { v: 10 }]] }));
        expect([landed.fresh, landed.settled, landed.refusal]).toEqual([false, false, undefined]);
        expect(landed.dress).toBeUndefined();
        expect(runs(landed)).toEqual([['s', 0, 0, 1]]);
        body.recalc();
        const [values] = books().slice(-1);
        expect(runs(values)).toEqual([['s', 1, 0, 1]]);
        expect(values.values.runs[0].num[0]).toBe(12);
        expect(values.settled).toBe(true);
    });

    test('of a rectangle gives each of its columns, cut at the column end', () => {
        const { batch } = bodyOf(spec);
        const landed = batch(inputOp('s', { runs: [[[1, 0, 5, 3], null]] }));
        // Then the cells the inverse puts back.
        expect(runs(landed).slice(0, 4)).toEqual([
            ['s', 0, 1, 0],
            ['s', 1, 1, 0],
            ['s', 2, 1, 0],
            ['s', 3, 1, 0],
        ]);
        expect(landed.values.runs.slice(0, 4).map(({ length }) => length)).toEqual([1, 1, 1, 0]);
    });

    test('names the parts each kind of op changed, and no other', () => {
        const { batch } = bodyOf(spec, { id: 't' });
        const link = { type: 'webpage' as const, address: 'https://eigen.is' };
        expect(parts(batch(inputOp('s', { cells: [[4, 0, { v: 'a', link }]] })))).toEqual([['s', ['extras']]]);
        // The quote mark alone is an extra, in a run and in a listed cell.
        expect(parts(batch(inputOp('s', { runs: [[[6, 0, 7, 0], { v: 'b', qp: 1 }]] })))).toEqual([['s', ['extras']]]);
        expect(parts(batch(inputOp('s', { cells: [[9, 0, { v: 'c', qp: 1 }]] })))).toEqual([['s', ['extras']]]);
        expect(parts(batch({ kind: 'format', sheet: 's', ranges: [[0, 0, 3, 3]], set: { bl: 1 } }))).toEqual([
            ['s', ['bands', 'extras']],
        ]);
        expect(
            parts(batch({ kind: 'format', sheet: 't', lines: 'rows', spans: [[2, 3]], set: { size: 40, custom: 1 } })),
        ).toEqual([['t', ['rows']]]);
        expect(
            parts(
                batch({ kind: 'format', sheet: 't', lines: 'columns', spans: [[2, 3]], set: { size: 40, custom: 1 } }),
            ),
        ).toEqual([['t', ['columns']]]);
        expect(
            parts(batch({ kind: 'record', sheet: 's', type: 'merge', id: 'm', set: { rect: [5, 5, 6, 6] }, whole: 1 })),
        ).toEqual([['s', ['records']]]);
    });

    test('that clears a cell with a link posts the extras, as its inverse names the link', () => {
        const link = { type: 'webpage' as const, address: 'https://eigen.is' };
        const { batch } = bodyOf({ id: 's', cells: { A1: { v: 'a', link } } });
        expect(parts(batch(inputOp('s', { cells: [[0, 0, null]] })))).toEqual([['s', ['extras']]]);
    });

    test('with lines, a move, a sheet or a sheet name posts every part and every column anew', () => {
        const all = ['bands', 'columns', 'extras', 'records', 'rows'];
        const ops: Op[] = [
            { kind: 'lines', sheet: 's', rows: true, insert: true, spans: [[0, 0]] },
            { kind: 'move', sheet: 's', from: [1, 0, 1, 0], toSheet: 't', toRow: 0, toColumn: 0 },
            { kind: 'record', sheet: 't', type: 'sheet', id: 't', set: { name: 'Renamed' } },
            { kind: 'sheet', delete: ['t'] },
        ];
        const { batch } = bodyOf(spec, { id: 't' });
        for (const [at, op] of ops.entries()) {
            const landed = batch(op);
            const sheets = at < 3 ? ['s', 't'] : ['s'];
            expect(landed.dress?.order).toEqual(sheets);
            expect(parts(landed)).toEqual(sheets.map((id) => [id, all]));
            expect(landed.values.all).toEqual(sheets);
        }
    });

    test("a peer's the book refuses is answered with no reason, and is still settled", () => {
        const { batch, body, books } = bodyOf(spec);
        const count = books().length;
        const refused = batch({ kind: 'sheet', delete: ['s'] });
        expect(books()).toHaveLength(count + 1);
        expect([refused.refusal, refused.settled]).toEqual([undefined, true]);
        body.recalc();
        expect(books()).toHaveLength(count + 1);
    });

    test('the book refuses still gives the values its ops named, as taking it back can give a formula another id', () => {
        const { batch } = bodyOf(spec, { id: 't', cells: { A1: '=1+1' } });
        // The delete lands and the last-sheet refusal takes it back: the sheet's formulas were interned again.
        const refused = batch({ kind: 'sheet', delete: ['t'] }, { kind: 'sheet', delete: ['s'] });
        expect(refused.values.all).toEqual(['s', 't']);
        expect(runs(refused).length).toBeGreaterThan(0);
        const cells = batch(
            inputOp('s', { cells: [[9, 9, { v: 1 }]] }),
            { kind: 'record', sheet: 's', type: 'merge', id: 'm', set: { rect: [0, 0, 1, 1] }, whole: 1 },
            { kind: 'record', sheet: 's', type: 'merge', id: 'n', set: { rect: [1, 1, 2, 2] }, whole: 1 },
        );
        expect(runs(cells)).toEqual([['s', 9, 9, 0]]);
    });

    test('of the tab itself that does not land is answered with the reason and the whole book', () => {
        const { own, entries, body, books } = bodyOf(spec);
        const refused = own(
            inputOp('s', { cells: [[9, 9, { v: 1 }]] }),
            { kind: 'record', sheet: 's', type: 'merge', id: 'm', set: { rect: [0, 0, 1, 1] }, whole: 1 },
            { kind: 'record', sheet: 's', type: 'merge', id: 'n', set: { rect: [1, 1, 2, 2] }, whole: 1 },
        );
        expect(refused.refusal).toBe('merge-overlap');
        expect(refused.values.all).toEqual(['s']);
        expect(parts(refused)).toEqual([['s', ['bands', 'columns', 'extras', 'records', 'rows']]]);
        // One the validator reads as no batch has no reason, and the whole book all the same.
        body.take({ t: 'log', at: entries.length, entries: ['{"g":0}'], own: true });
        const [unread] = books().slice(-1);
        expect([unread.refusal, unread.values.all]).toEqual([undefined, ['s']]);
    });

    test('of another generation is skipped whole and still answered', () => {
        const { body, books } = bodyOf(spec);
        const other = { g: 3, now: 1, seed: 1, ops: [inputOp('s', { cells: [[0, 0, { v: 99 }]] })] };
        body.take({ t: 'log', at: 0, entries: [JSON.stringify(other)], own: false });
        const [, answer] = books();
        expect([answer.refusal, answer.dress, answer.values.runs, answer.settled]).toEqual([
            undefined,
            undefined,
            [],
            true,
        ]);
    });

    test('that writes a sheet that is gone is answered, with nothing given', () => {
        const { batch } = bodyOf(spec);
        const landed = batch(inputOp('gone', { cells: [[0, 0, { v: 1 }]] }));
        expect(runs(landed)).toEqual([]);
        expect(parts(landed)).toEqual([]);
    });

    test('several before one recalc are computed together, in one post', () => {
        const { batch, body, books } = bodyOf(spec);
        batch(inputOp('s', { cells: [[0, 0, { v: 10 }]] }));
        batch(inputOp('s', { cells: [[1, 0, { v: 20 }]] }));
        const count = books().length;
        body.recalc();
        expect(books()).toHaveLength(count + 1);
        expect(books()[count].values.runs[0].num[0]).toBe(30);
    });

    test('hands every typed array over: the body keeps none it posted', () => {
        const { batch, sent } = bodyOf(spec);
        batch({ kind: 'format', sheet: 's', ranges: [[0, 0, 3, 3]], set: { bl: 1 } });
        batch(inputOp('s', { cells: [[7, 2, { v: 'new text' }]] }));
        const arrays: ArrayBufferView[] = [];
        for (const post of sent) {
            if (post.t !== 'book') continue;
            for (const { kind, num, shape } of post.values.runs) arrays.push(kind, num, shape);
            for (const { ids, ends } of [...post.values.news.texts, ...post.values.news.shapes]) arrays.push(ids, ends);
            for (const { bands } of post.dress?.sheets ?? []) if (bands) arrays.push(bands.flat);
        }
        expect(arrays.length).toBeGreaterThan(10);
        // A transferred array is detached: it holds no byte.
        expect(arrays.filter((array) => array.byteLength > 0 || array.buffer.byteLength > 0)).toEqual([]);
    });
});

describe('a formula rule asked over a rectangle', () => {
    const rule: ConditionalFormatRecord = {
        type: 'default',
        order: 'a0',
        look: { bg: '#ff0000' },
        conditionName: 'formula',
        conditionValue: ['=RC>2'],
        ranges: [[0, 0, 9, 1]],
    };
    const spec: SheetSpec = {
        id: 's',
        cells: { A1: 1, A2: 5, B1: 'text', B2: 3, A3: true, A4: '4', A5: { v: '#N/A', e: 1 }, A6: 0 },
        records: { conditionalFormat: { rule } },
    };
    const ask = (part: Partial<RuleAsk> = {}): RuleAsk => ({
        id: 1,
        sheet: 's',
        formula: '=RC>2',
        rect: [0, 0, 1, 1],
        ...part,
    });
    const answers = ({ body, posts }: ReturnType<typeof bodyOf>, asked: RuleAsk) => {
        body.take({ t: 'ask', ...asked });
        const [last] = posts.slice(-1);
        if (last.t !== 'answers' || !(last.answer instanceof Uint8Array)) throw new Error('no answer');
        return { id: last.id, bytes: [...last.answer] };
    };

    test("answers a byte a cell in row order, the rule's key read from each cell", () => {
        expect(answers(bodyOf(spec), ask({ id: 7 }))).toEqual({ id: 7, bytes: [0, 1, 1, 1] });
        // A key that reads the cell one up and one left of each cell.
        expect(answers(bodyOf(spec), ask({ formula: '=R[-1]C[-1]>2', rect: [1, 1, 2, 1] })).bytes).toEqual([0, 1]);
    });

    test('holds where the answer is TRUE or a number other than 0, a text that reads as one too', () => {
        const held = answers(bodyOf(spec), ask({ formula: '=RC', rect: [0, 0, 6, 0] })).bytes;
        // 1, 5, TRUE, "4", #N/A, 0, empty
        expect(held).toEqual([1, 1, 1, 1, 0, 0, 0]);
    });

    test('a key that does not parse and a sheet that is gone answer no cell', () => {
        const body = bodyOf(spec);
        expect(answers(body, ask({ formula: '=RC>' })).bytes).toEqual([0, 0, 0, 0]);
        expect(answers(body, ask({ sheet: 'gone' })).bytes).toEqual([0, 0, 0, 0]);
    });

    test('reads settled values: what a batch left to compute is computed, and posted, before the answer', () => {
        const body = bodyOf({ id: 's', cells: { A1: 1, B1: '=A1*10' } });
        body.batch(inputOp('s', { cells: [[0, 0, { v: 5 }]] }));
        const count = body.books().length;
        expect(answers(body, ask({ formula: '=RC[1]>20', rect: [0, 0, 0, 0] })).bytes).toEqual([1]);
        expect(body.books()).toHaveLength(count + 1);
        expect(body.books()[count].settled).toBe(true);
        expect(body.posts.at(-2)?.t).toBe('book');
    });
});

describe("a color scale's limit asked at A1", () => {
    const spec: SheetSpec = {
        id: 's',
        cells: { A1: 7, A2: 'text', B1: '=A1*10' },
    };
    const limit = ({ body, posts }: ReturnType<typeof bodyOf>, formula: string) => {
        body.take({ t: 'ask', id: 3, sheet: 's', formula });
        return posts.at(-1);
    };

    test.each([
        ['a number', '=R1C1', 7],
        ['a formula over cells', '=R1C1+1', 8],
        ['a blank cell as 0', '=R9C9', 0],
        ['a text as none', '=R2C1', null],
        ['a reference to a sheet that is gone as none', '=[gone]!R1C1', null],
        ['a key that does not parse as none', '=R1C1>', null],
    ])('answers %s', (_name, formula, answer) => {
        expect(limit(bodyOf(spec), formula)).toEqual({ t: 'answers', id: 3, answer });
    });

    test('reads settled values', () => {
        const body = bodyOf(spec);
        body.batch(inputOp('s', { cells: [[0, 0, { v: 5 }]] }));
        expect(limit(body, '=R1C2')).toEqual({ t: 'answers', id: 3, answer: 50 });
    });
});

describe('the copy a view keeps from the posts', () => {
    test('reads the values of a load and of every later post', () => {
        const { body, batch, books } = bodyOf({ id: 's', cells: { A1: 1, B1: '=A1+1', C1: 'x' } });
        const view = new ValueView();
        let landed = 0;
        const land = () => {
            for (const post of books().slice(landed)) view.land(post.values);
            landed = books().length;
        };
        land();
        expect([view.valueOf('s', 0, 0), view.valueOf('s', 0, 1), view.valueOf('s', 0, 2)]).toEqual([1, 2, 'x']);
        batch(inputOp('s', { cells: [[0, 0, { v: 41 }]] }));
        body.recalc();
        land();
        expect([view.valueOf('s', 0, 0), view.valueOf('s', 0, 1)]).toEqual([41, 42]);
    });
});

describe('the log', () => {
    const spec: SheetSpec = { id: 's', cells: { A1: 1, B1: '=A1*2' } };
    const typed = (row: number, column: number, v: number | string): Op =>
        inputOp('s', { cells: [[row, column, { v }]] });

    test('every post counts the log and undo messages answered so far, and names the generation and the steps', () => {
        const { batch, own, press, body, books } = bodyOf(spec);
        expect(books()[0]).toMatchObject({ taken: 0, g: 0, steps: [0, 0] });
        expect(batch(typed(5, 5, 1))).toMatchObject({ taken: 1, steps: [0, 0] });
        expect(own(typed(0, 0, 3))).toMatchObject({ taken: 2, steps: [1, 0], settled: false });
        body.recalc();
        expect(books().at(-1)).toMatchObject({ taken: 2, steps: [1, 0], settled: true });
        expect(press()).toMatchObject({ taken: 3, steps: [0, 1] });
        expect(press()).toMatchObject({ taken: 4, steps: [0, 1] });
    });

    test('every post says the text the book holds as the engine counts it for the limit, computed text left out', () => {
        const { batch, body, books } = bodyOf({ id: 's', cells: { A1: 'ab', A3: 1, B2: '=A1&"cd"' } });
        expect(books()[0].values.text).toBe(2);
        expect(batch(typed(9, 0, 'hello')).values.text).toBe(7);
        body.recalc();
        expect(books().at(-1)?.values.text).toBe(7);
    });

    test('a late entry that commutes posts its own cells, and one that does not the whole book in log order', () => {
        const { log, own } = bodyOf(spec);
        own(typed(0, 0, 3));
        const onTop = log(0, false, typed(7, 3, 'late'));
        expect(runs(onTop)).toEqual([['s', 3, 7, 1]]);
        expect(onTop.values.all).toBeUndefined();
        const replayed = log(0, false, typed(0, 0, 'first'));
        expect(replayed.values.all).toEqual(['s']);
        expect(parts(replayed)).toEqual([['s', ['bands', 'columns', 'extras', 'records', 'rows']]]);
        expect(replayed.steps).toEqual([0, 0]);
        const view = new ValueView();
        view.land(replayed.values);
        expect(view.valueOf('s', 0, 0)).toBe(3);
    });

    test('a post names the lines an entry or a press moved, and whose they are', () => {
        const { batch, own, press } = bodyOf(spec);
        const op: Op = { kind: 'lines', sheet: 's', rows: true, insert: true, spans: [[0, 0]] };
        expect(batch(op).lines).toEqual({ takenBack: [], landed: [op], by: 'peer' });
        expect(own(op).lines).toEqual({ takenBack: [], landed: [op], by: 'edit' });
        expect(press().lines).toMatchObject({ takenBack: [], landed: [{ insert: false }], by: 'undo' });
    });

    test('an entry before the ones it can take back posts reload, once, and the book takes nothing more', () => {
        const { body, posts, books } = bodyOf(spec);
        const text = JSON.stringify({ g: 0, now: 45_000, seed: 1, ops: [typed(0, 0, 9)] });
        body.take({ t: 'log', at: 5, entries: [text], own: false });
        expect(posts.at(-1)).toEqual({ t: 'reload' });
        const count = books().length;
        body.take({ t: 'log', at: 0, entries: [text], own: false });
        body.take({ t: 'undo', redo: false, now: 45_900, seed: 1 });
        expect(posts.filter(({ t }) => t === 'reload')).toHaveLength(1);
        // Each is answered all the same, with nothing changed.
        expect(books()).toHaveLength(count + 2);
        expect(books().at(-1)).toMatchObject({ taken: 3, steps: [0, 0], settled: true });
        expect(runs(books()[count])).toEqual([]);
    });

    test('a load the book refused takes no entry, and answers each', () => {
        const posts: FromWorker[] = [];
        const body = new BookWorker((message) => posts.push(message));
        body.take({ t: 'load', snapshot: '{', entries: [] });
        const first: Batch = { g: 0, now: 45_000, seed: 1, ops: [typed(0, 0, 9)] };
        body.take({
            t: 'log',
            at: 0,
            entries: [JSON.stringify({ ...first, ops: [{ ...first.ops[0], sheet: 'sheet-1' }] })],
            own: false,
        });
        expect(posts).toHaveLength(2);
        expect(posts[1]).toMatchObject({ t: 'book', taken: 1, fresh: false, values: { runs: [] } });
    });

    test('a press posts the batch it made as its text, the cells it wrote, and what is left to compute', () => {
        const { own, press, body, books, entries } = bodyOf(spec);
        own(typed(0, 0, 3));
        body.recalc();
        const undone = press();
        expect(undone.made).toBe(JSON.stringify({ g: 0, now: 45_900, seed: 9, ops: [typed(0, 0, 1)] }));
        expect(entries).toHaveLength(2);
        expect(runs(undone)).toEqual([['s', 0, 0, 1]]);
        expect(undone.settled).toBe(false);
        body.recalc();
        const view = new ValueView();
        for (const post of books()) view.land(post.values);
        expect(view.valueOf('s', 0, 1)).toBe(2);
        expect(press(true).made).toBe(JSON.stringify({ g: 0, now: 45_900, seed: 9, ops: [typed(0, 0, 3)] }));
    });

    test('a press on an empty stack is answered with nothing, and one a peer emptied with the notice', () => {
        const { own, batch, press, books } = bodyOf(spec);
        const count = books().length;
        const silent = press();
        expect(books()).toHaveLength(count + 1);
        expect([silent.made, silent.notice, silent.dress, runs(silent)]).toEqual([undefined, undefined, undefined, []]);
        own({ kind: 'lines', sheet: 's', rows: true, insert: true, spans: [[0, 0]] });
        batch(typed(9, 9, 1));
        expect(press().notice).toBe('undo-lost');
    });
});

describe('an intent', () => {
    const sort = (ascending: boolean): Extract<Intent, { kind: 'sort' }> => ({
        kind: 'sort',
        sheet: 's',
        rect: [0, 0, 2, 1],
        keys: [{ column: 0, ascending }],
    });

    test('is built over the computed book: the recalc posts first, then the made batch counts the message taken', () => {
        const { body, own, derive, books, entries } = bodyOf({ id: 's', cells: { A1: 1, A2: 2, A3: 3 } });
        own(inputOp('s', { cells: [[0, 0, { f: '=10' }]] }));
        const count = books().length;
        const made = derive(sort(true));
        const [recalc] = books().slice(count);
        expect(recalc).toMatchObject({ taken: 1, settled: true });
        expect(recalc.made).toBeUndefined();
        expect(made).toMatchObject({ taken: 2, steps: [2, 0] });
        expect(made.made).toBe(
            JSON.stringify({
                g: 0,
                now: 45_950,
                seed: 3,
                ops: [{ kind: 'reorder', sheet: 's', rect: [0, 0, 2, 1], rows: true, order: [1, 2, 0] }],
            }),
        );
        expect(entries).toHaveLength(2);
        // Its cells and its sheet's looks, extras and records, not the whole book.
        expect(made.values.all).toBeUndefined();
        expect(runs(made)).toEqual([
            ['s', 0, 0, 3],
            ['s', 1, 0, 0],
        ]);
        expect(parts(made)).toEqual([['s', ['bands', 'extras', 'records']]]);
        body.recalc();
        const view = new ValueView();
        for (const post of books()) view.land(post.values);
        expect([0, 1, 2].map((row) => view.valueOf('s', row, 0))).toEqual([2, 3, 10]);
    });

    test('is one undo step: a press puts the rows back, and redo sorts them again', () => {
        const { derive, press } = bodyOf({ id: 's', cells: { A1: 3, A2: 1, A3: 2 } });
        expect(derive(sort(true)).steps).toEqual([1, 0]);
        const undone = press();
        expect(JSON.parse(undone.made ?? '{}').ops).toEqual([
            { kind: 'reorder', sheet: 's', rect: [0, 0, 2, 1], rows: true, order: [2, 0, 1] },
        ]);
        expect(press(true).steps).toEqual([1, 0]);
    });

    test('that changes nothing is answered with nothing made, and one the book refuses with the reason', () => {
        const { derive, books } = bodyOf({ id: 's', cells: { A1: 1, A2: 2 }, merges: ['B2:B3'] });
        const count = books().length;
        const same = derive({ ...sort(true), rect: [0, 0, 1, 0] });
        expect([same.made, same.refusal, same.notice, same.taken]).toEqual([undefined, undefined, undefined, 1]);
        const refused = derive(sort(false));
        expect([refused.made, refused.refusal, refused.taken]).toEqual([undefined, 'merge-cut', 2]);
        expect(refused.steps).toEqual([0, 0]);
        expect(books().length).toBe(count + 2);
    });

    test('whose batch no reader would read makes nothing and says the edit is too large', () => {
        const { body, books } = bodyOf({ id: 's', cells: { A1: 1, A2: 2 } });
        // A clock no batch may carry reads as no batch, as a text past the bound does.
        body.take({ t: 'derive', intent: sort(false), now: -1, seed: 3 });
        expect(books().at(-1)).toMatchObject({ notice: 'too-large', steps: [0, 0], taken: 1 });
        expect(books().at(-1)?.made).toBeUndefined();
    });
});
