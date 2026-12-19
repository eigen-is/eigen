// The corner triangle, one fact for every surface that paints one: a sheet cell draws it on canvas
// (a comment top-right, an invalid value or a forced string top-left), a canvas object as CSS
// borders. One size for all of them, so they read as one family of marks.

import { softMark } from './colors';

export const CELL_INDICATOR_SIZE = 11;

// The attention red: a comment whose card carries no color, and sheets' invalid-value triangle.
// Hardcoded rather than a theme token — the canvas surfaces that paint it are pinned light.
export const INDICATOR_RED = '#FC6666';

// A card's corner is its soft mark, and a colorless card's the red.
export function commentIndicatorColor(color?: string | null): string {
    return color ? softMark(color) : INDICATOR_RED;
}
