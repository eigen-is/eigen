// The body of the worker that holds an editor's workbook, driven with no worker: what it posts for a load, for a batch
// of each kind and for a recalc, that every message is answered, and what a formula rule answers over a rectangle.

import { describe, expect, test } from 'bun:test';
import { GRID_COLUMNS, GRID_ROWS } from '@workspace/formula/text';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, ConditionalFormatRecord, Op } from '@workspace/lib/sheets/ops';
import type { BookPost, FromWorker, RuleAsk } from '../../../engine/book/book-worker';
import { BookWorker } from '../../../engine/book/book-worker';
import { ValueView } from '../../../engine/book/value-view';
import type { SheetSpec } from '../../book';
import { workbookOf } from '../../book';

// A body with the posts it made, each as it crosses to another thread, and the arrays it handed over.
function bodyOf(...specs: SheetSpec[]) {
    const posts: FromWorker[] = [];
    const sent: FromWorker[] = [];
    const body = new BookWorker((message, transfer) => {
        posts.push(structuredClone(message, { transfer }));
        sent.push(message);
    });
    const book = workbookOf(...specs);
    body.take({ t: 'load', snapshot: encodeBook(book.content()), batches: [] });
    const books = () => posts.filter((post): post is BookPost => post.t === 'book');
    const batch = (...ops: Op[]): BookPost => {
        const typed: Batch = { g: 0, now: 45_000, seed: 7, ops };
        body.take({ t: 'batch', batch: typed });
        const [last] = books().slice(-1);
        return last;
    };
    return { body, posts, sent, books, batch };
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
            ops: [{ kind: 'input', sheet: 's', cells: [[0, 1, { f: '=RC[-1]*3' }]] }],
        };
        body.take({ t: 'load', snapshot: encodeBook(content), batches: [formula] });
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
        body.take({ t: 'load', snapshot: '{', batches: [] });
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({ t: 'book', fresh: true, refusal: 'unreadable', settled: true });
        expect(posts[0].t === 'book' && posts[0].dress?.order).toEqual(['sheet-1']);
    });

    test('a second load replaces the book, and tells every text again', () => {
        const { body, books } = bodyOf({ id: 'a', cells: { A1: 'old' } });
        body.take({
            t: 'load',
            snapshot: encodeBook(workbookOf({ id: 'z', cells: { A1: 'new' } }).content()),
            batches: [
                { g: 0, now: 45_000, seed: 1, ops: [{ kind: 'input', sheet: 'z', cells: [[1, 0, { v: 'old' }]] }] },
            ],
        });
        const [, post] = books();
        expect([post.fresh, post.dress?.order, post.values.all]).toEqual([true, ['z'], ['z']]);
        expect(post.values.news.texts.map(({ text }) => text)).toEqual(['newold']);
    });

    test('a second load of the same document tells its texts and formulas again, for the copy that starts over', () => {
        const { body, books } = bodyOf({ id: 'a', cells: { A1: 'same', B1: '=A1&"!"' } });
        const snapshot = encodeBook(workbookOf({ id: 'a', cells: { A1: 'same', B1: '=A1&"!"' } }).content());
        body.take({ t: 'load', snapshot, batches: [] });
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
        const landed = batch({ kind: 'input', sheet: 's', cells: [[0, 0, { v: 10 }]] });
        expect([landed.fresh, landed.settled, landed.refusal]).toEqual([false, false, undefined]);
        expect(parts(landed)).toEqual([]);
        expect(landed.dress?.order).toEqual(['s']);
        expect(runs(landed)).toEqual([['s', 0, 0, 1]]);
        body.recalc();
        const [values] = books().slice(-1);
        expect(runs(values)).toEqual([['s', 1, 0, 1]]);
        expect(values.values.runs[0].num[0]).toBe(12);
        expect(values.settled).toBe(true);
    });

    test('of a rectangle gives each of its columns, cut at the column end', () => {
        const { batch } = bodyOf(spec);
        const landed = batch({ kind: 'input', sheet: 's', runs: [[[1, 0, 5, 3], null]] });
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
        expect(parts(batch({ kind: 'input', sheet: 's', cells: [[4, 0, { v: 'a', link }]] }))).toEqual([
            ['s', ['extras']],
        ]);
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
        expect(parts(batch({ kind: 'input', sheet: 's', cells: [[0, 0, null]] }))).toEqual([['s', ['extras']]]);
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

    test('the book refuses answers with the reason, no dress, and is still settled', () => {
        const { batch, body, books } = bodyOf(spec);
        const count = books().length;
        const refused = batch({ kind: 'sheet', delete: ['s'] });
        expect(books()).toHaveLength(count + 1);
        expect([refused.refusal, refused.dress, refused.settled]).toEqual(['last-sheet', undefined, true]);
        body.recalc();
        expect(books()).toHaveLength(count + 1);
    });

    test('the book refuses still gives the values its ops named, as taking it back can give a formula another id', () => {
        const { batch } = bodyOf(spec, { id: 't', cells: { A1: '=1+1' } });
        // The delete lands and the last-sheet refusal takes it back: the sheet's formulas were interned again.
        const refused = batch({ kind: 'sheet', delete: ['t'] }, { kind: 'sheet', delete: ['s'] });
        expect(refused.refusal).toBe('last-sheet');
        expect(refused.values.all).toEqual(['s', 't']);
        expect(runs(refused).length).toBeGreaterThan(0);
        const cells = batch(
            { kind: 'input', sheet: 's', cells: [[9, 9, { v: 1 }]] },
            { kind: 'record', sheet: 's', type: 'merge', id: 'm', set: { rect: [0, 0, 1, 1] }, whole: 1 },
            { kind: 'record', sheet: 's', type: 'merge', id: 'n', set: { rect: [1, 1, 2, 2] }, whole: 1 },
        );
        expect(cells.refusal).toBe('merge-overlap');
        expect(runs(cells)).toEqual([['s', 9, 9, 0]]);
    });

    test('of another generation is skipped whole and still answered', () => {
        const { body, books } = bodyOf(spec);
        body.take({
            t: 'batch',
            batch: { g: 3, now: 1, seed: 1, ops: [{ kind: 'input', sheet: 's', cells: [[0, 0, { v: 99 }]] }] },
        });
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
        const landed = batch({ kind: 'input', sheet: 'gone', cells: [[0, 0, { v: 1 }]] });
        expect(runs(landed)).toEqual([]);
        expect(parts(landed)).toEqual([]);
    });

    test('several before one recalc are computed together, in one post', () => {
        const { batch, body, books } = bodyOf(spec);
        batch({ kind: 'input', sheet: 's', cells: [[0, 0, { v: 10 }]] });
        batch({ kind: 'input', sheet: 's', cells: [[1, 0, { v: 20 }]] });
        const count = books().length;
        body.recalc();
        expect(books()).toHaveLength(count + 1);
        expect(books()[count].values.runs[0].num[0]).toBe(30);
    });

    test('hands every typed array over: the body keeps none it posted', () => {
        const { batch, sent } = bodyOf(spec);
        batch({ kind: 'format', sheet: 's', ranges: [[0, 0, 3, 3]], set: { bl: 1 } });
        batch({ kind: 'input', sheet: 's', cells: [[7, 2, { v: 'new text' }]] });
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
        format: { textColor: null, cellColor: '#ff0000' },
        conditionName: 'formula',
        conditionValue: ['=A1>2'],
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
        formula: '=A1>2',
        row: 0,
        column: 0,
        rect: [0, 0, 1, 1],
        ...part,
    });
    const answers = ({ body, posts }: ReturnType<typeof bodyOf>, asked: RuleAsk) => {
        body.take({ t: 'ask', ...asked });
        const [last] = posts.slice(-1);
        if (last.t !== 'answers') throw new Error('no answer');
        return { id: last.id, bytes: [...last.bytes] };
    };

    test('answers a byte a cell in row order, the formula read from each cell as from its anchor', () => {
        expect(answers(bodyOf(spec), ask({ id: 7 }))).toEqual({ id: 7, bytes: [0, 1, 1, 1] });
        // Anchored at B2, the same text reads the cell one up and one left of each cell.
        expect(answers(bodyOf(spec), ask({ row: 1, column: 1, rect: [1, 1, 2, 1] })).bytes).toEqual([0, 1]);
    });

    test('holds where the answer is TRUE or a number other than 0, a text that reads as one too', () => {
        const held = answers(bodyOf(spec), ask({ formula: '=A1', rect: [0, 0, 6, 0] })).bytes;
        // 1, 5, TRUE, "4", #N/A, 0, empty
        expect(held).toEqual([1, 1, 1, 1, 0, 0, 0]);
    });

    test('a formula that does not parse, one too long to store, and a sheet that is gone answer no cell', () => {
        const body = bodyOf(spec);
        expect(answers(body, ask({ formula: '=A1>' })).bytes).toEqual([0, 0, 0, 0]);
        const long = `=${Array.from({ length: 2730 }, () => 'A1').join('+')}`;
        const last = ask({ formula: long, row: GRID_ROWS - 1, column: GRID_COLUMNS - 1 });
        expect(answers(body, last).bytes).toEqual([0, 0, 0, 0]);
        expect(answers(body, ask({ sheet: 'gone' })).bytes).toEqual([0, 0, 0, 0]);
    });

    test('reads settled values: what a batch left to compute is computed, and posted, before the answer', () => {
        const body = bodyOf({ id: 's', cells: { A1: 1, B1: '=A1*10' } });
        body.batch({ kind: 'input', sheet: 's', cells: [[0, 0, { v: 5 }]] });
        const count = body.books().length;
        expect(answers(body, ask({ formula: '=B1>20', rect: [0, 0, 0, 0] })).bytes).toEqual([1]);
        expect(body.books()).toHaveLength(count + 1);
        expect(body.books()[count].settled).toBe(true);
        expect(body.posts.at(-2)?.t).toBe('book');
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
        batch({ kind: 'input', sheet: 's', cells: [[0, 0, { v: 41 }]] });
        body.recalc();
        land();
        expect([view.valueOf('s', 0, 0), view.valueOf('s', 0, 1)]).toEqual([41, 42]);
    });
});
