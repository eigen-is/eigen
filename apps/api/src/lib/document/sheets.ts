// A workbook's Yjs doc on the server, in the transform process. `readBook` is the one read: the snapshot and the log
// through the one load, then a recalc within the read's time, which every reader shares. `compactBook` folds the head
// of the log into a new snapshot when the document closes, and `replaceBook` builds the book a restore writes over a
// document. The readers that still take the old state, an export, the preview, the search extract and Import… as new
// tabs, read through `readSheetsFromDoc`, `sheetsBook` and `addSheetsBatch` until they move to `readBook`.

import type { Op, Sheet } from '@workspace/lib/sheets';
import {
    batchLog,
    decodeSheetsSnapshot,
    readEntry,
    readSheetsLog,
    readSheetsSnapshotJson,
} from '@workspace/lib/sheets';
import { decodeBook, encodeBook } from '@workspace/lib/sheets/book-codec';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import type { Book, ConditionalFormatFormulaEvaluator, Workbook } from '@workspace/sheet/engine';
import {
    bookOf,
    copySheetName,
    createArrayResolver,
    createCfFormulaEvaluator,
    decodeOrDefault,
    FormulaEngine,
    loadBook,
    mapChartRefs,
    recalcSheets,
    renameSheetTexts,
    replaySheetsOps,
    sheetFinder,
    sheetNameKey,
    withMaterializedData,
} from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import type { SheetsWeight } from '../import/sheets/limits';
import { assertInsertFits } from '../import/sheets/limits';
import type { SheetsWorkbookJson } from './transform/protocol';

// What the server's recalc lets an untrusted workbook's formulas cost. Past any bound the recalc fails like any other,
// and the sheets keep the values they hold.
export const SERVER_RECALC_BUDGET = {
    // The slots the dependency index lists each range in, the range cut to its sheet. A range lies in the 64 × 16
    // blocks it meets, but a long range from the top or left takes one slot per column or row instead.
    maxDependencySlots: 280_000_000,
    // The index entries the formula cells' lookups visit, whether a range covers the cell or not. A range that covers
    // no cell makes no link, so the links alone would not bound the time spent counting.
    maxDependencyVisits: 90_000_000,
    // The links between formulas, one per formula cell a formula reads. They bound the graph's memory, which the slots
    // don't, because a whole column costs one slot but many formulas reading it make many links.
    maxDependencyEdges: 40_000_000,
    // The cells the evaluation of ranges reads, which bounds the recalc time.
    maxCellsRead: 32_000_000,
};

// The time a read gives the formulas nobody computed yet, which the shortest job that reads, a preview, has room for.
const READ_RECALC_MS = 10_000;
// What a fold's run keeps after its deadline for the encode and the reply, and for a batch or a pass that started
// just before it.
const FOLD_MARGIN_MS = 5_000;
// The formulas a pass computes between two looks at the clock. A pass walks each column from its top to where it
// stopped, so many short passes would cost a tall column of formulas a walk each.
const RECALC_PASS = 20_000;

// A stored workbook as every server reader takes it: the book with its log landed and its formulas computed, or the
// key of why no book loads from it, as the load answers. A recalc past the read's time leaves `engine.settled()` false.
export function readBook(doc: Y.Doc): Workbook | RefusalKey {
    // Each entry is read as the load asks for it, so one batch's parse is held at a time.
    const book = loadBook(readSheetsSnapshotJson(doc), batchLog(doc).toArray().values().map(readEntry));
    if (typeof book !== 'string') settle(book, performance.now() + READ_RECALC_MS);
    return book;
}

// The fold: the log's first entries landed on the snapshot's book, as many as start in the first half of the run and
// always the first, then the recalc and the new snapshot. `deadlineAt` is the wall-clock time the run is killed at. A
// book that is not settled by the end is stored as not computed, so nothing stale is trusted. `folded` counts the
// entries the snapshot holds, which is never none: the swap checks the log by them.
export function compactBook(
    snapshot: string | undefined,
    entries: readonly unknown[],
    deadlineAt: number,
): { snapshot: string; folded: number } | RefusalKey {
    // The child's own clock from here, since the wall clock is the one both processes share but can be set.
    const start = performance.now();
    const end = start + deadlineAt - Date.now() - FOLD_MARGIN_MS;
    const landBy = (start + end) / 2;
    let folded = 0;
    // Each entry is read as the load asks for it, so one batch's parse is held at a time.
    const head = function* () {
        for (const entry of entries) {
            folded += 1;
            yield readEntry(entry);
            if (performance.now() >= landBy) return;
        }
    };
    const book = loadBook(snapshot, head());
    if (typeof book === 'string') return book;
    settle(book, end);
    return { snapshot: encodeBook(book.content()), folded };
}

