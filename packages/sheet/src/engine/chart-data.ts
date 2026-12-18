// A sheet chart's range data: reading its cells through the book, drawing it, inlining it for a copy, and moving its
// refs through a row op or a copied sheet. The writers apply a change onto the spec as stored, so a key this build
// doesn't know survives.

import {
    chartColor,
    chartLabel,
    chartSeriesAxis,
    chartSeriesStyle,
    chartSpecTexts,
    chartSpecWrites,
    exceedsChartSpecBytes,
    isCellRangeShape,
    MAX_CHART_POINTS,
    readChartLook,
    readChartSpec,
} from '@workspace/lib/charts';
import { isRecord } from '@workspace/lib/guards';
import { sheetFloatingBox } from '@workspace/lib/sheets';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import type {
    CellRangeRef,
    ChartData,
    ChartDataError,
    ChartSpec,
    ChartSpecChange,
    ChartSpecTexts,
    ChartValueAxisId,
    RangeChartData,
    RangeChartSeries,
} from '@workspace/lib/types/chart';
import { CHART_VALUE_AXIS_IDS } from '@workspace/lib/types/chart';
import { renderChartSpecSvg } from '@workspace/lib/vector';
import type { Book, Sheet } from './book/handle';

// Reads a range chart's cells as the grid shows them: values from the computed value, labels and names from the
// display text, hidden lines included. A series whose values were deleted is left out and keeps its id for an undo.
export function resolveRangeChartData(data: RangeChartData, book: Book): ChartData | ChartDataError {
    const usable = (ref: CellRangeRef): boolean =>
        book.sheet(ref.sheetId) !== undefined && (ref.row[0] === ref.row[1] || ref.column[0] === ref.column[1]);
    const { categories } = data;
    if (categories !== null && !usable(categories)) return 'ref';
    const series = data.series.flatMap(({ values, ...rest }) => (values ? [{ ...rest, values }] : []));
    if (series.length === 0) return 'ref';
    for (const s of series) {
        if (!usable(s.values) || (typeof s.name !== 'string' && !book.sheet(s.name.sheetId))) return 'ref';
    }

    if (rangeChartPoints(data) === null) return 'too-many-points';

    const resolved = series.map(({ id, name, values }) => ({
        id,
        name: seriesName(name, book),
        values: cellsIn(book, values, (sheet, r, c) => {
            const value = sheet.value(r, c);
            return typeof value === 'number' && Number.isFinite(value) ? value : null;
        }),
    }));
    const count = Math.max(0, ...resolved.map((s) => s.values.length));
    return {
        categories: categories
            ? cellsIn(book, categories, cellLabel).map((label) => label ?? '')
            : Array.from({ length: count }, (_, i) => String(i + 1)),
        series: resolved,
    };
}

// A one-row or one-column ref's cells in order, each read by `read`, null where a cell holds no value.
function cellsIn<T>(
    book: Book,
    ref: CellRangeRef,
    read: (sheet: Sheet, row: number, column: number) => T,
): (T | null)[] {
    const cells: (T | null)[] = Array.from({ length: Math.max(0, size(ref)) }, () => null);
    const sheet = book.sheet(ref.sheetId);
    if (!sheet) return cells;
    const [top, bottom] = ref.row;
    const [left, right] = ref.column;
    for (const { r, c } of sheet.values([top, left, bottom, right])) {
        cells[(r - top) * (right - left + 1) + c - left] = read(sheet, r, c);
    }
    return cells;
}

// A name is one cell, Google's header cell; a wider ref reads its first.
export function seriesName(name: RangeChartSeries['name'], book: Book): string {
    return typeof name === 'string' ? name : cellLabel(book.sheet(name.sheetId), name.row[0], name.column[0]);
}

// The text a chart reads from a cell: the text the grid shows, a rich-text cell's runs joined.
export function cellLabel(sheet: Sheet | undefined, row: number, column: number): string {
    return sheet ? chartLabel(sheet.display(row, column)) : '';
}

// What a chart reads: its spec, once a draw, a range chart's data, and each value axis' source format, its cells' own,
// General for cells without one.
type SheetChartReads = {
    spec: ChartSpec | null;
    data: ChartData | ChartDataError | undefined;
    sourceFormats: Record<ChartValueAxisId, string>;
};

export function readSheetChart(chart: Readonly<ChartRecord>, book: Book): SheetChartReads {
    const { spec } = readChartSpec(chart);
    return {
        spec,
        data: spec?.data.source === 'range' ? resolveRangeChartData(spec.data, book) : undefined,
        sourceFormats: {
            y: (spec && cellFormat(spec, 'y', book)) ?? 'General',
            y2: (spec && cellFormat(spec, 'y2', book)) ?? 'General',
        },
    };
}

