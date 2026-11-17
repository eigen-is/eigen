// A sheet's cell borders as every reader and writer sees them: what each stored style number draws, the CSS of a
// cell's sides, the walks over the `r_c`-keyed border map, such as its extent, a look's sides and a merge's outer sides. Readers and
// writers such as the editor's canvas, the exports and the xlsx reader and writer share it, so none of them disagrees
// about a border.

import type { CellAttrs } from './ops';
import type { BorderStyleName, CellBorderSides, MergeCell } from './types';

export const BORDER_SIDE_CSS = [
    ['l', 'left'],
    ['r', 'right'],
    ['t', 'top'],
    ['b', 'bottom'],
] as const;

// Each stored border style, 1 to 13: its xlsx name, its CSS shorthand and its canvas paint in px, a `dash` of `[0]`
// solid. Double (7) and slantDashDot (12) draw 1 px wide on the canvas on purpose, though their CSS prints them wider.
export const BORDER_STYLES: Record<number, { name: BorderStyleName; css: string; dash: number[]; lineWidth: number }> =
    {
        1: { name: 'thin', css: '1px solid', dash: [0], lineWidth: 1 },
        2: { name: 'hair', css: '1px dotted', dash: [1, 2], lineWidth: 1 },
        3: { name: 'dotted', css: '1px dotted', dash: [2], lineWidth: 1 },
        4: { name: 'dashed', css: '1px dashed', dash: [3], lineWidth: 1 },
        5: { name: 'dashDot', css: '1px dashed', dash: [2, 5, 2], lineWidth: 1 },
        6: { name: 'dashDotDot', css: '1px dashed', dash: [2, 2, 5, 2, 2], lineWidth: 1 },
        7: { name: 'double', css: '3px double', dash: [0], lineWidth: 1 },
        8: { name: 'medium', css: '2px solid', dash: [0], lineWidth: 2 },
        9: { name: 'mediumDashed', css: '2px dashed', dash: [3], lineWidth: 2 },
        10: { name: 'mediumDashDot', css: '2px dashed', dash: [2, 5, 2], lineWidth: 2 },
        11: { name: 'mediumDashDotDot', css: '2px dashed', dash: [2, 2, 5, 2, 2], lineWidth: 2 },
        12: { name: 'slantDashDot', css: '2px dashed', dash: [2, 5, 2], lineWidth: 1 },
        13: { name: 'thick', css: '3px solid', dash: [0], lineWidth: 3 },
    };

// The `border-<side>:<width> <style> <color>` declarations of a cell's sides, without a trailing `;`. mapColor checks
// or converts each color, as an export does. The diagonal has no CSS, so it is never written.
export function borderSidesToCss(sides: CellBorderSides, mapColor: (color: string) => string = (c) => c): string[] {
    const decls: string[] = [];
    for (const [key, name] of BORDER_SIDE_CSS) {
        const side = sides[key];
        if (side) decls.push(`border-${name}:${BORDER_STYLES[side.style]?.css ?? '1px solid'} ${mapColor(side.color)}`);
    }
    return decls;
}

// A rectangle up to this many cells is walked cell by cell, row by row: the canvas asks for its cells every frame, and
// counting a large map costs the whole map, since `for...in` collects every key before the first step.
const RECT_WALK_CELLS = 100_000;

// Visits the map's entries inside a rectangle. A larger rectangle walks the map instead when the map is smaller, as
// select-all on a tall sheet is a million-cell rectangle over a near-empty map.
export function forEachInRect(
    map: Record<string, CellBorderSides>,
    rowSt: number,
    rowEd: number,
    colSt: number,
    colEd: number,
    visit: (key: string, r: number, c: number) => void,
) {
    const area = (rowEd - rowSt + 1) * (colEd - colSt + 1);
    if (area > RECT_WALK_CELLS) {
        let size = 0;
        for (const _ in map) if ((size += 1) >= area) break;
        if (size < area) {
            for (const key in map) {
                const [r, c] = parseCellKey(key);
                if (r >= rowSt && r <= rowEd && c >= colSt && c <= colEd) visit(key, r, c);
            }
            return;
        }
    }
    for (let r = rowSt; r <= rowEd; r += 1) {
        for (let c = colSt; c <= colEd; c += 1) {
            const key = `${r}_${c}`;
            if (map[key]) visit(key, r, c);
        }
    }
}

// Cells sharing a source must not share side-object identity: immer and Yjs track each side.
export function cloneSides({ l, r, t, b, s }: CellBorderSides): CellBorderSides {
    return {
        ...(l && { l: { ...l } }),
        ...(r && { r: { ...r } }),
        ...(t && { t: { ...t } }),
        ...(b && { b: { ...b } }),
        ...(s && { s: { ...s } }),
    };
}

// The "r_c" key every cell-keyed map shares, such as the merges and the borders.
export function parseCellKey(key: string): [row: number, col: number] {
    const sep = key.indexOf('_');
    return [Number(key.substring(0, sep)), Number(key.substring(sep + 1))];
}

// The bounding box of the bordered cells, by row and column. An empty map gives an inverted box, with `maxRow` and
// `maxCol` at -1, which changes nothing when it merges into a running extent.
export function borderInfoExtent(borderInfo: Record<string, CellBorderSides>): {
    minRow: number;
    minCol: number;
    maxRow: number;
    maxCol: number;
} {
    let minRow = Number.MAX_SAFE_INTEGER;
    let minCol = Number.MAX_SAFE_INTEGER;
    let maxRow = -1;
    let maxCol = -1;
    for (const key in borderInfo) {
        const [r, c] = parseCellKey(key);
        // A lookup builds the key from the cell's row and column, so a key spelled otherwise, such as `1e3_0`, borders
        // no cell and must not stretch the extent.
        if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || key !== `${r}_${c}`) continue;
        if (r < minRow) minRow = r;
        if (c < minCol) minCol = c;
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
    }
    return { minRow, minCol, maxRow, maxCol };
}

// The look key that holds each side of a cell's border.
export const BORDER_LOOK_KEYS = [
    ['t', 'bdt'],
    ['b', 'bdb'],
    ['l', 'bdl'],
    ['r', 'bdr'],
    ['s', 'bdd'],
] as const;

// A look's border sides, or undefined when it has none.
export function lookBorderSides(look: Readonly<CellAttrs>): CellBorderSides | undefined {
    let sides: CellBorderSides | undefined;
    for (const [side, key] of BORDER_LOOK_KEYS) {
        const value = look[key];
        if (value) (sides ??= {})[side] = value;
    }
    return sides;
}

// A constituent's sides on the merge's outer edge; the diagonal belongs to the master alone.
export function mergeEdgeSides(
    sides: CellBorderSides,
    mc: MergeCell,
    r: number,
    c: number,
): CellBorderSides | undefined {
    const edge: CellBorderSides = {};
    if (sides.l && c === mc.c) edge.l = sides.l;
    if (sides.r && c === mc.c + mc.cs - 1) edge.r = sides.r;
    if (sides.t && r === mc.r) edge.t = sides.t;
    if (sides.b && r === mc.r + mc.rs - 1) edge.b = sides.b;
    if (sides.s && r === mc.r && c === mc.c) edge.s = sides.s;
    return Object.keys(edge).length > 0 ? edge : undefined;
}
