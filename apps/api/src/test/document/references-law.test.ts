import { expect, test } from 'bun:test';
import { batchLog, readSheetsSnapshotJson, writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { ImageRecord, Op } from '@workspace/lib/sheets/ops';
import type { Workbook } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import { applyOps } from '../../../../../packages/sheet/src/engine/book/apply-ops';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';
import type { Random } from '../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { below, randomOf } from '../../../../../packages/sheet/src/test/engine/book/book-fixtures';
import { documentReferences } from '../../lib/document/references';
import { compactBook, readBook } from '../../lib/document/sheets';

const SEEDS = Number(process.env['SWEEP_LAW_SEEDS'] ?? 300);

const image = (mediaName: string): ImageRecord => ({ index: 'a0', x: 0, y: 0, width: 10, height: 10, mediaName });

function read(doc: Y.Doc): Workbook {
    const book = readBook(doc);
    if (typeof book === 'string') throw new Error(`refused: ${book}`);
    return book;
}

// The image records a book holds, as [sheet, id, media name].
function images(book: Workbook): [string, string, string][] {
    return [...book.sheets.keys()].flatMap((sheet) =>
        [...book.records.records(sheet, 'image')].map(([id, record]): [string, string, string] => [
            sheet,
            id,
            record.mediaName,
        ]),
    );
}

// One session on one document: a tab that inserts, renames and deletes images, deletes and adds a sheet that holds
// some, and undoes its own steps while they are still in the log; the server's fold of any head of the log, after
// which the tab loads again and holds no undo, as a tab does on a new snapshot; and a sweep with no grace at any moment.
function session(random: Random, seed: number): { sweeps: number; undone: number; swept: number } {
    const doc = new Y.Doc();
    const start = workbookOf({ id: 'S' }, { id: 'T', records: { image: { first: image('first.png') } } }).content();
    writeBookSnapshot(doc, encodeBook({ ...start, g: 1 }), undefined, null);
    // The media folder, and every part a sweep deleted from it.
    const files = new Set(['first.png']);
    const swept = new Set<string>();
    let tab = read(doc);
    let undo: Op[][] = [];
    let minted = 0;
    const counts = { sweeps: 0, undone: 0, swept: 0 };

    // The tab's step: the ops land on its book, go to the log, and their inverse is its undo.
    const send = (ops: Op[], undoable = true) => {
        const inverse = applyOps(tab, ops);
        if (undoable) undo.push(inverse);
        batchLog(doc).push([JSON.stringify({ g: 1, now: 45_000, seed: 1, ops })]);
    };

    for (let step = 0; step < 40; step += 1) {
        const draw = random();
        const held = images(tab);
        const sheets = [...tab.sheets.keys()];
        if (draw < 0.22) {
            minted += 1;
            files.add(`m${minted}.png`);
            const sheet = sheets[below(random, sheets.length)];
            send([{ kind: 'record', sheet, type: 'image', id: `i${minted}`, set: image(`m${minted}.png`), whole: 1 }]);
        } else if (draw < 0.4 && held.length > 0) {
            const [sheet, id] = held[below(random, held.length)];
            send([{ kind: 'record', sheet, type: 'image', id }]);
        } else if (draw < 0.48 && held.length > 0) {
            // A finished upload takes its final name.
            minted += 1;
            files.add(`m${minted}.png`);
            const [sheet, id] = held[below(random, held.length)];
            send([{ kind: 'record', sheet, type: 'image', id, set: { mediaName: `m${minted}.png` } }]);
        } else if (draw < 0.56 && sheets.length > 1) {
            send([{ kind: 'sheet', delete: [sheets[below(random, sheets.length)]] }]);
        } else if (draw < 0.74 && undo.length > 0) {
            // An undo is a batch like any other: what it brings back must still have its file.
            send(undo.pop() ?? [], false);
            counts.undone += 1;
        } else if (draw < 0.86 && batchLog(doc).length > 0) {
            const entries = batchLog(doc).toArray();
            const head = entries.slice(0, 1 + below(random, entries.length));
            const base = readSheetsSnapshotJson(doc);
            const fold = compactBook(base, head, Date.now() + 60_000);
            if (typeof fold === 'string') throw new Error(`refused: ${fold}`);
            expect(writeBookSnapshot(doc, fold.snapshot, base, head)).toBe(true);
            tab = read(doc);
            undo = [];
        } else {
            const named = new Set(documentReferences('sheets', doc).media);
            for (const file of files) {
                if (named.has(file)) continue;
                files.delete(file);
                swept.add(file);
            }
            counts.sweeps += 1;
        }
        // What any reader loads now shows no part a sweep took, and the tab holds what a reader loads.
        const shown = images(read(doc)).map(([, , mediaName]) => mediaName);
        expect(
            shown.filter((name) => swept.has(name)),
            `seed ${seed} step ${step}`,
        ).toEqual([]);
        expect(shown.sort()).toEqual(
            images(tab)
                .map(([, , mediaName]) => mediaName)
                .sort(),
        );
    }
    counts.swept = swept.size;
    return counts;
}

test(`the sweep law: no part a later load shows is ever swept (${SEEDS} sessions)`, () => {
    const total = { sweeps: 0, undone: 0, swept: 0 };
    for (let seed = 1; seed <= SEEDS; seed += 1) {
        const counts = session(randomOf(seed), seed);
        total.sweeps += counts.sweeps;
        total.undone += counts.undone;
        total.swept += counts.swept;
    }
    // The sessions do sweep parts away, and do undo: a sweep that kept everything would pass for nothing.
    expect(total.sweeps).toBeGreaterThan(SEEDS * 3);
    expect(total.undone).toBeGreaterThan(SEEDS * 3);
    expect(total.swept).toBeGreaterThan(SEEDS);
}, 120_000);
