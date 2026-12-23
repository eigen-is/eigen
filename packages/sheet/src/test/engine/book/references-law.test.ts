import { describe, expect, test } from 'bun:test';
import type { BookContent } from '@workspace/lib/sheets/book-codec';
import type { Batch, Op } from '@workspace/lib/sheets/ops';
import { opReferences } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { listedOf, sheetAdd } from '@workspace/lib/test/sheet-runs';
import { applyOps } from '../../../engine/book/apply-ops';
import { Workbook } from '../../../engine/book/workbook';
import { DrawnCases, seedChunks } from '../../seeds';
import { batchOf, copyOf, randomAnyOp, randomBookContent, randomMoveOp, randomSheetOp, someSheet } from './batches';
import type { Random } from './book-fixtures';
import { below, randomOf } from './book-fixtures';
import type { Model } from './model';
import { modelOf } from './model';

type Named = { media: Set<string>; comments: Set<string> };

// The media names and comment ids a book's content holds, on any sheet.
function namedIn({ sheets }: BookContent): Named {
    const named: Named = { media: new Set(), comments: new Set() };
    for (const { records } of sheets) {
        for (const { mediaName } of Object.values(records.image ?? {})) named.media.add(mediaName);
        for (const id of Object.keys(records.comment ?? {})) named.comments.add(id);
    }
    return named;
}

function pick<T>(random: Random, list: readonly T[]): T {
    return list[below(random, list.length)];
}

// An op that brings or changes a medium or a comment: an image made, given another medium or deleted, a comment made,
// moved, deleted or changed while it is gone, a sheet copied whole with its records, a block moved with its comments
// to another sheet, or a sheet deleted or added.
function referenceOp(random: Random, model: Model, book: Workbook): Op {
    const { id: sheet, records } = someSheet(random, model);
    const images = [...records.image.keys()];
    const comments = [...records.comment.keys()];
    const fresh = `${sheet}x${below(random, 6)}`;
    const box = { index: 'a0', x: 1, y: 2, width: 30, height: 40 };
    return pick<() => Op>(random, [
        () => ({
            kind: 'record',
            sheet,
            type: 'image',
            id: fresh,
            set: { ...box, mediaName: `m${below(random, 99)}.png` },
            whole: 1,
        }),
        () => ({
            kind: 'record',
            sheet,
            type: 'image',
            id: pick(random, [...images, fresh]),
            set: { mediaName: `m${below(random, 99)}.png` },
        }),
        () => ({ kind: 'record', sheet, type: 'image', id: pick(random, [...images, fresh]) }),
        () => ({
            kind: 'record',
            sheet,
            type: 'comment',
            id: fresh,
            set: { row: below(random, 14), column: below(random, 8) },
            whole: 1,
        }),
        () => ({
            kind: 'record',
            sheet,
            type: 'comment',
            id: pick(random, [...comments, fresh]),
            set: { row: below(random, 14) },
        }),
        () => ({ kind: 'record', sheet, type: 'comment', id: pick(random, [...comments, fresh]) }),
        () => {
            const part = book.sheets.get(sheet);
            if (!part) return randomSheetOp(random, model);
            const texts = new Map<string, number>();
            const [listed] = listedOf([book.sheetContent(sheet, part, texts)], [...texts.keys()]);
            const add = copyOf(listed, `copy${below(random, 1_000_000)}`);
            return sheetAdd([{ ...add, fields: { ...add.fields, name: `Copy ${below(random, 1000)}` } }]);
        },
        () => randomMoveOp(random, model),
        () => randomSheetOp(random, model),
    ])();
}

function land(book: Workbook, batch: Batch): Op[] | undefined {
    try {
        const inverse = applyOps(book, batch.ops);
        book.setClock(batch.now, batch.seed);
        return inverse;
    } catch (error) {
        if (error instanceof Refusal) return undefined;
        throw error;
    }
}

describe('engine/book — LAW 9: every reference is named by the log or the snapshot', () => {
    const drawn = new DrawnCases();

    test.each(seedChunks(75, 25))(
        'every media name and comment id in the content comes from an op that landed or from the snapshot loaded, seeds %i to %i',
        (first, last) => {
            for (let seed = first; seed <= last; seed += 1) {
                const random = randomOf(seed);
                const start = randomBookContent(random);
                const book = new Workbook(start);
                const named = namedIn(start);
                const undo: Op[][] = [];
                const redo: Op[][] = [];
                for (let step = 0; step < 10; step += 1) {
                    const model = modelOf(book.content());
                    const draw = random();
                    const stack =
                        draw < 0.2 && undo.length > 0 ? undo : draw < 0.3 && redo.length > 0 ? redo : undefined;
                    const ops =
                        stack?.pop() ??
                        batchOf(random, model, (r, m) => (r() < 0.6 ? referenceOp(r, m, book) : randomAnyOp(r, m)), 4)
                            .ops;
                    const inverse = land(book, { g: model.g, now: model.now + 1, seed: step, ops });
                    if (!inverse) {
                        drawn.count('refused');
                        continue;
                    }
                    drawn.count(stack === undo ? 'undone' : stack === redo ? 'redone' : 'landed');
                    (stack === undo ? redo : undo).push(inverse);
                    for (const op of ops) {
                        drawn.count(`${op.kind} landed`);
                        if (op.kind === 'sheet' && 'add' in op && op.add[0].id.startsWith('copy'))
                            drawn.count('copy landed');
                        const { media, comments } = opReferences(op);
                        for (const name of media) named.media.add(name);
                        for (const id of comments) named.comments.add(id);
                    }
                    const held = namedIn(book.content());
                    expect([...held.media].filter((name) => !named.media.has(name))).toEqual([]);
                    expect([...held.comments].filter((id) => !named.comments.has(id))).toEqual([]);
                    const loaded = namedIn(start);
                    for (const name of held.media)
                        drawn.count(`medium from the ${loaded.media.has(name) ? 'snapshot' : 'log'}`);
                    for (const id of held.comments)
                        drawn.count(`comment from the ${loaded.comments.has(id) ? 'snapshot' : 'log'}`);
                }
            }
        },
    );

    test('the seeds above drew every case', () => {
        const floors = {
            'comment from the log': 695,
            'comment from the snapshot': 654,
            'copy landed': 54,
            'format landed': 83,
            'input landed': 77,
            landed: 268,
            'lines landed': 27,
            'medium from the log': 315,
            'medium from the snapshot': 332,
            'move landed': 85,
            'record landed': 391,
            redone: 14,
            refused: 32,
            'reorder landed': 6,
            'sheet landed': 148,
            undone: 59,
        };
        expect(drawn.short(floors)).toEqual([]);
    });
});
