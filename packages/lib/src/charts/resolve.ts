// Turns a stored spec, as any peer or paste wrote it, into the validated ChartSpec that search, exports, the layout
// and the editors read. Only the chart's type and its data are required: malformed data or a hard limit resolves as
// null, never a throw, and a presentation field that is missing or invalid reads its default. Keys this build doesn't
// know are left out of the result. The stored-chart reader calls it once per read.

import { isRecord } from '../core/guards';
import { stripNonXmlChars } from '../core/xml';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT } from '../sheets/defaults';
import type {
    CellRangeRef,
    ChartAxis,
    ChartPoint,
    ChartSeriesStyle,
    ChartSpec,
    InlineChartData,
    InlineChartSeries,
    RangeChartData,
    RangeChartSeries,
    StackingChartType,
    StoredChartSpec,
} from '../types/chart';
import {
    CHART_BLANKS,
    CHART_ORIENTATIONS,
    CHART_PLACEMENTS,
    CHART_STACKINGS,
    CHART_TYPES,
    CHART_VALUE_AXIS_IDS,
    LEGEND_POSITIONS,
} from '../types/chart';
import { truncateText } from '../validation/text';
import { bool, color, fontFamily, oneOf, str, strokeWidth } from '../vector/kinds/read-fields';
import { prop } from '../vector/types';
import { chartFamily, DEFAULT_CHART_SERIES_STYLE, defaultChartSpec } from './defaults';
import {
    chartPointIndex,
    isChartSeriesId,
    MAX_CHART_LABEL_LENGTH,
    MAX_CHART_POINTS,
    MAX_CHART_SERIES,
    own,
} from './limits';

// The field readers throw on what makes the spec unreadable, so they stay straight-line, and this one catch turns
// that into null.
export function resolveChartSpec(stored: StoredChartSpec): ChartSpec | null {
    try {
        return validChartSpec(stored);
    } catch {
        return null;
    }
}

// Edit data rebuilds the data from the keys this build reads, so a key it doesn't (a newer build's array beside a
// series' values) would fall out of step with them: such a chart's data is shown, not edited.
export function holdsUnknownChartData(stored: StoredChartSpec, spec: ChartSpec): boolean {
    const known = (item: unknown, read: object) =>
        isRecord(item) && Object.keys(item).every((key) => Object.hasOwn(read, key));
    const data = isRecord(stored['data']) ? stored['data'] : {};
    const series = Array.isArray(data['series']) ? data['series'] : [];
    return !known(data, spec.data) || series.some((item, i) => !known(item, spec.data.series[i]));
}

// What a search finds a chart by: its titles, series names and inline categories, a line each.
export function chartSearchText(spec: ChartSpec | null): string {
    if (!spec) return '';
    const { data } = spec;
    return [
        spec.title.text,
        spec.axes.x.title.text,
        spec.axes.y.title.text,
        spec.axes.y2.title.text,
        ...data.series.flatMap((series) => (typeof series.name === 'string' ? [series.name] : [])),
        ...(data.source === 'inline' ? data.categories : []),
    ]
        .filter((text) => text !== '')
        .join('\n');
}

// Every chart label, stored or read from a cell, reaches SVG <text>, so what XML cannot hold is
// dropped. Truncated, not rejected: an imported file's overlong label should not cost the whole chart.
export function chartLabel(value: string): string {
    return truncateText(stripNonXmlChars(value), MAX_CHART_LABEL_LENGTH);
}

// Whether a value has the shape of a CellRangeRef, so a writer can find a ref under any key. It checks the sheet id and
// the two integer pairs only: extra keys are accepted and the bounds are not checked.
export function isCellRangeShape(value: unknown): value is CellRangeRef {
    const bounds = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(Number.isInteger);
    return isRecord(value) && typeof value['sheetId'] === 'string' && bounds(value['row']) && bounds(value['column']);
}

