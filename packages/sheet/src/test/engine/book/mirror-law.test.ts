// THE MIRROR LAW. The copy an editor's painting thread keeps, a value view and a dress fed only by what the worker's
// body posts, reads the same as a workbook loaded from the same log: every sheet, part, cell, value and formula,
// after the load and after every burst of entries. The entries are the tab's own and peers', at the end of the log
// and late inside it, refused ones and ones of another generation among them, and presses of undo and redo. Each post
// crosses as a real one does, its typed arrays transferred, so the body keeps none it handed over. A sheet renamed
// to the name a formula already reads binds that formula, which the copy must show too.

import { describe, expect, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { readEntry } from '@workspace/lib/sheets/yjs-state';
import { applyOps } from '../../../engine/book/apply-ops';
import type { FromWorker } from '../../../engine/book/book-worker';
import { BookWorker } from '../../../engine/book/book-worker';
import type { Dress } from '../../../engine/book/dress';
import { DRESS_PARTS, DressCopy } from '../../../engine/book/dress';
import type { Book } from '../../../engine/book/handle';
import { cellsOf } from '../../../engine/book/handle';
import { loadBook } from '../../../engine/book/load-book';
import { ValueView } from '../../../engine/book/value-view';
import { workbookOf } from '../../book';
import { batchOf, randomAnyOp, randomBookContent } from './batches';
import { below, randomOf } from './book-fixtures';
import { decoded } from './bytes';
import { modelOf } from './model';

// The gate runs 220 books, over 3,000 batches; the suite a part of them.
const BOOKS = Number(process.env['MIRROR_LAW_BOOKS'] ?? 40);
const STEPS = 14;

// The painting thread's side, as the Session keeps it.
function copyOf() {
    const copy = { view: new ValueView(), dress: new DressCopy([]), posts: [] as FromWorker[] };
    const take = (message: FromWorker, transfer: Transferable[]) => {
        const posted = structuredClone(message, { transfer });
        copy.posts.push(posted);
        if (posted.t !== 'book') return;
        if (posted.fresh) {
            copy.view = new ValueView();
            copy.dress = new DressCopy([]);
        }
        if (posted.dress) copy.dress.wear(posted.dress);
        copy.view.land(posted.values);
    };
    return { copy, take };
}

// Everything a reader can ask a book.
function read(book: Book, dress: Dress) {
    return book.sheets().map((sheet) => ({
        id: sheet.id,
        fields: sheet.fields,
        dress: JSON.parse(
            JSON.stringify(dress.worn(sheet.id, DRESS_PARTS), (_, value) =>
                value instanceof Int32Array ? [...value] : value,
            ),
        ),
        extent: sheet.extent(),
        links: sheet.links(WHOLE_GRID),
        merges: sheet.mergesIn(WHOLE_GRID),
        rules: sheet.rules('conditionalFormat'),
        inRow: [0, 3, 70].map((row) => [sheet.nextInRow(row, 0, 16_383), sheet.nextInRow(row, 16_383, 0)]),
        cells: [...sheet.values()].map(({ r, c }) => [
            r,
            c,
            sheet.content(r, c),
            sheet.value(r, c),
            sheet.display(r, c),
            sheet.formula(r, c),
            sheet.look(r, c),
        ]),
    }));
}

describe('the mirror law', () => {
    test('the copy fed by the body reads as a workbook loaded from the same log', () => {
        let batches = 0;
        let refused = 0;
        let late = 0;
        let made = 0;
        let cells = 0;
        for (let seed = 1; seed <= BOOKS; seed += 1) {
            const random = randomOf(seed);
            const content = randomBookContent(random);
            const snapshot = encodeBook(content);
            // The log as the tab holds it, and the messages the body was sent after the load.
            const entries: string[] = [];
            let sent = 0;
            const loaded = () => {
                const book = loadBook(snapshot, entries.map(readEntry));
                if (typeof book === 'string') throw new Error(`seed ${seed}: ${book}`);
                return book;
            };
            const { copy, take } = copyOf();
            const body = new BookWorker(take);
            const answer = () => {
                const post = copy.posts.at(-1);
                if (post?.t !== 'book') throw new Error(`seed ${seed}: no answer`);
                return post;
            };
            const same = (at: string) => {
                const head = loaded();
                head.engine.recalc();
                body.recalc();
                const mine = read(cellsOf(copy.dress, copy.view), copy.dress);
                const theirs = read(cellsOf(head, head.engine), head);
                for (const sheet of theirs) cells += sheet.cells.length;
                try {
                    expect(mine).toEqual(theirs);
                } catch (error) {
                    throw new Error(`seed ${seed} ${at}: ${error}`);
                }
                // The copy weighs what it holds as the workbook does, so the door bounds the copy itself.
                expect({ ...copy.dress.weight(), ...copy.view.weight() }).toEqual(head.weight());
                expect(answer().settled).toBe(true);
                expect(answer().taken).toBe(sent);
            };
            body.take({ t: 'load', snapshot, entries: [] });
            same('load');
            for (let step = 0; step < STEPS; step += 1) {
                // One to three messages before the recalc, as those posted during one land together.
                for (let burst = below(random, 4) === 0 ? 1 + below(random, 3) : 1; burst > 0; burst -= 1) {
                    if (below(random, 6) === 0) {
                        body.take({ t: 'undo', redo: below(random, 3) === 0, now: 45_500 + step, seed: step });
                        made += 1;
                        sent += 1;
                        const text = answer().made;
                        if (text !== undefined) entries.push(text);
                        continue;
                    }
                    const head = loaded();
                    const drawn = batchOf(random, modelOf(decoded(encodeBook(head.content()))), randomAnyOp);
                    // Now and then a batch of another generation, which every reader skips whole.
                    const batch: Batch = below(random, 25) === 0 ? { ...drawn, g: drawn.g + 1 } : drawn;
                    const own = below(random, 2) === 0;
                    // A peer's batch can stand anywhere before the entries the tab already holds.
                    const at = own || below(random, 4) > 0 ? entries.length : below(random, entries.length + 1);
                    if (at < entries.length) late += 1;
                    let refusal: RefusalKey | undefined;
                    if (own && batch.g === head.g) {
                        try {
                            applyOps(head, batch.ops);
                        } catch (error) {
                            if (!(error instanceof Refusal)) throw error;
                            refusal = error.key;
                            refused += 1;
                        }
                    }
                    entries.splice(at, 0, JSON.stringify(batch));
                    body.take({ t: 'log', at, entries: [entries[at]], own });
                    batches += 1;
                    sent += 1;
                    expect(answer().refusal).toBe(refusal);
                }
                same(`step ${step}`);
            }
        }
        expect(batches).toBeGreaterThanOrEqual(BOOKS * STEPS * 0.8);
        expect(refused).toBeGreaterThan(0);
        expect(late).toBeGreaterThan(BOOKS);
        expect(made).toBeGreaterThan(BOOKS);
        expect(cells).toBeGreaterThan(0);
    }, 600_000);

    test('holds for a sheet renamed to the name a formula already reads, and renamed again', () => {
        const snapshot = encodeBook(
            workbookOf({ id: 'a', cells: { A1: '=IFERROR(Foo!A1,7)' } }, { id: 'b', cells: { A1: 7 } }).content(),
        );
        const head = loadBook(snapshot, []);
        if (typeof head === 'string') throw new Error(head);
        const { copy, take } = copyOf();
        const body = new BookWorker(take);
        body.take({ t: 'load', snapshot, entries: [] });
        const formulas: string[] = [];
        for (const name of ['Foo', 'Bar']) {
            const batch: Batch = {
                g: 0,
                now: 45_000,
                seed: 1,
                ops: [{ kind: 'record', sheet: 'b', type: 'sheet', id: 'b', set: { name } }],
            };
            applyOps(head, batch.ops);
            head.engine.recalc();
            body.take({ t: 'log', at: formulas.length, entries: [JSON.stringify(batch)], own: false });
            body.recalc();
            const mine = read(cellsOf(copy.dress, copy.view), copy.dress);
            expect(mine).toEqual(read(cellsOf(head, head.engine), head));
            formulas.push(String(mine[0].cells[0][5]));
        }
        // The value never changed: only the post of the rename tells the copy the formula now reads the sheet.
        expect(formulas).toEqual(['=IFERROR(Foo!A1,7)', '=IFERROR(Bar!A1,7)']);
    });
});
