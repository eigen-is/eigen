// Where a sheet's looks go in the xlsx, as Excel stores them: each column's most worn look as its <col> style, a row
// whose cells mostly wear one look other than their columns' as its <row> style, and a cell only where its look is
// neither. The writer's work grows with the sheet's runs of looks and the cells it writes, never with the cells a look
// covers, so a look over the whole grid is a few lines of XML.

import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import { WHOLE_GRID } from '@workspace/lib/sheets/rect';
import type { Sheet } from '@workspace/sheet/engine';

type Look = Readonly<CellAttrs>;

// Columns `first` to `last`, or a run of one row's cells, that wear one look.
export type LookColumns = { first: number; last: number; look: Look };

// Rows `first` to `last`, each written alike: the row's own style, if it has one, and its cells' looks by runs of
// columns, ascending.
export type LookRows = { first: number; last: number; style?: Look; cells: readonly LookColumns[] };

export type LookLayout = {
    // The columns whose style is not plain, by runs, ascending.
    columns: readonly LookColumns[];
    // Computed as they are walked, so the rows of a forged sheet never stand in memory together.
    rows(): Generator<LookRows>;
};

// A run of a column band's rows whose look is not the band's own.
type Exception = { band: number; first: number; last: number; look: Look };

// The looks of the book's table are interned, so one look is one object.
export function lookLayout(sheet: Sheet): LookLayout {
    const bands: LookColumns[] = [];
    const exceptions: Exception[] = [];
    let runs: { r0: number; r1: number; look: Look }[] = [];
    const closeBand = () => {
        const rows = new Map<Look, number>();
        for (const { r0, r1, look } of runs) rows.set(look, (rows.get(look) ?? 0) + r1 - r0 + 1);
        let worn = runs[0].look;
        for (const [look, count] of rows) if (count > (rows.get(worn) ?? 0)) worn = look;
        const band = bands.length - 1;
        bands[band].look = worn;
        for (const { r0, r1, look } of runs) if (look !== worn) exceptions.push({ band, first: r0, last: r1, look });
        runs = [];
    };
    for (const { c0, c1, r0, r1, look } of sheet.lookSpans(WHOLE_GRID)) {
        if (bands.at(-1)?.first !== c0) {
            if (runs.length > 0) closeBand();
            bands.push({ first: c0, last: c1, look });
        }
        runs.push({ r0, r1, look });
    }
    closeBand();

    const columns: LookColumns[] = [];
    for (const { first, last, look } of bands) {
        if (Object.keys(look).length === 0) continue;
        const previous = columns.at(-1);
        if (previous?.last === first - 1 && previous.look === look) previous.last = last;
        else columns.push({ first, last, look });
    }

    function* rows(): Generator<LookRows> {
        const starts = exceptions.toSorted((a, b) => a.first - b.first);
        const ends = exceptions.toSorted((a, b) => a.last - b.last);
        // Kept up to date as exceptions start and end, so a run of rows costs the cells it writes, never the bands.
        const held = new Map<number, Exception>();
        const widths = new Map<Look, number>();
        const heldWidths = new Map<Look, number>();
        const wearing = new Map<Look, Set<number>>();
        let offColumns = 0;
        // A negative width takes the look off the band.
        const wear = (b: number, look: Look, width: number) => {
            widths.set(look, (widths.get(look) ?? 0) + width);
            const wearers = wearing.get(look) ?? new Set();
            if (width > 0) wearing.set(look, wearers.add(b));
            else if (wearers.delete(b) && wearers.size === 0) wearing.delete(look);
        };
        // An exception starts with 1 and ends with -1.
        const hold = (exception: Exception, sign: 1 | -1) => {
            const { first, last, look } = bands[exception.band];
            const width = sign * (last - first + 1);
            if (sign > 0) held.set(exception.band, exception);
            else held.delete(exception.band);
            wear(exception.band, look, -width);
            wear(exception.band, exception.look, width);
            const heldWidth = (heldWidths.get(exception.look) ?? 0) + width;
            if (heldWidth === 0) heldWidths.delete(exception.look);
            else heldWidths.set(exception.look, heldWidth);
            offColumns += width;
        };
        for (const [b, { first, last, look }] of bands.entries()) wear(b, look, last - first + 1);
        let started = 0;
        let ended = 0;
        while (started < starts.length) {
            let row = starts[started].first;
            // Between two edges of the exceptions every row is written alike; with none held, no row is written.
            do {
                for (; started < starts.length && starts[started].first === row; started += 1) hold(starts[started], 1);
                const next = started < starts.length ? starts[started].first : REFERENCE_ROW_COUNT;
                const last = Math.min(next - 1, ends[ended].last);
                // The style that leaves the fewest cells to write: the rows' most worn look, or the columns' own. Only a
                // held look can be worn by more columns than the bands that hold none, which a style must be; a tie goes
                // to the look held first.
                let worn: Look | undefined;
                for (const look of heldWidths.keys()) {
                    if (worn === undefined || (widths.get(look) ?? 0) > (widths.get(worn) ?? 0)) worn = look;
                }
                const style = worn && REFERENCE_COLUMN_COUNT - (widths.get(worn) ?? 0) < offColumns ? worn : undefined;
                const written = style
                    ? [...wearing].flatMap(([look, wearers]) => (look === style ? [] : [...wearers]))
                    : [...held.keys()];
                const cells: LookColumns[] = [];
                for (const b of written.sort((x, y) => x - y)) {
                    const band = bands[b];
                    const look = held.get(b)?.look ?? band.look;
                    const previous = cells.at(-1);
                    if (previous?.last === band.first - 1 && previous.look === look) previous.last = band.last;
                    else cells.push({ first: band.first, last: band.last, look });
                }
                yield { first: row, last, style, cells };
                for (; ended < ends.length && ends[ended].last === last; ended += 1) hold(ends[ended], -1);
                row = last + 1;
            } while (ended < started);
        }
    }

    return { columns, rows };
}