// A part that isn't a record reads as empty, so each of its keys reads its default.
function validChartSpec(v: unknown): ChartSpec {
    const spec = record(v);
    const chart = record(prop(spec, 'chart'));
    const type = member(prop(chart, 'type'), CHART_TYPES);
    const data = chartData(prop(spec, 'data'));
    const defaults = defaultChartSpec(type, data);
    const axes = optionalRecord(prop(spec, 'axes'));
    const plots = optionalRecord(prop(spec, 'plots'));
    const series = optionalRecord(prop(spec, 'series'));
    const stacking = (plotType: StackingChartType) =>
        oneOf(
            prop(optionalRecord(own(plots, plotType)), 'stacking'),
            CHART_STACKINGS,
            defaults.plots[plotType].stacking,
        );
    const fillOpacity = prop(optionalRecord(own(plots, 'area')), 'fillOpacity');
    return {
        chart: {
            type,
            orientation: oneOf(prop(chart, 'orientation'), CHART_ORIENTATIONS, defaults.chart.orientation),
            blanks: oneOf(prop(chart, 'blanks'), CHART_BLANKS, defaults.chart.blanks),
            fontFamily: fontFamily(prop(chart, 'fontFamily'), defaults.chart.fontFamily),
        },
        title: { text: labelText(str(prop(optionalRecord(prop(spec, 'title')), 'text'), defaults.title.text)) },
        legend: {
            position: oneOf(
                prop(optionalRecord(prop(spec, 'legend')), 'position'),
                LEGEND_POSITIONS,
                defaults.legend.position,
            ),
        },
        axes: {
            x: chartAxis(own(axes, 'x'), defaults.axes.x),
            y: chartAxis(own(axes, 'y'), defaults.axes.y),
            y2: chartAxis(own(axes, 'y2'), defaults.axes.y2),
        },
        plots: {
            column: { stacking: stacking('column') },
            line: {},
            area: {
                stacking: stacking('area'),
                fillOpacity:
                    typeof fillOpacity === 'number' && fillOpacity >= 0 && fillOpacity <= 100
                        ? fillOpacity
                        : defaults.plots.area.fillOpacity,
            },
            pie: {},
        },
        series: Object.fromEntries(data.series.map(({ id }) => [id, seriesStyle(own(series, id), type)])),
        points: chartPoints(prop(spec, 'points'), data.series),
        data,
    };
}

function chartAxis(v: unknown, defaults: ChartAxis): ChartAxis {
    const axis = optionalRecord(v);
    const scale = optionalRecord(prop(axis, 'scale'));
    const min = finiteOr(prop(scale, 'min'), defaults.scale.min);
    const max = finiteOr(prop(scale, 'max'), defaults.scale.max);
    const ordered = min === null || max === null || min < max;
    const format = prop(optionalRecord(prop(axis, 'labels')), 'format');
    return {
        title: { text: labelText(str(prop(optionalRecord(prop(axis, 'title')), 'text'), defaults.title.text)) },
        visible: bool(prop(axis, 'visible'), defaults.visible),
        gridlines: {
            visible: bool(prop(optionalRecord(prop(axis, 'gridlines')), 'visible'), defaults.gridlines.visible),
        },
        labels: { format: typeof format === 'string' ? labelText(format) : defaults.labels.format },
        scale: {
            min: ordered ? min : null,
            max: ordered ? max : null,
            reversed: bool(prop(scale, 'reversed'), defaults.scale.reversed),
            placement: oneOf(prop(scale, 'placement'), CHART_PLACEMENTS, defaults.scale.placement),
        },
    };
}

// A series type that is unknown, or of a family that can't share the chart's plot, draws in the chart's type.
function seriesStyle(v: unknown, chartType: ChartSpec['chart']['type']): ChartSeriesStyle {
    const style = optionalRecord(v);
    const type = oneOf(prop(style, 'type'), CHART_TYPES, null);
    const line = optionalRecord(prop(style, 'line'));
    const widthPx = finiteOr(prop(line, 'widthPx'), null);
    const defaults = DEFAULT_CHART_SERIES_STYLE;
    return {
        type: type && chartFamily(type) === chartFamily(chartType) ? type : defaults.type,
        yAxis: oneOf(prop(style, 'yAxis'), CHART_VALUE_AXIS_IDS, defaults.yAxis),
        color: color(prop(style, 'color'), defaults.color),
        line: {
            smooth: bool(prop(line, 'smooth'), defaults.line.smooth),
            widthPx: widthPx === null ? null : strokeWidth(widthPx),
        },
        marker: { visible: bool(prop(optionalRecord(prop(style, 'marker')), 'visible'), defaults.marker.visible) },
        labels: { visible: bool(prop(optionalRecord(prop(style, 'labels')), 'visible'), defaults.labels.visible) },
    };
}

