// A chart on the current sheet as the grid shows and copies it: its drawing, kept from version to version of the book
// until a version changes a cell it reads, and the clipboard item a copy of it makes.

import { readChartLook } from '@workspace/lib/charts';
import { buildChartClipboardItem } from '@workspace/lib/clipboard';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import { meets } from '@workspace/lib/sheets/rect';
import type { CellRangeRef } from '@workspace/lib/types/chart';
import type { EigenClipboardChartItem } from '@workspace/lib/types/clipboard';
import type { Book } from '../../engine/book/handle';
import { inlineChartSpec, readSheetChart, renderSheetChartSvg } from '../../engine/chart-data';
import type { Context } from '../context';
import type { Changed } from '../view';

// One drawing per chart record with the ranges it read, kept from version to version of the book: a chart keeps its
// record while nobody changes it, and forgetChartDrawings drops a drawing when a version changed a cell it read.
const drawings = new WeakMap<Readonly<ChartRecord>, { svg: string; reads: readonly CellRangeRef[] }>();

export function sheetChartSvg(ctx: Pick<Context, 'book'>, id: string, chart: Readonly<ChartRecord>): string {
    const drawn = drawings.get(chart);
    if (drawn) return drawn.svg;
    const read = readSheetChart(chart, ctx.book);
    const svg = renderSheetChartSvg(id, chart, read);
    const data = read.spec?.data;
    const refs = data?.source === 'range' ? [data.categories, ...data.series.flatMap((s) => [s.values, s.name])] : [];
    const reads = refs.flatMap((ref) => (ref !== null && typeof ref === 'object' ? [ref] : []));
    drawings.set(chart, { svg, reads });
    return svg;
}

export function forgetChartDrawings(book: Book, changed: Changed): void {
    for (const sheet of book.sheets()) {
        for (const chart of sheet.records('chart').values()) {
            const reads = drawings.get(chart)?.reads;
            if (!reads) continue;
            const read = ([id, rect]: Changed[number]) =>
                typeof rect !== 'string' &&
                reads.some(
                    (ref) => ref.sheetId === id && meets(rect, [ref.row[0], ref.column[0], ref.row[1], ref.column[1]]),
                );
            if (changed === 'all' || changed.some(read)) drawings.delete(chart);
        }
    }
}

// The chart as another app reads it, its ranges read into inline data and its look carried: what a copy writes and
// Download image draws. Null for a chart inlineChartSpec can't inline.
export function sheetChartClipboardItem(
    ctx: Pick<Context, 'book'>,
    chart: Readonly<ChartRecord>,
): EigenClipboardChartItem | null {
    const inline = inlineChartSpec(chart, ctx.book);
    return inline ? buildChartClipboardItem({ chart: inline, box: chart, look: readChartLook(chart) }) : null;
}
