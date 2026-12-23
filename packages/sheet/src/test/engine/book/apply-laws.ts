// The one loop of the appliers' random laws: batches drawn against the model of a book, each landed or refused on the
// workbook and held to the laws. A law, such as the one over moves, brings its own mix of ops and looks at each step
// for the cases it is about.

import { expect } from 'bun:test';
import type { Batch, Op } from '@workspace/lib/sheets/ops';
import { readBatch } from '@workspace/lib/sheets/ops-validate';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { applyOps } from '../../../engine/book/apply-ops';
import { Workbook } from '../../../engine/book/workbook';
import type { Book, Random } from './book-fixtures';
import { bytes } from './bytes';
import type { Model } from './model';
import { expectReads, modelAfter, modelOf } from './model';
import { refusalOf } from './room-fixtures';

// A batch that was held to the laws: the model and the bytes before it, and the refusal or what it left.
type Step = { book: Workbook; batch: Batch; model: Model; before: string } & (
    | { refused: RefusalKey }
    | { refused?: undefined; next: Model; inverse: Op[]; after: string }
);

// A batch as a host lands it: the ops, then the clock of the batch, which a refused batch never reaches.
export function land(book: Workbook, { ops, now, seed }: Pick<Batch, 'ops' | 'now' | 'seed'>): Op[] {
    const inverse = applyOps(book, ops);
    book.setClock(now, seed);
    return inverse;
}

// LAW 1: the batch is refused with the key, and the book holds the bytes and reads as the model it had before.
export function expectRefused(book: Workbook, model: Model, batch: Batch, key: RefusalKey): void {
    const before = bytes(book);
    expect(refusalOf(() => land(book, batch))).toBe(key);
    expect(bytes(book)).toBe(before);
    expectReads(book, model);
}

// The steps of one random book. LAW 1 on each refused batch, and on each that lands law 6 and law 8, by the model's
// reads, and LAW 2: its inverse passes the validators and restores the book, and the inverse of that brings it back.
export function* lawSteps(
    random: Random,
    content: Book,
    rounds: number,
    draw: (random: Random, model: Model) => Batch,
): Generator<Step> {
    const book = new Workbook(content);
    let model = modelOf(content);
    for (let round = 0; round < rounds; round += 1) {
        const batch = draw(random, model);
        const before = bytes(book);
        const next = modelAfter(model, batch);
        if (typeof next === 'string') {
            expectRefused(book, model, batch, next);
            yield { book, batch, model, before, refused: next };
            continue;
        }
        const inverse = land(book, batch);
        expectReads(book, next);
        const after = bytes(book);
        const text = JSON.stringify({ ...batch, ops: inverse });
        expect(readBatch(text)).toEqual(JSON.parse(text));
        const again = land(book, { ...model, ops: inverse });
        expect(bytes(book)).toBe(before);
        expectReads(book, model);
        land(book, { ...batch, ops: again });
        expect(bytes(book)).toBe(after);
        expectReads(book, next);
        yield { book, batch, model, before, next, inverse, after };
        model = next;
    }
}
