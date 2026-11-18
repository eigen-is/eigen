// The part of a book's sheet that the HTML export or the preview renders. A sheet can hold a border far down the grid,
// a merge over the whole of it or a line no page holds, so windowedSheet places the window from the used range under a
// budget, and the renderer walks only the window's rows and columns. The export and the preview both render through it,
// and the xlsx drawing finds the track under an anchor's corner with its trackAt.

import type { FloatingRecordItem } from '@workspace/lib/sheets';
import {
    floatingOf,
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_COL_WIDTH,
    SHEET_DEFAULT_ROW_HEIGHT,
    sheetFloatingBox,
} from '@workspace/lib/sheets';
import type { CellAttrs, LineAttrs, Rect, Span } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { Bounds, Box } from '@workspace/lib/vector';
import { getElementBounds } from '@workspace/lib/vector';
import type { Sheet } from '@workspace/sheet/engine';
import { MAX_PDF_PAGE_PX } from '../weasyprint';

// A window keeps at most maxRows shown rows and maxCols shown columns from the top-left of the used range. maxCells
// bounds rows times columns on its own, so tuning the other two can never remove it.
export type SheetBudget = { maxRows: number; maxCols: number; maxCells: number };

type GridRange = [firstRow: number, lastRow: number, firstCol: number, lastCol: number];

// An image or chart as the overlay draws it: its box clamped as stored and moved onto the page, and the box it covers
// as it turns.
export type FloatingObject = { item: FloatingRecordItem; box: Box; bounds: Bounds };

// The part of a sheet an export or a preview renders: its shown rows and columns in order, and its images and charts
// in paint order.
export type WindowedSheet = {
    sheet: Sheet;
    rows: number[];
    cols: number[];
    // The rectangle the tracks span, hidden ones included, or null for a sheet with nothing but images or charts.
    range: GridRange | null;
    // The merges that meet the range, whole.
    merges: readonly Rect[];
    // The pixels from A1 to the window's first cell.
    offset: { left: number; top: number };
    // The last row and column the budget would hold, past the end of a small sheet too: the preview clips there.
    budgetEnd: { row: number; col: number };
    floating: FloatingObject[];
    truncated: boolean;
    cells: number;
    // The pixels the rows, or the columns, from first to last take: a hidden one takes none.
    height: (first: number, last: number) => number;
    width: (first: number, last: number) => number;
};

// A sheet's rows or columns as one export lays them out: the runs of lines that hold a key, ascending, the length of
// a line in one, a hidden one none, and the length of every other line.
export type Axis = {
    runs: readonly (readonly [Span, Readonly<LineAttrs>])[];
    length: (attrs: Readonly<LineAttrs>) => number;
    fallback: number;
};

// A track longer than the largest PDF page is no length a sheet has: Excel's widest column is under 2,000 px.
const MAX_TRACK_PX = MAX_PDF_PAGE_PX;

// The editor and the import write whole pixels, so a track shorter than one is no length a sheet has either. A length
// like 1e-300 would take the window to a track no count reaches.
const MIN_TRACK_PX = 1;

