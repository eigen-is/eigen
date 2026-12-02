// The frame: the one way a batch of ops changes a workbook, on every host alike, such as the editor's tab, a peer's and
// the server's fold. It applies the ops in order, each through the applier of its kind, and hands back the batch that
// undoes them. A batch lands whole or not at all: when an op is refused, or the workbook is past twice a limit after an
// op or past a limit after the last, the ops that landed are taken back with their own inverses, unchecked, and the
// refusal is thrown. The ops are trusted, since the validators read them at the door.

import { EditRefusal } from '@workspace/formula';
import { fits, MAX_SHEETS } from '@workspace/lib/sheets/limits';
import type { Op } from '@workspace/lib/sheets/ops';
import type { RefusalKey } from '@workspace/lib/sheets/refusal';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { applyFormat } from './apply-format';
import { applyInput } from './apply-input';
import { applyLines } from './apply-lines';
import { applyMove } from './apply-move';
import { applyRecord } from './apply-record';
import { applyReorder } from './apply-reorder';
import { applySheet } from './apply-sheet';
import type { Workbook } from './workbook';

// The key each reason of the engine's refusal is thrown as: a new reason does not compile until it has one.
const REFUSAL_OF = { 'grid-end': 'grid-end', 'too-long': 'key-too-long' } satisfies Record<
    EditRefusal['reason'],
    RefusalKey
>;

// Returns the inverse batch: the inverse ops of every op, the newest op's first, each restoring the state before
// its op. It throws a `Refusal` with the workbook as it was; any other throw leaves the workbook to be reloaded.
export function applyOps(book: Workbook, ops: readonly Op[]): Op[] {
    // An added sheet is built before anything weighs it, so the sheets are counted here, by id as the applier skips
    // an add of a held sheet: more than the limit after any op refuses the batch with nothing built.
    if (ops.some((op) => op.kind === 'sheet')) {
        const ids = new Set(book.sheets.keys());
        for (const op of ops) {
            if (op.kind !== 'sheet') continue;
            if ('add' in op) for (const { id } of op.add) ids.add(id);
            else if ('copy' in op) {
                if (ids.has(op.copy)) ids.add(op.id);
            } else for (const id of op.delete) ids.delete(id);
            if (ids.size > MAX_SHEETS) throw new Refusal('too-many-sheets');
        }
    }
    // Each op's inverse ops, in the order the ops landed. They are flattened once, as a spread of a long list passes
    // JavaScript's limit on arguments.
    const landed: Op[][] = [];
    try {
        for (const op of ops) {
            landed.push(applyOne(book, op, true));
            const midway = book.over();
            if (midway) throw new Refusal(midway);
        }
        const over = fits(book.weight());
        if (over) throw new Refusal(over);
    } catch (error) {
        // The engine refuses an edit before it writes, as an applier does, so the op that threw left nothing.
        const refusal = error instanceof EditRefusal ? new Refusal(REFUSAL_OF[error.reason]) : error;
        if (refusal instanceof Refusal) takeBack(book, landed.reverse().flat());
        throw refusal;
    }
    close(book, ops);
    return landed.reverse().flat();
}

// Lands the inverse of batches that landed, the newest op's first. The workbook held within the limits before them, so
// a take-back is weighed against none and never refused, whether the frame or a log takes a batch back.
export function takeBack(book: Workbook, inverse: readonly Op[]): void {
    for (const op of inverse) applyOne(book, op, false);
    close(book, inverse);
}

// What ends a batch, landed or taken back, when no applier holds a look id: the sweep renumbers the looks, the sheets
// whose tab place it can have changed go to their places, an added one or one a take-back added again after the last
// tab, and the engine is told the rows the sheets hide and filter, which only an input and a format of cells cannot
// change.
function close(book: Workbook, ops: readonly Op[]): void {
    book.sweepLooks();
    const moved = new Set<string>();
    for (const op of ops) {
        if (op.kind === 'record' && op.type === 'sheet' && op.set.order) moved.add(op.sheet);
        if (op.kind !== 'sheet') continue;
        if ('add' in op) for (const { id } of op.add) moved.add(id);
        else if ('copy' in op) moved.add(op.id);
        else for (const id of op.delete) moved.add(id);
    }
    if (moved.size > 0) book.orderSheets(moved);
    if (ops.some((op) => op.kind !== 'input' && !(op.kind === 'format' && 'ranges' in op))) book.setRowsOut();
}

// An applier checks what its op can be refused for, `checked` also what it can add, and reads what the inverse needs,
// throwing before its first write, then writes, the engine first. It returns the ops that undo its op, in order.
function applyOne(book: Workbook, op: Op, checked: boolean): Op[] {
    switch (op.kind) {
        case 'input':
            return applyInput(book, op, checked);
        case 'format':
            return applyFormat(book, op, checked ? (more) => book.over(more) : undefined);
        case 'record':
            return applyRecord(book, op);
        case 'lines':
            return applyLines(book, op, checked);
        case 'move':
            return applyMove(book, op, checked);
        case 'reorder':
            return applyReorder(book, op, checked);
        case 'sheet':
            return applySheet(book, op, checked);
    }
}
