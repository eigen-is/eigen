// What the tab's own edit shows before its worker has answered: the door writes a batch here at once, into the
// painting thread's copy of the dress and its view of the values, and again after every post until the worker has
// taken the batch. Formats run the workbook's applier, records and a new tab place go into the copy, an added sheet goes
// in blank and an input's cells take their value, or a formula's text with no value yet. A batch that renumbers places,
// a copy or a delete waits whole for the worker, and a write on a sheet a peer deleted is skipped, so it never throws.

import type { Op, Rect } from '@workspace/lib/sheets/ops';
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
    if (ops.some((op) => isStructural(op) && !(op.kind === 'sheet' && 'add' in op))) return ahead;
    // The sheets an add or a new order puts in a new place among the tabs.
    const placed = new Set<string>();
    for (const op of ops) {
        if (op.kind === 'sheet' && 'add' in op) {
            for (const sheet of op.add) {
                if (dress.sheets.has(sheet.id)) continue;
                dress.addSheet({ ...sheet, cells: [] });
                placed.add(sheet.id);
                ahead.cells.push([sheet.id, WHOLE_GRID]);
                ahead.laysOut = true;
            }
            continue;
        }
        if (isStructural(op)) continue;
        const extras = dress.sheets.get(op.sheet)?.extras;
        if (!extras) continue;
        if (op.kind === 'record') {
            dress.records.write(op);
            if (op.type === 'sheet' && op.set.order) placed.add(op.sheet);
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
    if (placed.size > 0) dress.orderSheets(placed);
    return ahead;
}