// The sheet's window, sized by `budgetFor` from its shown rows and columns, or null when the budget holds none of its
// rows.
export function windowedSheet(
    sheet: Sheet,
    budgetFor: (shownRows: number, shownCols: number) => SheetBudget,
): WindowedSheet | null {
    const { fields } = sheet;
    const rowAxis = pageAxis(sheet.lines('rows'), trackLength(fields.defaultRowHeight) ?? SHEET_DEFAULT_ROW_HEIGHT);
    const colAxis = pageAxis(sheet.lines('columns'), trackLength(fields.defaultColWidth) ?? SHEET_DEFAULT_COL_WIDTH);
    const lengths = {
        height: (first: number, last: number) => tracksLength(rowAxis, first, last),
        width: (first: number, last: number) => tracksLength(colAxis, first, last),
    };
    const bounds = usedBounds(sheet);
    const floating = floatingObjects(sheet);
    const empty = budgetFor(0, 0);
    if (!bounds) {
        return {
            sheet,
            rows: [],
            cols: [],
            range: null,
            merges: [],
            offset: { left: 0, top: 0 },
            budgetEnd: {
                row: shownTracks(rowAxis, 0, REFERENCE_ROW_COUNT - 1, empty.maxRows).at(-1) ?? -1,
                col: shownTracks(colAxis, 0, REFERENCE_COLUMN_COUNT - 1, empty.maxCols).at(-1) ?? -1,
            },
            floating,
            truncated: false,
            cells: 0,
            ...lengths,
        };
    }
    // A sheet with content costs at least one cell, so a budget with none left leaves it out before any track is read.
    if (empty.maxCells < 1) return null;

    // The overlay places images and charts at their stored pixels from A1. One above or left of the used range would
    // take a negative offset and fall off the page, so the window starts at the track the earliest one starts in.
    let x = Number.POSITIVE_INFINITY;
    let y = Number.POSITIVE_INFINITY;
    for (const { bounds: turned } of floating) {
        x = Math.min(x, turned.minX);
        y = Math.min(y, turned.minY);
    }
    const left = trackAt(colAxis, x, bounds.minCol);
    const top = trackAt(rowAxis, y, bounds.minRow);
    const [firstRow, firstCol] = [top.index, left.index];

    const shownRows = bounds.maxRow - firstRow + 1 - hiddenIn(rowAxis, firstRow, bounds.maxRow);
    const shownCols = bounds.maxCol - firstCol + 1 - hiddenIn(colAxis, firstCol, bounds.maxCol);
    const budget = budgetFor(shownRows, shownCols);
    const keptCols = Math.min(shownCols, budget.maxCols);
    // A row whose every column is hidden still costs one cell, and a sheet whose every row is hidden costs one row.
    const rowCells = Math.max(1, keptCols);
    if (rowCells > budget.maxCells) return null;
    const keptRows = Math.min(shownRows, budget.maxRows, Math.floor(budget.maxCells / rowCells));

    const rows = shownTracks(rowAxis, firstRow, bounds.maxRow, keptRows);
    const cols = shownTracks(colAxis, firstCol, bounds.maxCol, keptCols);
    const range: GridRange = [
        firstRow,
        keptRows < shownRows ? (rows.at(-1) ?? firstRow) : bounds.maxRow,
        firstCol,
        keptCols < shownCols ? (cols.at(-1) ?? firstCol) : bounds.maxCol,
    ];
    // The budget's box counts shown tracks as the window does, so it holds every one the window keeps. A budget of no
    // columns or rows, where every one is hidden, still reaches the range's hidden ones.
    const budgetRows = shownTracks(rowAxis, firstRow, REFERENCE_ROW_COUNT - 1, budget.maxRows);
    const budgetCols = shownTracks(colAxis, firstCol, REFERENCE_COLUMN_COUNT - 1, budget.maxCols);
    return {
        sheet,
        rows,
        cols,
        range,
        merges: sheet.mergesIn([range[0], range[2], range[1], range[3]]),
        offset: { left: left.start, top: top.start },
        budgetEnd: {
            row: Math.max(range[1], budgetRows.at(-1) ?? firstRow - 1),
            col: Math.max(range[3], budgetCols.at(-1) ?? firstCol - 1),
        },
        floating,
        truncated: keptRows < shownRows || keptCols < shownCols,
        cells: Math.max(1, keptRows) * rowCells,
        ...lengths,
    };
}

// Every image and chart in their one paint order, each with the box it covers as it turns. One turned past A1 tucks
// under the editor's headers, but a page has none, so it moves right or down until it starts on the page.
function floatingObjects(sheet: Sheet): FloatingObject[] {
    return floatingOf(sheet.records('image'), sheet.records('chart')).map((item) => {
        const stored = sheetFloatingBox(item.object);
        const turned = getElementBounds(stored);
        const box = { ...stored, x: stored.x - Math.min(0, turned.minX), y: stored.y - Math.min(0, turned.minY) };
        return { item, box, bounds: getElementBounds(box) };
    });
}

// A stored length, when a sheet can have it: a peer can store a length no page holds.
function trackLength(length: number | undefined): number | undefined {
    return length !== undefined && length >= MIN_TRACK_PX && length <= MAX_TRACK_PX ? length : undefined;
}

function pageAxis(runs: Axis['runs'], fallback: number): Axis {
    return { runs, fallback, length: ({ hidden, size }) => (hidden ? 0 : (trackLength(size) ?? fallback)) };
}

