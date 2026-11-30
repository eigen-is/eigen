// What the tab's own edit shows before its worker has answered: the door writes a batch here at once, into the
// painting thread's copy of the dress and its view of the values, and again after every post until the worker has
// taken the batch. Formats run the applier the workbook runs, and an input's cells take their value, or a formula's
// text with no value yet. A batch that renumbers places or writes a record waits whole for the worker, and a write
// on a sheet a peer deleted is skipped, so writing again never throws.

import type { InputOp, Op, Rect } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { applyFormat } from '../engine/book/apply-format';
import type { DressCopy } from '../engine/book/dress';
import { literalOf } from '../engine/book/extras';
import { ColumnSweep } from '../engine/book/rect-index';
import type { ValueView } from '../engine/book/value-view';

// The cells the batch changed on screen, by sheet, and whether it changed what the layout reads.
export type Ahead = { cells: [sheet: string, rect: Rect][]; laysOut: boolean };

export function writeAhead(dress: DressCopy, view: ValueView, ops: readonly Op[]): Ahead {
    const ahead: Ahead = { cells: [], laysOut: false };
    if (ops.some((op) => isStructural(op) || op.kind === 'record')) return ahead;
    for (const op of ops) {
        if (op.kind !== 'input' && op.kind !== 'format') continue;
        if (!dress.sheets.has(op.sheet)) continue;
        if (op.kind === 'input') writeInput(dress, view, op, ahead);
        else {
            applyFormat(dress, op);
            ahead.laysOut = true;
            for (const rect of 'lines' in op ? [WHOLE_GRID] : op.ranges) ahead.cells.push([op.sheet, rect]);
        }
    }
    return ahead;
}

// The rectangles first, then the listed cells, as the workbook's applier writes them.
function writeInput(dress: DressCopy, view: ValueView, op: InputOp, ahead: Ahead): void {
    const { sheet, texts = [], runs = [], cells = [] } = op;
    const extras = dress.sheets.get(sheet)?.extras;
    if (!extras) return;
    for (const [rect, content] of runs) {
        const formula = content?.f === undefined ? null : texts[content.f];
        view.write(sheet, rect, content === null ? null : literalOf(content), formula);
        ahead.cells.push([sheet, rect]);
    }
    if (runs.length > 0)
        extras.fill(
            new ColumnSweep(runs.map(([rect]) => rect)),
            runs.map(([, content]) => content ?? {}),
        );
    for (const [row, column, content] of cells) {
        const formula = content?.f === undefined ? null : texts[content.f];
        const rect: Rect = [row, column, row, column];
        view.write(sheet, rect, content === null ? null : literalOf(content), formula);
        extras.write(row, column, content ?? {});
        ahead.cells.push([sheet, rect]);
    }
}
