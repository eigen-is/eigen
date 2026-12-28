// The border round a merge. A file states it on the merge's first cell, whose far sides are the merge's own, and Eigen
// draws each side from the cells along it. So the grid's reader takes a first cell's border here and lays it on the
// cells at the edge as it comes to them, under what those state themselves.

import type { CellBorderSides } from '@workspace/lib/sheets';
import { BORDER_LOOK_KEYS, lookBorderSides, mergeEdgeSides } from '@workspace/lib/sheets';
import type { Rect, Span } from '@workspace/lib/sheets/ops';
import { odfWork } from '../../../odf/odf';
import type { GridCell, Look } from '../grid';

// What a look made here takes, which is mostly memory: a file can pair any look with any border.
const LOOK_WORK = 500;

type Edge = { sides: CellBorderSides; rect: Rect };

export function mergeBorders() {
    // The edge cells still to come, by row and column.
    const rows = new Map<number, Map<number, Edge>>();
    const sidesOf = new Map<Look, CellBorderSides>();
    // One look for each it makes, so a workbook of merges wears a few.
    const made = new Map<string, Look>();
    const ids = new Map<object, number>();
    const idOf = (item: object) => {
        const id = ids.get(item) ?? ids.size;
        ids.set(item, id);
        return id;
    };
    const lay = (look: Look, row: number, column: number, { sides, rect }: Edge, isFirst: boolean): Look => {
        const edge = mergeEdgeSides(sides, rect, row, column) ?? {};
        const key = `${idOf(look)} ${idOf(sides)} ${Object.keys(edge).join('')} ${isFirst}`;
        const known = made.get(key);
        if (known) return known;
        odfWork.charge(LOOK_WORK);
        const laid = { ...look, attrs: withSides(look, edge, isFirst) };
        made.set(key, laid);
        return laid;
    };
    return {
        // The look a merge's first cell keeps, once the cells at the merge's edge have their sides of its border.
        spread: (look: Look, rect: Rect): Look => {
            const sides = sidesOf.get(look) ?? lookBorderSides(look.attrs);
            if (!sides) return look;
            sidesOf.set(look, sides);
            const edge = { sides, rect };
            const [top, left, bottom, right] = rect;
            for (let row = top; row <= bottom; row++) {
                const cells = rows.get(row) ?? new Map<number, Edge>();
                rows.set(row, cells);
                const step = row === top || row === bottom ? 1 : Math.max(1, right - left);
                for (let column = left; column <= right; column += step) cells.set(column, edge);
            }
            rows.get(top)?.delete(left);
            return lay(look, top, left, edge, true);
        },
        // The look of a cell that holds something, with the sides of the merge it is at the edge of.
        over: (look: Look, row: number, column: number): Look => {
            const cells = rows.get(row);
            const edge = cells?.get(column);
            if (!cells || !edge) return look;
            cells.delete(column);
            return lay(look, row, column, edge, false);
        },
        // The edge cells left in rows that are read whole, as places that hold a look alone.
        *left([first, last]: Span, lookAt: (column: number) => Look): Generator<GridCell> {
            if (rows.size === 0) return;
            for (let row = first; row <= last; row++) {
                for (const [column, edge] of rows.get(row) ?? [])
                    yield { row, column, look: lay(lookAt(column), row, column, edge, false) };
                rows.delete(row);
            }
        },
    };
}

// A first cell has only the sides it draws itself, and any other cell its own before the merge's.
function withSides({ attrs }: Look, edge: CellBorderSides, isFirst: boolean): Look['attrs'] {
    const sides = Object.fromEntries(
        BORDER_LOOK_KEYS.flatMap(([side, key]) => (edge[side] ? [[key, edge[side]]] : [])),
    );
    if (!isFirst) return { ...sides, ...attrs };
    const { bdt: _t, bdb: _b, bdl: _l, bdr: _r, bdd: _d, ...rest } = attrs;
    return { ...rest, ...sides };
}
