// The old state's cell borders: a toolbar layout expanded into each cell's own sides, a clear, and the sides a paste,
// fill or move carries onto other cells. Storage keeps every side a cell was given, so an unmerge shows them again.

import type { BorderSide, BorderType, CellBorderSides, MergeCell } from '@workspace/lib/sheets';
import { cloneSides, forEachInRect, mergeEdgeSides } from '@workspace/lib/sheets';
import type { Context } from '../context';
import type { Selection, SheetConfig } from '../types';
import { getSheetIndex } from '../utils';

type BorderSideKey = keyof CellBorderSides;

// The sides a carry moves, a merged cell's on the merge's outer edge only. Hidden rows and columns keep theirs, since a
// carry still moves them.
export function getBorderInfoCompute(
    ctx: Context,
    sheetId: string,
    range: [rowSt: number, rowEd: number, colSt: number, colEd: number],
): Record<string, CellBorderSides> {
    const computed: Record<string, CellBorderSides> = {};
    const index = getSheetIndex(ctx, sheetId);
    if (index == null) return computed;
    const { config: cfg, data } = ctx.sheets[index];
    const map = cfg?.borderInfo;
    if (!map || !data) return computed;

    forEachInRect(map, ...range, (key, r, c) => {
        const anchor = data[r]?.[c]?.mc;
        const mc: MergeCell | undefined = anchor && cfg.merge?.[`${anchor.r}_${anchor.c}`];
        const sides = mc ? mergeEdgeSides(map[key], [mc.r, mc.c, mc.r + mc.rs - 1, mc.c + mc.cs - 1], r, c) : map[key];
        if (sides) computed[key] = sides;
    });
    return computed;
}

function removeSide(map: Record<string, CellBorderSides>, r: number, c: number, key: BorderSideKey) {
    const entry = map[`${r}_${c}`];
    if (!entry) return;
    delete entry[key];
    if (Object.keys(entry).length === 0) delete map[`${r}_${c}`];
}

// Mirror of removeSide: overrides one side of an EXISTING neighbor entry, never creating one.
function overrideSide(
    map: Record<string, CellBorderSides>,
    r: number,
    c: number,
    key: BorderSideKey,
    side: BorderSide,
) {
    const entry = map[`${r}_${c}`];
    if (entry) entry[key] = { style: side.style, color: side.color };
}

// Carries a source cell's computed sides onto a destination cell (paste, fill, move,
// format painter): a source without sides clears the destination, so a plain cell
// pasted over a bordered one leaves it plain.
export function carrySides(map: Record<string, CellBorderSides>, r: number, c: number, sides?: CellBorderSides) {
    if (sides) map[`${r}_${c}`] = cloneSides(sides);
    else delete map[`${r}_${c}`];
}

export function clearSides(
    map: Record<string, CellBorderSides> | undefined,
    rowSt: number,
    rowEd: number,
    colSt: number,
    colEd: number,
) {
    if (map) forEachInRect(map, rowSt, rowEd, colSt, colEd, (key) => delete map[key]);
}

// Expands a toolbar layout into the cells' own sides. A border belongs to the cell it was
// drawn on — no neighbor key is ever created (that would clobber a peer's write to it), but
// an EXISTING outside neighbor's facing side is overridden so a stale mirror can't repaint
// the shared edge (border-none clears the same facing sides symmetrically).
export function applyBorder(cfg: SheetConfig, type: BorderType, side: BorderSide, ranges: Selection[]) {
    const map = (cfg.borderInfo ??= {});
    for (const { row, column } of ranges) {
        const [r1, r2] = row;
        const [c1, c2] = column;
        if (type === 'border-none') {
            // The outside neighbors lose their facing side too, so the shared edges go fully blank.
            clearSides(map, r1, r2, c1, c2);
            for (let c = c1; c <= c2; c += 1) {
                removeSide(map, r1 - 1, c, 'b');
                removeSide(map, r2 + 1, c, 't');
            }
            for (let r = r1; r <= r2; r += 1) {
                removeSide(map, r, c1 - 1, 'r');
                removeSide(map, r, c2 + 1, 'l');
            }
            continue;
        }
        for (let r = r1; r <= r2; r += 1) {
            for (let c = c1; c <= c2; c += 1) {
                // The key is created by the cell's first side only, so the sync patch stays
                // granular and a cell that takes no side gets no entry; each side is a fresh object.
                let entry: CellBorderSides | undefined;
                const set = (key: BorderSideKey) => {
                    (entry ??= map[`${r}_${c}`] ??= {})[key] = { style: side.style, color: side.color };
                    // On the range's outer edge, override the facing side of an existing outside neighbor.
                    if (key === 'l' && c === c1) overrideSide(map, r, c - 1, 'r', side);
                    else if (key === 'r' && c === c2) overrideSide(map, r, c + 1, 'l', side);
                    else if (key === 't' && r === r1) overrideSide(map, r - 1, c, 'b', side);
                    else if (key === 'b' && r === r2) overrideSide(map, r + 1, c, 't', side);
                };
                switch (type) {
                    case 'border-all':
                        set('l');
                        set('r');
                        set('t');
                        set('b');
                        break;
                    case 'border-slash':
                        set('s');
                        break;
                    case 'border-outside':
                        if (r === r1) set('t');
                        if (r === r2) set('b');
                        if (c === c1) set('l');
                        if (c === c2) set('r');
                        break;
                    case 'border-inside':
                        // Inner edges expressed once, as the top/left side of the cell below/right.
                        if (r > r1) set('t');
                        if (c > c1) set('l');
                        break;
                    case 'border-horizontal':
                        // First row takes the edge below it, last row the edge above, inner rows
                        // both — so a single-row range still gets a bottom edge.
                        if (r !== r1) set('t');
                        if (r === r1 || r !== r2) set('b');
                        break;
                    case 'border-vertical':
                        if (c !== c1) set('l');
                        if (c === c1 || c !== c2) set('r');
                        break;
                    case 'border-left':
                        if (c === c1) set('l');
                        break;
                    case 'border-right':
                        if (c === c2) set('r');
                        break;
                    case 'border-top':
                        if (r === r1) set('t');
                        break;
                    case 'border-bottom':
                        if (r === r2) set('b');
                        break;
                }
            }
        }
    }
}
