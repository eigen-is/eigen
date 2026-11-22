// The two halves of the collab round trip, shared by every test that needs a second client. Mirrors Workbook:
// setContextWithProduce keeps the syncable patches and emits them as ops, and applyOp applies a peer's batch. Kept
// together because a test that uses one almost always uses the other, and the pair is what makes divergence visible.

import { decodeSheetsSnapshot, encodeSheetsSnapshot } from '@workspace/lib/sheets';
import { enablePatches, produce, produceWithPatches } from 'immer';
import { replaySheetsOps } from '../../../engine';
import type { Context } from '../../../state/context';
import { applyOpBatch } from '../../../state/modules/apply-ops';
import { FormulaCache } from '../../../state/modules/formula-cache';
import { pushEntry, recordEntry, redoEntry, stepNewestEntry, undoEntry } from '../../../state/modules/history';
import { dropStructuralEntries, shiftEntries } from '../../../state/modules/history-shift';
import type { History, Op } from '../../../state/types';
import type { PatchOptions } from '../../../state/utils/patch';
import { filterPatch, patchToOp } from '../../../state/utils/patch';
import { committed } from './context';

enablePatches();

export function emitOps(base: Context, recipe: (ctx: Context) => void): Op[] {
    const [next, patches] = produceWithPatches(base, recipe);
    return patchToOp(base, next, filterPatch(patches));
}

// One client's view after a concurrent round: apply your own edit locally, then take the
// peer's ops. Both clients branch from the same base, which is what makes them disagree.
export function clientAfterExchange(base: Context, mine: (ctx: Context) => void, theirs: Op[]): Context {
    return receive(committed(base, produce(base, mine)), theirs);
}

export function syncablePaths(base: Context, recipe: (ctx: Context) => void) {
    const [, patches] = produceWithPatches(base, recipe);
    return filterPatch(patches).map((p) => p.path);
}

// One edit as setContextWithProduce records it: the new state, its ops and its undo entry.
export function author(base: Context, recipe: (ctx: Context) => void, options: PatchOptions = {}) {
    const [produced, patches, inverse] = produceWithPatches(base, recipe);
    const next = committed(base, produced);
    const entry = recordEntry(base, next, filterPatch(patches), filterPatch(inverse), options);
    return {
        next,
        ops: patchToOp(base, next, filterPatch(patches), entry.options),
        patches: filterPatch(patches),
        inverse: filterPatch(inverse),
        entry,
    };
}

// A peer applies a batch as the old Workbook's applyOp did: a batch that fails to apply is dropped, a rename empties
// both stacks, and any other batch ends the structural entries and shifts the rest.
export function receive(ctx: Context, ops: Op[], history: Tab['history'] = { undoList: [], redoList: [] }): Context {
    const applied = applyOpBatch(ctx, ops);
    if (!applied) return ctx;
    let undoList: History[] = [];
    let redoList: History[] = [];
    if (!ops.some(({ op }) => op === 'renameSheet')) {
        undoList = dropStructuralEntries(history.undoList);
        redoList = dropStructuralEntries(history.redoList);
        for (const { move, sheets } of applied.moved) {
            undoList = shiftEntries(undoList, move, sheets);
            redoList = shiftEntries(redoList, move, sheets);
        }
    }
    history.cutByPeer = {
        undo: history.cutByPeer?.undo || undoList.length < history.undoList.length,
        redo: history.cutByPeer?.redo || redoList.length < history.redoList.length,
    };
    history.undoList = undoList;
    history.redoList = redoList;
    return committed(ctx, applied.ctx);
}

// One browser tab: its context and the undo and redo stacks Workbook keeps beside it.
export type Tab = {
    ctx: Context;
    history: { undoList: History[]; redoList: History[]; cutByPeer?: { undo: boolean; redo: boolean } };
};

// Each tab builds its own formula graph, as each browser does.
export const tab = (ctx: Context): Tab => ({
    ctx: produce(ctx, (draft: Context) => {
        draft.formulaCache = new FormulaCache();
    }),
    history: { undoList: [], redoList: [] },
});

// The tab's own edit, recorded as Workbook records it, recalculated dependents included; returns the batch it sends.
export function tabEdit(t: Tab, recipe: (ctx: Context) => void, options?: PatchOptions): Op[] {
    const { next, ops, entry } = author(t.ctx, recipe, options);
    t.ctx = next;
    pushEntry(t.history.undoList, entry);
    t.history.redoList = [];
    return ops;
}

export function tabReceive(t: Tab, ops: Op[]) {
    t.ctx = receive(t.ctx, ops, t.history);
}

// Workbook's handleUndo and handleRedo: the entry changes stacks, and the pure step makes the context and the batch.
export function tabUndo(t: Tab): Op[] {
    const step = stepNewestEntry(t.ctx, t.history.undoList, t.history.redoList, undoEntry);
    if (!step) return [];
    t.ctx = step.ctx;
    return step.ops;
}

export function tabRedo(t: Tab): Op[] {
    const step = stepNewestEntry(t.ctx, t.history.redoList, t.history.undoList, redoEntry);
    if (!step) return [];
    t.ctx = step.ctx;
    return step.ops;
}

// A joiner decodes the stored snapshot, stored cells and no matrix, and replays the batches on it, as a browser that
// opens the workbook and the server's read do.
export const join = (base: Context, batches: Op[][]) =>
    replaySheetsOps(decodeSheetsSnapshot(encodeSheetsSnapshot(base.sheets, { computed: true })), batches);
