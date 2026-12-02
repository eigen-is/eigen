// The fonts of a spreadsheet: the one a cell with no font draws in, the default digit width that column
// widths count in an xlsx, the font name and size a cell's `ff` and `fs` stand for, and the height a row fits
// lines of a size in. Code that needs a cell's font, such as the canvas, the cell editor, the xlsx import and
// export, reads it here, so they agree on it.

import type { EigenFont } from '../constants/fonts';
import { EIGEN_FONTS, MIN_FONT_SIZE } from '../constants/fonts';
import { ptToPx } from '../docs/eigendoc/page';
import { getFontMetrics } from '../vector/font-metrics';
import { SHEET_DEFAULT_FONT_SIZE } from './defaults';

// What a cell with no `ff` draws in, in the editor and in the xlsx export.
export const SHEET_DEFAULT_FONT: EigenFont = EIGEN_FONTS[0];

// The default font's widest digit in whole pixels at 96 dpi: an xlsx column width counts these
// (ECMA-376 Part 1 § 18.3.1.13), so the reader and the writer convert through it.
const { digitWidth, unitsPerEm } = getFontMetrics(SHEET_DEFAULT_FONT.name);
export const SHEET_DEFAULT_DIGIT_WIDTH = Math.round((digitWidth / unitsPerEm) * ((SHEET_DEFAULT_FONT_SIZE * 96) / 72));

// What would let a font name end its CSS string or declaration, or start a function, where it is written.
const UNSAFE_FONT_NAME = /[;("'\\\p{Cc}]/u;

// A cell's `ff` is an index into EIGEN_FONTS or a family name. A rich-text run may hold a CSS stack,
// such as one an older editor commit stored. Undefined means the sheet default. A peer writes `ff`, and
// the name reaches CSS in the editor and the exports, so a name that could break out of it is none too.
export function cellFontName(ff: number | string | undefined): string | undefined {
    if (typeof ff === 'number') return EIGEN_FONTS[ff]?.name;
    const family = ff?.split(',')[0].replace(/^ *(['"]?)(.*?)\1 *$/s, '$2');
    if (!family || UNSAFE_FONT_NAME.test(family)) return undefined;
    return EIGEN_FONTS.find((font) => font.name.toLowerCase() === family.toLowerCase())?.name ?? family;
}

// Excel's largest font size. The import keeps a size as the file says it, so a cell draws and exports at it.
const EXCEL_MAX_FONT_SIZE = 409;

// A cell's or a run's `fs` in pt, in Excel's range but not snapped to half points, so an imported 10.25 stays 10.25.
// A collaborator or an older editor may have stored it as a string, which reads as its number, and a value that is no
// size is the sheet default.
export function cellFontSize(fs: unknown): number {
    const size = Number(fs);
    if (!size || !Number.isFinite(size)) return SHEET_DEFAULT_FONT_SIZE;
    return Math.min(EXCEL_MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

// Google Sheets' line in a fitted row, the same in every face: this many times the font's whole px, and a pixel more.
const LINE_PITCH = 1.13;
// Excel's tallest row, 409 pt, in px.
const MOST_FITTED = Math.round(ptToPx(409));

// The height a row fits `lines` lines of `size` pt in, as Google Sheets fits an xlsx's row: the import and the
// editor's writers both fit by it, each counting the lines its own way.
export function fittedRowHeight(lines: number, size: number): number {
    return Math.min(lines * (Math.round(LINE_PITCH * Math.round(ptToPx(size))) + 1) + 1, MOST_FITTED);
}
