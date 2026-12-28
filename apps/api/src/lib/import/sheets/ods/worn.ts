// What the cells of a grid wear, such as a look or a validation, as rectangles. The reader hands it each row's cells from
// left to right. Cells side by side that wear the same are one stretch, and a stretch like the one above it makes that
// one's rectangle longer, so a sheet of alike rows is a few rectangles however many it has.

import type { Span } from '@workspace/lib/sheets/ops';
import type { OutputBudget } from '../book';

export type WornSpan<T> = { rows: Span; columns: Span; worn: T };

export function wornSpans<T>(charge: OutputBudget['charge']) {
    const spans: WornSpan<T>[] = [];
    let rows: Span = [0, 0];
    let row: WornSpan<T>[] = [];
    // The stretches of the row above, by their first column.
    let above = new Map<number, WornSpan<T>>();
    const closeRow = () => {
        const held = new Map<number, WornSpan<T>>();
        for (const stretch of row) {
            let span = above.get(stretch.columns[0]);
            if (span?.columns[1] === stretch.columns[1] && span.worn === stretch.worn)
                span.rows = [span.rows[0], stretch.rows[1]];
            else {
                charge(1, 0);
                span = stretch;
                spans.push(span);
            }
            held.set(span.columns[0], span);
        }
        above = held;
        row = [];
    };
    return {
        nextRow: (next: Span): void => {
            closeRow();
            rows = next;
        },
        wear: (worn: T, [first, last]: Span): void => {
            const previous = row.at(-1);
            if (previous?.worn === worn && previous.columns[1] === first - 1)
                previous.columns = [previous.columns[0], last];
            else row.push({ rows, columns: [first, last], worn });
        },
        // Called once, after the last row.
        close: (): WornSpan<T>[] => {
            closeRow();
            return spans;
        },
    };
}