// The points of the series data names, by a key that is an index; a series with none has no entry.
function chartPoints(v: unknown, series: readonly { id: string }[]): ChartSpec['points'] {
    const stored = optionalRecord(v);
    const points: ChartSpec['points'] = {};
    for (const { id } of series) {
        const entries = optionalRecord(own(stored, id));
        const read = Object.entries(entries).flatMap(([key, entry]): [number, ChartPoint][] => {
            const index = chartPointIndex(key);
            return index !== null && isRecord(entry) ? [[index, { color: color(prop(entry, 'color'), null) }]] : [];
        });
        if (read.length > 0) points[id] = Object.fromEntries(read);
    }
    return points;
}

function chartData(v: unknown): InlineChartData | RangeChartData {
    const data = record(v);
    const source = prop(data, 'source');
    const series = list(prop(data, 'series'));
    if (series.length > MAX_CHART_SERIES) invalid();
    if (source === 'inline') {
        const categories = list(prop(data, 'categories')).map(labelText);
        const inline = uniqueIds(series.map(inlineSeries));
        const points = inline.reduce((sum, { values }) => sum + values.length, 0);
        if (points > MAX_CHART_POINTS || categories.length > MAX_CHART_POINTS) invalid();
        return { source, categories, series: inline };
    }
    if (source === 'range') {
        const categories = prop(data, 'categories');
        return {
            source,
            categories: categories === null ? null : cellRange(categories),
            series: uniqueIds(series.map(rangeSeries)),
        };
    }
    return invalid();
}

function inlineSeries(v: unknown): InlineChartSeries {
    const series = record(v);
    return {
        id: seriesId(prop(series, 'id')),
        name: labelText(str(prop(series, 'name'), '')),
        values: list(prop(series, 'values')).map(finiteOrNull),
    };
}

function rangeSeries(v: unknown): RangeChartSeries {
    const series = record(v);
    const name = prop(series, 'name');
    const values = prop(series, 'values');
    return {
        id: seriesId(prop(series, 'id')),
        name: typeof name === 'string' ? labelText(name) : cellRange(name),
        values: values === null ? null : cellRange(values),
    };
}

function seriesId(v: unknown): string {
    return typeof v === 'string' && isChartSeriesId(v) ? v : invalid();
}

function uniqueIds<S extends { id: string }>(series: S[]): S[] {
    return new Set(series.map(({ id }) => id)).size === series.length ? series : invalid();
}

function cellRange(v: unknown): CellRangeRef {
    const ref = record(v);
    const sheetId = prop(ref, 'sheetId');
    if (typeof sheetId !== 'string' || sheetId === '') invalid();
    return {
        sheetId,
        row: span(prop(ref, 'row'), REFERENCE_ROW_COUNT),
        column: span(prop(ref, 'column'), REFERENCE_COLUMN_COUNT),
    };
}

function span(v: unknown, count: number): [number, number] {
    const bounds = list(v);
    const start = cellIndex(bounds[0], count);
    const end = cellIndex(bounds[1], count);
    return bounds.length === 2 && start <= end ? [start, end] : invalid();
}

function cellIndex(v: unknown, count: number): number {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < count ? v : invalid();
}

function labelText(v: unknown): string {
    return typeof v === 'string' ? chartLabel(v) : invalid();
}

function finiteOrNull(v: unknown): number | null {
    if (v === null) return null;
    return typeof v === 'number' && Number.isFinite(v) ? v : invalid();
}

function finiteOr(v: unknown, fallback: number | null): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function member<T extends string>(v: unknown, allowed: readonly T[]): T {
    for (const option of allowed) {
        if (option === v) return option;
    }
    return invalid();
}

function record(v: unknown): object {
    return isRecord(v) ? v : invalid();
}

function optionalRecord(v: unknown): Record<string, unknown> {
    return isRecord(v) ? v : {};
}

function list(v: unknown): unknown[] {
    return Array.isArray(v) ? v : invalid();
}

const INVALID = new Error('invalid chart spec');

function invalid(): never {
    throw INVALID;
}
