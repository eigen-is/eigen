// The one factory of the API's workbook tests: a book a reader reads, and a Yjs doc that stores one, each sheet
// described as the sheet package's factory describes it. A doc stores its book as a snapshot, with the batches after
// it in the log, as a tab leaves a document it has edited.

import { batchLog, writeBookSnapshot } from '@workspace/lib/sheets';
import type { BookContent } from '@workspace/lib/sheets/book-codec';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import type { Batch, Op, Placed } from '@workspace/lib/sheets/ops';
import type { ListedCell } from '@workspace/lib/test/sheet-runs';
import { bookFrom, listedBook } from '@workspace/lib/test/sheet-runs';
import type { EngineBook } from '@workspace/sheet/engine';
import { engineBook } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import type { SheetSpec } from '../../../../../packages/sheet/src/test/book';
import { workbookOf } from '../../../../../packages/sheet/src/test/book';

export type { SheetSpec };

export function bookOf(...specs: SheetSpec[]): EngineBook {
    return engineBook(workbookOf(...specs));
}

// The book's content, computed, or with `uncomputed` every formula's value left out and the book stored as not
// computed, so a reader must compute it.
export function contentOf(specs: readonly SheetSpec[], { uncomputed = false } = {}): BookContent {
    const content = workbookOf(...specs).content();
    if (!uncomputed) return content;
    const formulasOnly = ([r, c, cell]: Placed<ListedCell>): Placed<ListedCell> => {
        if (cell.f === undefined) return [r, c, cell];
        const { v: _v, e: _e, ...rest } = cell;
        return [r, c, rest];
    };
    const listed = listedBook(content);
    const sheets = listed.sheets.map((sheet) => ({ ...sheet, cells: sheet.cells.map(formulasOnly) }));
    return bookFrom({ ...listed, computed: false, sheets });
}

// One batch of ops as the log stores it, on the factory's generation and clock.
export function batchEntry(...ops: Op[]): string {
    const batch: Batch = { g: 0, now: 45_000, seed: 1, ops };
    return JSON.stringify(batch);
}

// A doc whose snapshot holds the book and whose log holds the batches, each pushed in its own transaction as a tab
// sends them.
export function sheetsDocOf(
    specs: readonly SheetSpec[],
    { batches = [], uncomputed = false }: { batches?: readonly Op[][]; uncomputed?: boolean } = {},
    doc = new Y.Doc(),
): Y.Doc {
    writeBookSnapshot(doc, encodeBook(contentOf(specs, { uncomputed })), undefined, null);
    for (const ops of batches) doc.transact(() => batchLog(doc).push([batchEntry(...ops)]));
    return doc;
}