// A chart as the editor's overlay and the export draw it, from what it read. `id` keeps its drawing's ids its own.
export function renderSheetChartSvg(
    id: string,
    chart: Readonly<ChartRecord>,
    { spec, data, sourceFormats }: SheetChartReads,
): string {
    const { width, height } = sheetFloatingBox(chart);
    return renderChartSpecSvg({ id, spec, data, width, height, look: readChartLook(chart), sourceFormats });
}

// The chart as a copy carries it to a host with no cells: its parts as text, its ranges read into inline data. Null for
// a chart that draws #REF!, too much data or nothing, or whose numbers pass the spec's size limit.
export function inlineChartSpec(chart: Readonly<ChartRecord>, book: Book): ChartSpecTexts | null {
    const { stored, spec } = readChartSpec(chart);
    const texts = chartSpecTexts(chart);
    if (!spec || !texts) return null;
    if (spec.data.source !== 'range') return texts;
    const resolved = resolveRangeChartData(spec.data, book);
    if (typeof resolved === 'string') return null;
    const kept = spec.data.series.flatMap(({ id, values }, i) => (values ? [{ id, i }] : []));
    const shifted: ChartSpecChange = kept.flatMap(({ id, i }, j) =>
        i !== j && chartSeriesStyle(spec, id).color === null
            ? [{ op: 'set', path: ['series', id, 'color'], value: chartColor(i) }]
            : [],
    );
    const formats: ChartSpecChange = CHART_VALUE_AXIS_IDS.flatMap((axis) => {
        const format = spec.axes[axis].labels.format === null ? cellFormat(spec, axis, book) : undefined;
        return format === undefined ? [] : [{ op: 'set', path: ['axes', axis, 'labels', 'format'], value: format }];
    });
    const change: ChartSpecChange = [
        { op: 'set', path: ['data'], value: walkRefs(stored['data'], () => undefined) },
        { op: 'set', path: ['data', 'source'], value: 'inline' },
        { op: 'set', path: ['data', 'categories'], value: resolved.categories },
        { op: 'set', path: ['data', 'series'], value: resolved.series },
        ...formats,
        ...shifted,
    ];
    const inline = { ...texts, ...chartSpecWrites(stored, change) };
    return exceedsChartSpecBytes(inline) ? null : inline;
}

// Rewrites a range chart's refs through `map`, under any key, so a ref this build doesn't know moves too. A null
// empties a ref, and a name ref leaves the series unnamed. The chart itself when no ref changed.
export function mapChartRefs<C extends Readonly<Record<string, unknown>>>(
    chart: C,
    map: (ref: CellRangeRef) => CellRangeRef | null,
): C {
    const { stored } = readChartSpec(chart);
    const before = stored['data'];
    if (!isRecord(before) || before['source'] !== 'range') return chart;
    let moved = false;
    const data = walkRefs(before, (ref, key) => {
        const next = map(ref);
        if (next !== ref) moved = true;
        return next ?? (key === 'name' ? '' : null);
    });
    return moved ? { ...chart, ...chartSpecWrites(stored, [{ op: 'set', path: ['data'], value: data }]) } : chart;
}

// The format of a range chart's cells on one value axis: the first value cell's of the first series drawn on it.
function cellFormat(spec: ChartSpec, axis: ChartValueAxisId, book: Book): string | undefined {
    if (spec.data.source !== 'range') return undefined;
    const first = spec.data.series.find(({ id, values }) => values && chartSeriesAxis(spec, id) === axis)?.values;
    return first ? book.sheet(first.sheetId)?.look(first.row[0], first.column[0]).fa : undefined;
}

// The values and labels a range chart's refs hold, counted before a cell is read, so a whole-column selection
// costs nothing before it is refused. Null past MAX_CHART_POINTS, where the chart draws a message instead.
function rangeChartPoints({ series, categories }: RangeChartData): number | null {
    const count = (ref: CellRangeRef | null) => (ref ? Math.max(0, size(ref)) : 0);
    const values = series.reduce((sum, s) => sum + count(s.values), 0);
    const labels = count(categories);
    return values > MAX_CHART_POINTS || labels > MAX_CHART_POINTS ? null : values + labels;
}

function size(ref: CellRangeRef): number {
    return (ref.row[1] - ref.row[0] + 1) * (ref.column[1] - ref.column[0] + 1);
}

// Stored data with every ref passed through `map`, which is told the key it sits under; undefined leaves it out. A ref
// sits on the data or on one of its series, so nothing deeper is walked.
function walkRefs(data: unknown, map: (ref: CellRangeRef, key: string) => unknown): unknown {
    const walk = (record: Record<string, unknown>) =>
        Object.fromEntries(
            Object.entries(record).flatMap(([key, value]) => {
                const next = isCellRangeShape(value) ? map(value, key) : value;
                return next === undefined ? [] : [[key, next]];
            }),
        );
    if (!isRecord(data)) return data;
    const walked = walk(data);
    const series = data['series'];
    if (Array.isArray(series)) walked['series'] = series.map((item) => (isRecord(item) ? walk(item) : item));
    return walked;
}
