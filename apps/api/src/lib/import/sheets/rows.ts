// Works out how tall each row of an imported sheet is. The xlsx reader calls it once per worksheet, after the grid is
// read. A row the file sizes keeps that height, and one it leaves unsized fits its text, whose wrapped lines are counted
// here as the editor's canvas will break them.

import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { cellFontName, cellFontSize, fittedRowHeight, SHEET_DEFAULT_FONT } from '@workspace/lib/sheets';
import type { CellAttrs, CellContent, LineAttrs, Rect, Span } from '@workspace/lib/sheets/ops';
import { advanceOf, textFace } from '@workspace/lib/vector';
import { breaksLineAfter } from '@workspace/sheet/engine';
import type { Grid } from './cells';
import { cellKey, spanAt } from './cells';
import type { Worksheet } from './worksheet';

// The rows' sizes, custom and hidden flags, as spans of equal rows. A row the file doesn't size is as tall as its
// tallest text when that is taller than the default, counted as the editor's row fit counts it.
export function rowLines(grid: Grid, { fields, columns, merges }: Worksheet, normalSize: number): [Span, LineAttrs][] {
    const { defaultRowHeight, defaultColWidth } = fields;
    const widthOf = (column: number) => spanAt(columns, column)?.size ?? defaultColWidth;
    // Each merged cell's merge, charged from the merge's area when the worksheet was read.
    const mergeOf = new Map<number, Rect>();
    for (const rect of merges) {
        for (let row = rect[0]; row <= rect[2]; row++)
            for (let column = rect[1]; column <= rect[3]; column++) mergeOf.set(cellKey(row, column), rect);
    }
    const sizes = new Map<number, number>();
    for (const { row, column, look, cell } of grid.cells) {
        // A height without customHeight is the one Excel fitted the row to when it saved: only a row without one fits.
        if (!cell || grid.heights.has(row)) continue;
        const merge = mergeOf.get(cellKey(row, column));
        if (merge && (merge[0] !== merge[2] || merge[1] !== column)) continue;
        let width = 0;
        for (let at = column; at <= (merge?.[3] ?? column); at++) width += widthOf(at);
        // A line is as tall as its largest rich run, as the writer's refitsOnOpen counts it.
        const size = cellFontSize(
            (cell.s ?? []).reduce((largest, run) => Math.max(largest, run.fs ?? 0), look.attrs.fs ?? normalSize),
        );
        const lines = look.attrs.tb === '2' ? wrappedLines(cell, look.attrs, width - TEXT_INSET) : 1;
        const height = fittedRowHeight(lines, size);
        if (height > Math.max(defaultRowHeight, sizes.get(row) ?? 0)) sizes.set(row, height);
    }
    // A row at the sheet's default height has none of its own.
    for (const [row, points] of grid.heights) {
        const pixels = Math.round(ptToPx(points));
        if (pixels !== defaultRowHeight) sizes.set(row, pixels);
    }
    const lines: [Span, LineAttrs][] = [];
    for (const row of [...new Set([...sizes.keys(), ...grid.custom, ...grid.hidden])].sort((a, b) => a - b)) {
        const attrs: LineAttrs = {};
        const size = sizes.get(row);
        if (size !== undefined) attrs.size = size;
        if (grid.custom.has(row)) attrs.custom = 1;
        if (grid.hidden.has(row)) attrs.hidden = 1;
        const previous = lines.at(-1);
        if (
            previous?.[0][1] === row - 1 &&
            previous[1].size === size &&
            previous[1].custom === attrs.custom &&
            previous[1].hidden === attrs.hidden
        ) {
            previous[0] = [previous[0][0], row];
        } else lines.push([[row, row], attrs]);
    }
    return lines;
}

// The grid's canvas lays a cell's text out 2 px in from each side.
const TEXT_INSET = 4;

// The lines a wrapped cell's text takes in `room` px, broken as the grid's canvas breaks it, in the advances of the face
// each run paints in.
function wrappedLines(cell: CellContent, look: CellAttrs, room: number): number {
    const runs = cell.s ?? (typeof cell.v === 'string' ? [{ ...look, v: cell.v }] : []);
    let lines = 0;
    // The line being filled: its px, those after its last break, whether it holds a glyph, before that break too, and
    // whether the text's start or a line break opened it.
    let width = 0;
    let tail = 0;
    let ink = false;
    let inkBeforeBreak = false;
    let opened = true;
    for (const run of runs) {
        const face = textFace(cellFontName(run.ff) ?? SHEET_DEFAULT_FONT.name, run.bl === 1);
        const pxPerUnit = ptToPx(cellFontSize(run.fs)) / 1000;
        const text = run.v;
        for (let at = 0; at < text.length; at++) {
            const code = text.charCodeAt(at);
            if (code === 10 || code === 13) {
                if (code === 13 && text.charCodeAt(at + 1) === 10) at++;
                if (ink || opened) lines++;
                width = tail = 0;
                ink = inkBeforeBreak = false;
                opened = true;
                continue;
            }
            const advance = advanceOf(face, code) * pxPerUnit;
            const breaks = breaksLineAfter(code);
            if (width > 0 && width + advance > room) {
                opened = false;
                if (!breaks && tail < width) {
                    // The word after the break moves down, and breaks before this character when it still passes.
                    if (inkBeforeBreak) lines++;
                    width = tail;
                    ink = tail > 0;
                    if (ink && width + advance > room) {
                        lines++;
                        width = 0;
                        ink = false;
                    }
                } else {
                    if (ink) lines++;
                    width = 0;
                    ink = false;
                }
                tail = width;
                inkBeforeBreak = false;
            }
            width += advance;
            tail += advance;
            if (code !== 32) ink = true;
            if (breaks) {
                tail = 0;
                inkBeforeBreak = ink;
            }
        }
    }
    return lines + (ink || opened ? 1 : 0);
}