// The book a replacement writes over a document, such as a restored version: the other state's book with its whole
// log landed, computed as far as the run lets, under a generation past its own and past the one of the snapshot it
// replaces, so every reader skips a batch written on either. It answers the key of why no book loads from that state.
export function replaceBook(
    current: string | undefined,
    snapshot: string | undefined,
    entries: readonly unknown[],
    deadlineAt: number,
): { snapshot: string } | RefusalKey {
    const end = performance.now() + deadlineAt - Date.now() - FOLD_MARGIN_MS;
    const book = loadBook(snapshot, entries.values().map(readEntry));
    if (typeof book === 'string') return book;
    settle(book, end);
    const replaced = current === undefined ? null : decodeBook(current);
    return { snapshot: encodeBook({ ...book.content(), g: Math.max(replaced?.g ?? 0, book.g) + 1 }) };
}

// Computes what is left to compute until the book is settled or the clock passes `until`. A book that is not settled
// by then says so itself, and its formulas hold the values they last had.
function settle(book: Workbook, until: number): void {
    while (book.engine.recalc(RECALC_PASS).stopped && performance.now() < until);
}

// A stored workbook is read in the transform process, which loads the Yjs doc first. `recalcError` is set when the
// recalc failed and the sheets keep their replayed values.
export function readSheetsFromDoc(
    doc: Y.Doc,
    { recalc = true }: { recalc?: boolean } = {},
): { sheets: Sheet[]; recalcError: string | null } {
    const { sheets, computed } = decodeOrDefault(readSheetsSnapshotJson(doc));
    // The snapshot stores cells as a list, but the book is built from the dense `data` matrix, which the formula
    // resolver reads too. One far-flung cell makes a huge grid, which the transform's deadline bounds.
    const replayed = replaySheetsOps(sheets, readSheetsLog(doc), undefined, SERVER_RECALC_BUDGET).map(
        withMaterializedData,
    );

    // Only a workbook nobody computed is recalculated, and only for an export: a recalc can outlast a preview or a
    // search extract. A recalc that fails leaves the replayed values, because an export must not fail on it.
    if (!recalc || computed) return { sheets: replayed, recalcError: null };
    try {
        return {
            sheets: recalcSheets(replayed, SERVER_RECALC_BUDGET),
            recalcError: null,
        };
    } catch (e) {
        return { sheets: replayed, recalcError: e instanceof Error ? e.message : String(e) };
    }
}

// The replayed sheets as a reader reads them, until the server loads the book itself: the book, and a sheet's
// conditional-format formulas, which the old engine still evaluates over the old cells.
export type SheetsBook = { book: Book; formulaRule: (sheetId: string) => ConditionalFormatFormulaEvaluator };

// A workbook the book cannot hold, such as two sheets whose names differ only in case, throws here as an unreadable
// snapshot does.
export function sheetsBook(sheets: Sheet[]): SheetsBook {
    const engine = new FormulaEngine();
    const resolver = createArrayResolver(sheets);
    return {
        book: bookOf(sheets),
        formulaRule: (sheetId) => createCfFormulaEvaluator(engine, resolver, sheetId),
    };
}

// Import… as new tabs: one batch of addSheet ops, which an open tab adds live as a peer's and keeps its undo. The
// workbook is replayed as a tab opening it shows it, so a sheet an earlier insert added holds its name.
export function addSheetsBatch(workbook: SheetsWorkbookJson, snapshotJson: string, weight: SheetsWeight): Op[] {
    const current = replaySheetsOps(
        decodeOrDefault(workbook.snapshot).sheets,
        JSON.parse(workbook.batches),
        undefined,
        SERVER_RECALC_BUDGET,
    );
    assertInsertFits(current, weight);
    const imported = decodeSheetsSnapshot(snapshotJson);
    const taken = current.map((sheet) => sheet.name);
    const renames = new Map<string, string>();
    const fresh = imported.map((sheet) => {
        const clashes = taken.some((other) => sheetNameKey(other) === sheetNameKey(sheet.name));
        const name = clashes ? copySheetName(sheet.name, taken) : sheet.name;
        if (name !== sheet.name) renames.set(sheet.name, name);
        taken.push(name);
        return { id: crypto.randomUUID(), name };
    });
    const ids = new Map(imported.map((sheet, i) => [sheet.id, fresh[i].id]));
    const findImported = sheetFinder(imported);

    return imported.map((source, i): Op => {
        const { id, name } = fresh[i];
        const sheet = renameSheetTexts(source, findImported, renames);
        const charts = Object.fromEntries(
            Object.entries(sheet.charts ?? {}).map(([key, chart]) => [
                key,
                mapChartRefs(chart, (ref) => {
                    const sheetId = ids.get(ref.sheetId);
                    return sheetId ? { ...ref, sheetId } : ref;
                }),
            ]),
        );
        const value: Sheet = { ...sheet, id, name, order: current.length + i, charts };
        return { op: 'addSheet', id, path: [], value };
    });
}
