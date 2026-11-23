// A chart's own writers, each on one chart of the current sheet: insert, paste, its spec, its look and its data
// range, and the drawing and clipboard item made from it. The box, its order and its deletion are every floating
// object's.

import {
    CHART_DEFAULT_SIZE,
    chartSpecWrites,
    holdsUnknownChartData,
    newChartSpecParts,
    readChartLook,
    readChartSpec,
} from '@workspace/lib/charts';
import { buildChartClipboardItem } from '@workspace/lib/clipboard';
import { nextFloatingIndex, sheetFloatingBox } from '@workspace/lib/sheets';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import { meets } from '@workspace/lib/sheets/rect';
import type { CellRangeRef, ChartLook, ChartSpec, ChartSpecChange, ChartSpecPartKey } from '@workspace/lib/types/chart';
import type { EigenClipboardChartItem } from '@workspace/lib/types/clipboard';
import type { Box } from '@workspace/lib/vector';
import { randomSeed } from '@workspace/lib/vector';
import type { Book } from '../../engine/book/handle';
import { inlineChartSpec, readSheetChart, renderSheetChartSvg } from '../../engine/chart-data';
import type { ChartRangeRefusal } from '../../engine/chart-range';
import { chartRangeChange, currentRegion, setUpChartRange, suggestChartSpec } from '../../engine/chart-range';
import type { Context } from '../context';
import { clipToUsedExtent } from '../utils';
import type { Changed } from '../view';
import { editableCurrentSheet, selectFloatingObject } from './floating';
import { selectedCellOrigin } from './image';

// Where a chart is inserted: upright, as nothing inserts one turned.
export type ChartInsertBox = Omit<Box, 'angle'>;

// Flat, as Google's is, with a seed of its own, so a sketch picked later jitters the same everywhere.
export function insertChart(ctx: Context, id: string, box: ChartInsertBox, spec: ChartSpec) {
    addChart(ctx, id, box, newChartSpecParts(spec), { seed: randomSeed() });
}

function addChart(
    ctx: Context,
    id: string,
    box: ChartInsertBox,
    parts: Record<ChartSpecPartKey, string>,
    look: Partial<ChartLook>,
) {
    const sheet = editableCurrentSheet(ctx);
    if (!sheet) return;
    const charts = (sheet.charts ??= {});
    charts[id] = { id, index: nextFloatingIndex(sheet), ...sheetFloatingBox(box), ...parts, ...look };
}

// A pasted chart lands on the selected cell at its copied size, its parts and look stored as they came, and selected.
export function pasteChart(
    ctx: Context,
    id: string,
    parts: Record<ChartSpecPartKey, string>,
    size: Pick<ChartInsertBox, 'width' | 'height'>,
    look: ChartLook,
) {
    if (!editableCurrentSheet(ctx)) return;
    addChart(ctx, id, { ...selectedCellOrigin(ctx), ...size }, parts, look);
    selectFloatingObject(ctx, { kind: 'chart', id });
}

// Applied onto the chart as the recipe finds it, so a key this build doesn't know survives, and so does a peer's edit
// of a part the change doesn't touch. Each part it changes is one replace of that part's string.
export function setChartSpec(ctx: Context, id: string, change: ChartSpecChange) {
    const chart = editableCurrentSheet(ctx)?.charts?.[id];
    if (chart) Object.assign(chart, chartSpecWrites(readChartSpec(chart).stored, change));
}

// Writes only the look fields given, each its own op, so a peer's edit of another field merges.
export function setChartLook(ctx: Context, id: string, look: Partial<ChartLook>) {
    const chart = editableCurrentSheet(ctx)?.charts?.[id];
    if (chart) Object.assign(chart, look);
}

// Insert → Chart: a column chart of the selection, or of the table around a single selected cell, placed below it and
// selected, so its panel shows. A selection that holds no chart inserts nothing and returns why.
export function insertChartFromSelection(ctx: Context, id: string): ChartRangeRefusal | undefined {
    const selection = ctx.selections?.at(-1);
    if (!selection || ctx.allowEdit === false) return;
    const [{ row, column }] = clipToUsedExtent(ctx, [selection]);
    const ref = currentRegion(
        { sheetId: ctx.currentSheetId, row: [row[0], row[1]], column: [column[0], column[1]] },
        ctx.book,
    );
    const spec = suggestChartSpec(ref, ctx.book);
    if (typeof spec === 'string') return spec;
    const x = ref.column[0] === 0 ? 0 : ctx.visibledatacolumn[ref.column[0] - 1];
    insertChart(ctx, id, { x, y: ctx.visibledatarow[ref.row[1]], ...CHART_DEFAULT_SIZE }, spec);
    selectFloatingObject(ctx, { kind: 'chart', id });
}

// A typed data range is set up the way Insert sets up a selection, each series keeping its id and style. Data holding
// a key this build doesn't know is left as it is, as Setup and Edit data leave it.
export function setChartDataRange(ctx: Context, id: string, ref: CellRangeRef) {
    const chart = editableCurrentSheet(ctx)?.charts?.[id];
    if (!chart) return;
    const { stored, spec } = readChartSpec(chart);
    if (!spec || holdsUnknownChartData(stored, spec)) return;
    const setup = setUpChartRange(ref, ctx.book, spec.data);
    if (typeof setup !== 'string') setChartSpec(ctx, id, chartRangeChange(setup.data));
}

// One drawing per chart record with the ranges it read, kept from version to version of the book: a chart keeps its
// record while nobody changes it, and forgetChartDrawings drops a drawing when a version changed a cell it read.
const drawings = new WeakMap<Readonly<ChartRecord>, { svg: string; reads: readonly CellRangeRef[] }>();

export function sheetChartSvg(ctx: Context, id: string, chart: Readonly<ChartRecord>): string {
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
export function sheetChartClipboardItem(ctx: Context, chart: Readonly<ChartRecord>): EigenClipboardChartItem | null {
    const inline = inlineChartSpec(chart, ctx.book);
    return inline ? buildChartClipboardItem({ chart: inline, box: chart, look: readChartLook(chart) }) : null;
}
