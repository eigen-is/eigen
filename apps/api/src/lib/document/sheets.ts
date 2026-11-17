// A workbook's Yjs doc, read and written on the server. The transform process reads it as Sheet[], replaying the
// pending ops over the snapshot as a browser does, and the HTML export, the preview and the search extract read those
// sheets as one book. It also folds the head of the ops into a new snapshot when the document closes, and builds the
// addSheet ops an Import… as new tabs pushes.

import type { Op, Sheet } from '@workspace/lib/sheets';
import {
    decodeSheetsSnapshot,
    encodeSheetsSnapshot,
    readSheetsLog,
    readSheetsSnapshotJson,
} from '@workspace/lib/sheets';
import type { Book, ConditionalFormatFormulaEvaluator } from '@workspace/sheet/engine';
import {
    bookContentOf,
    cellsOf,
    copySheetName,
    createArrayResolver,
    createCfFormulaEvaluator,
    decodeOrDefault,
    FormulaEngine,
    mapChartRefs,
    recalcSheets,
    renameSheetTexts,
    replaySheetsOps,
    replaySheetsSteps,
    SkippedRecompute,
    sheetFinder,
    sheetNameKey,
    Workbook,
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

// What a compaction's run keeps after its fold's deadline: the encode and the reply, and the part of the last batch no
// check reaches, such as a row op's shift and formula rewrite.
const FOLD_MARGIN_MS = 5_000;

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
        book: cellsOf(new Workbook(bookContentOf(sheets))),
        formulaRule: (sheetId) => createCfFormulaEvaluator(engine, resolver, sheetId),
    };
}

// A compaction folds the head of the log, the batches it replays before `deadlineAt`, the wall-clock time its job is
// killed at. A batch past the deadline or a budget would store values a browser computes differently, so it waits.
export function compactSheetsSnapshot(
    snapshotJson: string | null,
    batchesJson: string,
    deadlineAt: number,
): { snapshot: string; dropped: number; folded: number } {
    // The child's own clock from here, since the wall clock is the one both processes share but can be set.
    const deadline = performance.now() + deadlineAt - Date.now() - FOLD_MARGIN_MS;
    const { sheets, computed } = decodeOrDefault(snapshotJson);
    // Time bounds the fold, not the cells it reads, whose cost varies with the formulas.
    const budgets = { ...SERVER_RECALC_BUDGET, maxCellsRead: Number.POSITIVE_INFINITY, deadline };
    let replayed = sheets;
    let folded = 0;
    let dropped = 0;
    for (const step of replaySheetsSteps(sheets, JSON.parse(batchesJson), budgets)) {
        if (step.dropped instanceof SkippedRecompute) {
            if (folded === 0) throw step.dropped;
            break;
        }
        if (step.dropped !== null) dropped += 1;
        replayed = step.sheets;
        folded += 1;
        if (performance.now() > deadline) break;
    }
    // The compaction never recalculates, so a workbook nobody computed stays uncomputed, and an export computes it.
    return { snapshot: encodeSheetsSnapshot(replayed, { computed }), dropped, folded };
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