// The place of the first run that ends at `line` or past it: runs.length when there is none.
function runFrom(runs: Axis['runs'], line: number): number {
    let low = 0;
    let high = runs.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (runs[mid][0][1] < line) low = mid + 1;
        else high = mid;
    }
    return low;
}

// Summed track by track, as the editor sums them, so fractional lengths add up to the same pixels.
function tracksLength({ runs, length: lineLength, fallback }: Axis, first: number, last: number): number {
    let length = 0;
    let at = runFrom(runs, first);
    for (let line = first; line <= last; line++) {
        while (at < runs.length && runs[at][0][1] < line) at++;
        length += at < runs.length && runs[at][0][0] <= line ? lineLength(runs[at][1]) : fallback;
    }
    return length;
}

function hiddenIn({ runs }: Axis, first: number, last: number): number {
    let hidden = 0;
    for (let at = runFrom(runs, first); at < runs.length && runs[at][0][0] <= last; at++) {
        const [[start, end], attrs] = runs[at];
        if (attrs.hidden) hidden += Math.min(end, last) - Math.max(start, first) + 1;
    }
    return hidden;
}

// The first `count` shown tracks from `first`, stepping over a run of hidden ones whole.
function shownTracks({ runs }: Axis, first: number, last: number, count: number): number[] {
    const tracks: number[] = [];
    let at = runFrom(runs, first);
    for (let track = first; track <= last && tracks.length < count; track++) {
        while (at < runs.length && runs[at][0][1] < track) at++;
        const run = runs[at];
        if (run && run[0][0] <= track && run[1].hidden) track = run[0][1];
        else tracks.push(track);
    }
    return tracks;
}

// The box of the cells that show a value or a look, and of the merges, or null when the sheet has none of them.
function usedBounds(sheet: Sheet): { minRow: number; minCol: number; maxRow: number; maxCol: number } | null {
    let [minRow, minCol] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
    let [maxRow, maxCol] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
    const extend = ([top, left, bottom, right]: Rect) => {
        minRow = Math.min(minRow, top);
        minCol = Math.min(minCol, left);
        maxRow = Math.max(maxRow, bottom);
        maxCol = Math.max(maxCol, right);
    };
    for (const { r0, c0, r1, c1, look } of sheet.lookSpans(WHOLE_GRID)) {
        if (showsLook(look)) extend([r0, c0, r1, c1]);
    }
    for (const { r, c } of sheet.values()) {
        if (sheet.value(r, c) !== null) extend([r, c, r, c]);
    }
    for (const { rect } of sheet.records('merge').values()) extend(rect);
    return minRow <= maxRow ? { minRow, minCol, maxRow, maxCol } : null;
}

// Whether a look shows on an empty cell: a color, a font look or a border. A format or an alignment shows nothing.
function showsLook(look: Readonly<CellAttrs>): boolean {
    const { bg, fc, bl, it, un, cl, bdt, bdb, bdl, bdr, bdd } = look;
    return Boolean(bg || fc || bl || it || un || cl || bdt || bdb || bdl || bdr || bdd);
}

// The track `px` falls in, at most `last`, which takes the rest, and the pixels before it. A run's lines are summed one
// by one, as the editor and the import sum them, so a pixel on a fractional boundary starts the same track. A hidden
// line holds no pixel unless the pixel lies before it.
export function trackAt({ runs, length, fallback }: Axis, px: number, last: number): { index: number; start: number } {
    let index = 0;
    let start = 0;
    // Passes up to `count` default lines, dividing, whole when the pixel lies at or past their end. A box turned past
    // A1 can start a few ulps before 0.
    const passDefaults = (count: number) => {
        const fit = fallback === 0 ? (start > px ? 0 : count) : Math.floor(Math.max(0, px - start) / fallback);
        const passed = Math.min(count, fit);
        index += passed;
        start += passed * fallback;
        return passed === count;
    };
    for (const [[first, end], attrs] of runs) {
        if (first > last) break;
        if (!passDefaults(first - index)) return { index, start };
        const size = length(attrs);
        for (; index <= end; index++) {
            if (index === last || start + size > px) return { index, start };
            start += size;
        }
    }
    passDefaults(last - index);
    return { index, start };
}
