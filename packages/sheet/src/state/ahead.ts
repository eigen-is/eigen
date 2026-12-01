// What the tab's own edit shows before its worker has answered: the door writes a batch here at once, into the
// painting thread's copy of the dress and its view of the values, and again after every post until the worker has
// taken the batch. Formats run the applier the workbook runs, records go into the copy's record store, and an input's
// cells take their value, or a formula's text with no value yet. A batch that renumbers places waits whole for the
// worker, so does a sheet's new tab place, and a write on a sheet a peer deleted is skipped, so writing again never
// throws.

import type { FormatOp, InputOp, Op, RecordOp, Rect } from '@workspace/lib/sheets/ops';
import { isStructural } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import { omit } from 'es-toolkit';
import { applyFormat } from '../engine/book/apply-format';
import type { DressCopy } from '../engine/book/dress';
import { literalOf } from '../engine/book/extras';
import { ColumnSweep } from '../engine/book/rect-index';
import type { ValueView } from '../engine/book/value-view';

// The cells the batch changed on screen, by sheet, and whether it changed what the layout reads.
export type Ahead = { cells: [sheet: string, rect: Rect][]; laysOut: boolean };

export function writeAhead(dress: DressCopy, view: ValueView, ops: readonly Op[]): Ahead {
    const ahead: Ahead = { cells: [], laysOut: false };
    const flat = ops.filter((op): op is InputOp | FormatOp | RecordOp => !isStructural(op));
    if (flat.length < ops.length) return ahead;
    for (const op of flat) {
        const extras = dress.sheets.get(op.sheet)?.extras;
        if (!extras) continue;
        if (op.kind === 'record') {
            if (op.type !== 'sheet') dress.records.write(op);
            else {
                // The tab strip places the sheets in the order a post gives, so a new place waits for one.
                const set = omit(op.set, ['order']);
                if (Object.keys(set).length === 0) continue;
                dress.records.write({ ...op, set });
            }
            ahead.cells.push([op.sheet, WHOLE_GRID]);
            ahead.laysOut = true;
            continue;
        }
        if (op.kind === 'format') {
            applyFormat(dress, op);
            ahead.laysOut = true;
            for (const rect of 'lines' in op ? [WHOLE_GRID] : op.ranges) ahead.cells.push([op.sheet, rect]);
            continue;
        }
        // The rectangles first, then the listed cells, as the workbook's applier writes them.
        const { sheet, texts = [], runs = [], cells = [] } = op;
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
    return ahead;
}
