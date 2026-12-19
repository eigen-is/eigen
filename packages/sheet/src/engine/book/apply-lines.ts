// The applier of a `lines` op, which the frame calls for each op of a batch: spans of rows or columns of a sheet
// inserted or deleted, all in one pass. Every part of the workbook follows through one map of the op: the engine's
// cells and formulas, the looks, the line keys, what cells hold beyond a value, and the records and links of every
// sheet. An insert that would push anything off the grid's end is refused, so its inverse is the delete. A delete's
// inverse inserts the same spans, then writes back the looks, links, keys, cells and formulas the edit could not keep.

import { GONE, GRID_COLUMNS, GRID_ROWS, mapIndex } from '@workspace/formula/text';
import type { FormatOp, InputOp, LinesOp, RecordOp, Rect, Span } from '@workspace/lib/sheets/ops';
import { Refusal } from '@workspace/lib/sheets/refusal';
import { planLinks, wornLooks } from './apply-format';
import { inputOfBlocks, lostInputs } from './apply-input';
import { LineMap, linkAfter } from './record-lines';
import type { Workbook } from './workbook';

// `checked`, an insert of rows throws before a write when the cells it pushes down would leave the workbook over the
// limit inside a batch: each column grows by the rows inserted above its last cell.
export function applyLines(book: Workbook, op: LinesOp, checked: boolean): (LinesOp | FormatOp | InputOp | RecordOp)[] {
    const part = book.sheets.get(op.sheet);
    // A peer may have deleted the sheet after the op was written: every reader skips the op alone.
    if (!part) return [];
    const { sheet, rows, insert, spans } = op;
    const { bands, extras } = part;
    const keys = rows ? part.rows : part.columns;
    const map = new LineMap(op);
    const { axis } = map;
    // The lines an insert pushes off the grid must be empty, or no delete brings them back. The engine refuses the
    // insert for a value or a formula on them, the parts for what they hold.
    if (
        insert &&
        (bands.wouldPush(map) || keys.wouldPush(map) || extras.wouldPush(map) || book.records.wouldPush(map))
    ) {
        throw new Refusal('grid-end');
    }
    const plan = book.records.planLines(map);
    if (plan === 'key-too-long') throw new Refusal(plan);
    const links = planLinks(
        book,
        (link) => map.through(() => linkAfter(link, map)),
        (on, here, row, column) => {
            if (on !== sheet) return [here, row, column];
            const line = mapIndex(axis, rows ? row : column);
            if (line === GONE) return null;
            return rows ? [here, line, column] : [here, row, line];
        },
    );
    if (checked && insert && rows) {
        let slots = 0;
        for (let column = book.engine.lastColumn(sheet); column >= 0; column -= 1) {
            const last = book.engine.columnLength(sheet, column) - 1;
            if (last >= axis.at[0]) slots += mapIndex(axis, last) - last;
        }
        const over = book.over({ slots });
        if (over) throw new Refusal(over);
    }
    const deleted = spans.map(
        ([first, last]): Rect => (rows ? [first, 0, last, GRID_COLUMNS - 1] : [0, first, GRID_ROWS - 1, last]),
    );
    // Read before the write, as the engine held it: where the lines stand again once the inverse has inserted them.
    const content = insert ? undefined : inputOfBlocks(book, sheet, extras, deleted);

    // The engine refuses with nothing written, here or in a part, and after it nothing refuses.
    const result = book.engine.editLines({ sheet, rows, insert, spans });
    // The inverse of a delete inserts each span like the line before it, or at the grid's start like the line it
    // pushes on, so only a span that wore another look than that line wears beside it is written back, plain included.
    const worn: [look: number, rect: Rect][] = [];
    let span = 0;
    for (const { c0, c1, r0, r1, look } of bands.lines(map)) {
        // The deleted spans come in line order within each stretch of columns.
        if (spans[span][0] > (rows ? r0 : c0)) span = 0;
        while (spans[span][1] < (rows ? r0 : c0)) span += 1;
        const [first] = spans[span];
        const like = first > 0 ? mapIndex(axis, first - 1) : 0;
        if (rows) {
            // The columns of one deleted span wear one look on any row, before the delete and after.
            if (bands.look(like, c0) !== look) worn.push([look, [r0, c0, r1, c1]]);
            continue;
        }
        for (const beside of bands.spans([r0, like, r1, like])) {
            if (beside.look !== look) worn.push([look, [beside.r0, c0, beside.r1, c1]]);
        }
    }
    const keyed = new Map<string, FormatOp & { spans: Span[] }>();
    for (const [lines, attrs] of keys.lines(map)) {
        const held = JSON.stringify(attrs);
        const format = keyed.get(held);
        if (format) format.spans.push(lines);
        else keyed.set(held, { kind: 'format', sheet, lines: rows ? 'rows' : 'columns', spans: [lines], set: attrs });
    }
    extras.lines(map);
    plan.commit();

    const back: LinesOp = { kind: 'lines', sheet, rows, insert: !insert, spans, ...(!insert && { like: 'before' }) };
    // Lossy formulas are read with the links their cells held, as undo writes those cells back whole once the inverse
    // edit has put the links back.
    const lost = lostInputs(book, result, back);
    links.commit();
    return [
        back,
        ...wornLooks(book, sheet, worn),
        ...links.restore,
        ...keyed.values(),
        ...(content ? [content] : []),
        ...plan.restore,
        ...lost,
    ];
}
