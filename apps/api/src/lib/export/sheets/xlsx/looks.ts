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

    // A run of rows where the same exceptions hold: the style that leaves the fewest cells to write, the row's most worn
    // look against the columns' own, and the cells neither covers.
    const rowsOf = (first: number, last: number, held: readonly (Exception | undefined)[]): LookRows => {
        const widths = new Map<Look, number>();
        let offColumns = 0;
        for (const [b, band] of bands.entries()) {
            const look = held[b]?.look ?? band.look;
            const width = band.last - band.first + 1;
            widths.set(look, (widths.get(look) ?? 0) + width);
            if (held[b]) offColumns += width;
        }
        let worn = bands[0].look;
        for (const [look, width] of widths) if (width > (widths.get(worn) ?? 0)) worn = look;
        const style = REFERENCE_COLUMN_COUNT - (widths.get(worn) ?? 0) < offColumns ? worn : undefined;
        const cells: LookColumns[] = [];
        for (const [b, band] of bands.entries()) {
            const look = held[b]?.look ?? band.look;
            if (look === (style ?? band.look)) continue;
            const previous = cells.at(-1);
            if (previous?.last === band.first - 1 && previous.look === look) previous.last = band.last;
            else cells.push({ first: band.first, last: band.last, look });
        }
        return { first, last, style, cells };
    };

    function* rows(): Generator<LookRows> {
        const starts = exceptions.toSorted((a, b) => a.first - b.first);
        const ends = exceptions.toSorted((a, b) => a.last - b.last);
        const held: (Exception | undefined)[] = [];
        let started = 0;
        let ended = 0;
        while (started < starts.length) {
            let row = starts[started].first;
            // Between two edges of the exceptions every row is written alike; with none held, no row is written.
            do {
                for (; started < starts.length && starts[started].first === row; started += 1) {
                    held[starts[started].band] = starts[started];
                }
                const next = started < starts.length ? starts[started].first : REFERENCE_ROW_COUNT;
                const last = Math.min(next - 1, ends[ended].last);
                yield rowsOf(row, last, held);
                for (; ended < ends.length && ends[ended].last === last; ended += 1) held[ends[ended].band] = undefined;
                row = last + 1;
            } while (ended < started);
        }
    }

    return { columns, rows };
}
