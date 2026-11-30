// The writers that land blocks of cells: `fill` repeats a source rectangle over the rest of a target, as Ctrl+D,
// Ctrl+R and the fill handle do, and `blockOps` is the batch that writes landings, what each cell of a block holds and
// the look it wears. A formula lands as its stored text, which names its cells by their distance, so it reads the
// cells beside each landing. A fill copies: it continues no series.

import type { CellAttrs, FormatOp, InputContent, InputOp, Op, Placed, Rect } from '@workspace/lib/sheets/ops';
import { LOOK_KEYS, textIndex } from '@workspace/lib/sheets/ops';
import type { Sheet } from '../../engine/book/handle';
import type { Context } from '../context';
import { normalizeSelection } from '../modules/selection';
import type { Apply } from '../session';

// A rectangle of cells that all take what the cell at `from` holds and wears.
export type Landing = { rect: Rect; from: readonly [row: number, column: number] };

// The ops that land every landing, the formats first as a batch lists them: one format for each look, set whole, then
// one input, its rectangles as runs and its single cells listed in column order.
export function blockOps(sheet: Sheet, landings: readonly Landing[]): Op[] {
    const texts = new Map<string, number>();
    const input: InputOp = { kind: 'input', sheet: sheet.id };
    const runs: [Rect, InputContent | null][] = [];
    const cells: Placed<InputContent | null>[] = [];
    const worn = new Map<Readonly<CellAttrs>, Rect[]>();
    for (const { rect, from } of landings) {
        const held = sheet.content(from[0], from[1]);
        let content: InputContent | null = null;
        if (held) {
            const { f, ...rest } = held;
            content = f === undefined ? rest : { ...rest, f: textIndex(texts, f) };
        }
        if (rect[0] === rect[2] && rect[1] === rect[3]) cells.push([rect[0], rect[1], content]);
        else runs.push([rect, content]);
        const look = sheet.look(from[0], from[1]);
        worn.set(look, [...(worn.get(look) ?? []), rect]);
    }
    const formats = [...worn].map(([look, ranges]): FormatOp => {
        const clear = LOOK_KEYS.filter((key) => look[key] === undefined);
        return { kind: 'format', sheet: sheet.id, ranges, set: { ...look }, clear };
    });
    if (texts.size > 0) input.texts = [...texts.keys()];
    if (runs.length > 0) input.runs = runs;
    if (cells.length > 0) input.cells = cells.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    return [...formats, input];
}

// Repeats `source` over the cells of `target` outside it, tile by tile from the source's corner, and selects the
// target. `target` holds the source and shares its rows or its columns.
export function fill(ctx: Context, apply: Apply, source: Rect, target: Rect): void {
    const sheet = ctx.book.sheet(ctx.currentSheetId);
    if (!sheet || !ctx.allowEdit) return;
    const [top, left, bottom, right] = source;
    const height = bottom - top + 1;
    const width = right - left + 1;
    const down = target[1] === left && target[3] === right;
    const landings: Landing[] = [];
    // A source one line thick lands as one rectangle a line, any other cell by cell.
    if (down && height === 1) {
        for (let column = left; column <= right; column += 1) {
            if (target[0] < top) landings.push({ rect: [target[0], column, top - 1, column], from: [top, column] });
            if (target[2] > top) landings.push({ rect: [top + 1, column, target[2], column], from: [top, column] });
        }
    } else if (!down && width === 1) {
        for (let row = top; row <= bottom; row += 1) {
            if (target[1] < left) landings.push({ rect: [row, target[1], row, left - 1], from: [row, left] });
            if (target[3] > left) landings.push({ rect: [row, left + 1, row, target[3]], from: [row, left] });
        }
    } else {
        for (let column = target[1]; column <= target[3]; column += 1) {
            for (let row = target[0]; row <= target[2]; row += 1) {
                if (row >= top && row <= bottom && column >= left && column <= right) continue;
                const from = [
                    top + ((((row - top) % height) + height) % height),
                    left + ((((column - left) % width) + width) % width),
                ] as const;
                landings.push({ rect: [row, column, row, column], from });
            }
        }
    }
    if (landings.length === 0) return;
    apply(blockOps(sheet, landings));
    ctx.selections = normalizeSelection(ctx, [{ row: [target[0], target[2]], column: [target[1], target[3]] }]);
}
