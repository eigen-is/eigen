// THE MIRROR LAW. The copy an editor's painting thread keeps, a value view and a dress fed only by what the worker's
// body posts, reads the same as a workbook that took the same batches on its own: every sheet, part, cell, value and
// formula, after the load and after every burst of batches, refused ones and ones of another generation among them.
// Each post crosses as a real one does, its typed arrays transferred, so the body keeps none it handed over. A sheet
// renamed to the name a formula already reads binds that formula, which the copy must show too.

import { describe, expect, test } from 'bun:test';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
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
import { modelAfter, modelOf } from './model';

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
    test('the copy fed by the body reads as a workbook that took the same batches', () => {
        let batches = 0;
        let refused = 0;
        let cells = 0;
        for (let seed = 1; seed <= BOOKS; seed += 1) {
            const random = randomOf(seed);
            const content = randomBookContent(random);
            let model = modelOf(content);
            const snapshot = encodeBook(content);
            const head = loadBook(snapshot, []);
            if (typeof head === 'string') throw new Error(`seed ${seed}: ${head}`);
            const { copy, take } = copyOf();
            const body = new BookWorker(take);
            const same = (at: string) => {
                while (head.engine.recalc(Number.POSITIVE_INFINITY).stopped);
                body.recalc();
                const mine = read(cellsOf(copy.dress, copy.view), copy.dress);
                const theirs = read(cellsOf(head, head.engine), head);
                for (const sheet of theirs) cells += sheet.cells.length;
                try {
                    expect(mine).toEqual(theirs);
                } catch (error) {
                    throw new Error(`seed ${seed} ${at}: ${error}`);
                }
                const last = copy.posts.at(-1);
                expect(last?.t === 'book' && last.settled).toBe(true);
            };
            body.take({ t: 'load', snapshot, batches: [] });
            same('load');
            for (let step = 0; step < STEPS; step += 1) {
                // One to three batches before the recalc, as batches posted during one land together.
                for (let burst = below(random, 4) === 0 ? 1 + below(random, 3) : 1; burst > 0; burst -= 1) {
                    const drawn = batchOf(random, model, randomAnyOp);
                    // Now and then a batch of another generation, which every reader skips whole.
                    const batch: Batch = below(random, 25) === 0 ? { ...drawn, g: drawn.g + 1 } : drawn;
                    let refusal: RefusalKey | undefined;
                    if (batch.g === head.g) {
                        try {
                            applyOps(head, batch.ops);
                            head.setClock(batch.now, batch.seed);
                            const next = modelAfter(model, batch);
                            if (typeof next !== 'string') model = next;
                        } catch (error) {
                            if (!(error instanceof Refusal)) throw error;
                            refusal = error.key;
                            refused += 1;
                        }
                    }
                    body.take({ t: 'batch', batch });
                    batches += 1;
                    const answer = copy.posts.at(-1);
                    expect(answer?.t === 'book' ? answer.refusal : 'no answer').toBe(refusal);
                }
                same(`step ${step}`);
            }
        }
        expect(batches).toBeGreaterThanOrEqual(BOOKS * STEPS);
        expect(refused).toBeGreaterThan(0);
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
        body.take({ t: 'load', snapshot, batches: [] });
        const formulas: string[] = [];
        for (const name of ['Foo', 'Bar']) {
            const batch: Batch = {
                g: 0,
                now: 45_000,
                seed: 1,
                ops: [{ kind: 'record', sheet: 'b', type: 'sheet', id: 'b', set: { name } }],
            };
            applyOps(head, batch.ops);
            head.engine.recalc(Number.POSITIVE_INFINITY);
            body.take({ t: 'batch', batch });
            body.recalc();
            const mine = read(cellsOf(copy.dress, copy.view), copy.dress);
            expect(mine).toEqual(read(cellsOf(head, head.engine), head));
            formulas.push(String(mine[0].cells[0][5]));
        }
        // The value never changed: only the post of the rename tells the copy the formula now reads the sheet.
        expect(formulas).toEqual(['=IFERROR(Foo!A1,7)', '=IFERROR(Bar!A1,7)']);
    });
});
