// A sheet's cell borders as every reader and writer sees them: what each stored style number draws, the CSS of a
// cell's sides, the `r_c` key of a cell-keyed map, a look's sides and a merge's outer sides. Readers and writers
// such as the editor's canvas, the exports and the xlsx reader and writer share it, so none of them disagrees about a
// border.

import type { CellAttrs, Rect } from './ops';
import type { BorderStyleName, CellBorderSides } from './types';

const BORDER_SIDE_CSS = [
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

// The "r_c" key every cell-keyed map shares, such as the merges and the borders.
export function parseCellKey(key: string): [row: number, col: number] {
    const sep = key.indexOf('_');
    return [Number(key.substring(0, sep)), Number(key.substring(sep + 1))];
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
    [top, left, bottom, right]: Rect,
    r: number,
    c: number,
): CellBorderSides | undefined {
    const edge: CellBorderSides = {};
    if (sides.l && c === left) edge.l = sides.l;
    if (sides.r && c === right) edge.r = sides.r;
    if (sides.t && r === top) edge.t = sides.t;
    if (sides.b && r === bottom) edge.b = sides.b;
    if (sides.s && r === top && c === left) edge.s = sides.s;
    return Object.keys(edge).length > 0 ? edge : undefined;
}
