// A chart as an office file states it, in Eigen's own terms, and the ChartSpec it makes. Each chart reader finds these
// facts in its own markup. What follows from them is decided here once: which of them Eigen would draw anyway and so
// stay automatic, the opacity areas share and the width lines share. It also has the refusal of a chart no spec draws
// as the file does, and the words for one left out.

import {
    canonicalChartTypes,
    chartColor,
    chartGridlines,
    chartLabel,
    chartLegendPosition,
    chartMarkers,
    chartPlacement,
    DEFAULT_CHART_SERIES_STYLE,
    defaultChartSpec,
    parseChartSpec,
} from '@workspace/lib/charts';
import type {
    ChartAxis,
    ChartBlanks,
    ChartLook,
    ChartPlacement,
    ChartSeriesStyle,
    ChartSpec,
    ChartSpecPartKey,
    ChartStacking,
    ChartType,
    ChartValueAxisId,
    LegendPosition,
    StackingChartType,
} from '@workspace/lib/types/chart';

// `name` is the type's name as people know it, such as Clustered Column, Pie of Pie or Combo, empty for one without.
type UnsupportedChart = { unsupported: { title: string; name: string } };

// `simplified` says Eigen draws the chart simpler than the file.
export type ChartRead = { spec: ChartSpec; simplified: boolean } | UnsupportedChart;

// A chart as each importer stores it: its spec's parts, and whether it draws simpler than the file.
export type ChartPartRead = { parts: Record<ChartSpecPartKey, string>; simplified: boolean };

// A chart with the look it has in its frame, or what names one no spec draws as the file does.
export type FrameChart = (ChartPartRead & { look: Omit<ChartLook, 'seed'> }) | UnsupportedChart;

export type FileSeries = {
    id: string;
    type: ChartType;
    axis: ChartValueAxisId;
    // The one it draws in, with its alpha. Undefined for the palette's.
    color: string | undefined;
    // Its line's or its outline's, 0 for a hidden line and undefined for none stated.
    widthPx: number | undefined;
    unfilled: boolean;
    smooth: boolean;
    marked: boolean;
    labeled: boolean;
};

export type FileValueAxis = {
    title: string;
    visible: boolean;
    // Undefined where the chart has no such axis.
    gridlines: boolean | undefined;
    format: string | undefined;
    min: number | null;
    max: number | null;
};

export type FileChart = {
    // What a chart without series would draw.
    type: ChartType;
    title: string;
    horizontal: boolean;
    blanks: ChartBlanks;
    fontFamily: string;
    legend: LegendPosition;
    x: { title: string; visible: boolean; reversed: boolean };
    // Undefined where the file doesn't say.
    placement: ChartPlacement | undefined;
    values: Record<ChartValueAxisId, FileValueAxis>;
    stackings: ReadonlyMap<ChartType, ChartStacking>;
    // In the order the data names them.
    series: readonly FileSeries[];
    // A pie's slices by index, those the file colors.
    slices: ReadonlyMap<number, string>;
    data: ChartSpec['data'];
};

// None for a chart past what a spec holds.
export function specOf(file: FileChart): ChartSpec | null {
    const { series, horizontal, data } = file;
    const drawn = series.length > 0 ? series.map(({ type }) => type) : [file.type];
    const types = canonicalChartTypes(drawn);
    const defaults = defaultChartSpec(types.type, data);
    const { x, y, y2 } = defaults.axes;
    const { column, area } = defaults.plots;
    const { opacity, styles } = seriesStyles(series, types.series);
    const stacking = (type: StackingChartType) => file.stackings.get(type) ?? defaults.plots[type].stacking;
    const slices = [...file.slices].flatMap(([i, own]) => {
        const color = auto(own, chartColor(i));
        return color === null ? [] : [[i, { color }]];
    });
    const automatic: ChartSpec = {
        ...defaults,
        title: { text: file.title },
        chart: {
            type: types.type,
            orientation: horizontal ? 'horizontal' : 'vertical',
            // A blank in an area drops to zero whatever the file says, while one beside another type stays the gap that
            // type draws.
            blanks: file.blanks === 'gap' && drawn.every((type) => type === 'area') ? 'zero' : file.blanks,
            fontFamily: file.fontFamily,
        },
        axes: {
            x: {
                ...x,
                title: { text: file.x.title },
                visible: file.x.visible,
                // A bar chart's own direction runs down its side.
                scale: { ...x.scale, reversed: auto(file.x.reversed, horizontal) },
            },
            y: valueAxis(file.values.y, y),
            y2: valueAxis(file.values.y2, y2),
        },
        plots: {
            ...defaults.plots,
            column: { ...column, stacking: stacking('column') },
            area: { stacking: stacking('area'), fillOpacity: opacity ?? area.fillOpacity },
        },
        series: Object.fromEntries(series.map(({ id }, i) => [id, styles[i]])),
        points: types.type === 'pie' && series.length > 0 ? { [series[0].id]: Object.fromEntries(slices) } : {},
    };
    return parseChartSpec(JSON.stringify(withStatedDefaults(automatic, file)));
}

// A default that depends on what the chart draws is stored only where the file differs from it, so a Type switch brings
// the new type's own. Eigen writes an automatic color as the palette's at its place, so it reads back automatic too.
function auto<T>(value: T, own: T): T | null {
    return value === own ? null : value;
}

function withStatedDefaults(spec: ChartSpec, { legend, placement, values }: FileChart): ChartSpec {
    const { x } = spec.axes;
    const gridlines = (id: ChartValueAxisId): ChartAxis => {
        const stated = values[id].gridlines;
        const visible = stated === undefined ? null : auto(stated, chartGridlines(spec, id));
        return { ...spec.axes[id], gridlines: { visible } };
    };
    return {
        ...spec,
        legend: { position: auto(legend, chartLegendPosition(spec)) },
        axes: {
            x: { ...x, scale: { ...x.scale, placement: auto(placement, chartPlacement(spec)) ?? null } },
            y: gridlines('y'),
            y2: gridlines('y2'),
        },
    };
}

function valueAxis({ title, visible, format, min, max }: FileValueAxis, own: ChartAxis): ChartAxis {
    return {
        ...own,
        title: { text: title },
        visible,
        labels: { format: format && format !== 'General' ? chartLabel(format) : null },
        scale: { ...own.scale, min, max },
    };
}

// ── The series ──────────────────────────────────────────────────────────────────────────────────────────────────

// Each series' style, and the fill opacity its areas share, in percent.
function seriesStyles(
    series: readonly FileSeries[],
    types: readonly (ChartType | null)[],
): { opacity: number | undefined; styles: ChartSeriesStyle[] } {
    const widths = seriesWidths(series);
    const colors = series.map(({ color }, i) => color ?? chartColor(i));
    // The most opaque area's.
    const alphas = series.flatMap(({ type, unfilled }, i) =>
        type === 'area' && !unfilled ? [alphaOf(colors[i])] : [],
    );
    const opacity = alphas.length > 0 ? Math.max(...alphas) : undefined;
    const styles = series.map(
        ({ type, axis, smooth, marked, labeled }, i): ChartSeriesStyle => ({
            type: types[i],
            yAxis: axis,
            color: auto(type === 'area' ? relativeTo(opacity, colors[i]) : colors[i], chartColor(i)),
            line: { smooth, widthPx: widths.own[i] },
            marker: { visible: auto(marked, chartMarkers(DEFAULT_CHART_SERIES_STYLE)) },
            labels: { visible: labeled },
        }),
    );
    return { opacity: opacity === undefined ? undefined : Math.round(opacity * 100), styles };
}

// The look's one series width in px, the first drawn line's, and each line's own where it differs. With every line
// hidden it is 0, or a combo's first column's or area's outline, undefined when that states none.
export function seriesWidths(series: readonly { type: ChartType | undefined; widthPx: number | undefined }[]): {
    look: number | undefined;
    own: (number | null)[];
} {
    const own = series.map(({ type, widthPx }) => (type === 'line' ? (widthPx ?? null) : null));
    const filled = series.find(({ type }) => type !== 'line');
    const hidden = filled || series.length === 0 ? filled?.widthPx : 0;
    const look = own.find((width) => width !== null && width > 0) ?? hidden;
    return { look, own: own.map((width) => (width === look ? null : width)) };
}

// An area's color keeps its alpha relative to the chart's fill opacity, so series a file fades apart, as Google Sheets
// writes them, still draw apart.
function relativeTo(opacity: number | undefined, color: string): string {
    const share = opacity ? Math.round((alphaOf(color) / opacity) * 255) : 255;
    return share < 255 ? `${color.slice(0, 7)}${share.toString(16).padStart(2, '0')}` : color.slice(0, 7);
}

function alphaOf(color: string): number {
    return color.length === 9 ? Number.parseInt(color.slice(7), 16) / 255 : 1;
}

// ── What a file states ──────────────────────────────────────────────────────────────────────────────────────────

// Thrown where a spec can't draw the chart as the file does. One past the spec's caps on points or series is told apart:
// Eigen draws its kind, so the line it leaves names none.
export class ChartRefusal extends Error {
    public constructor(public readonly tooLarge: boolean) {
        super(tooLarge ? 'chart too large' : 'unsupported chart');
    }
}

export function unsupported(): never {
    throw new ChartRefusal(false);
}

export function tooLarge(): never {
    throw new ChartRefusal(true);
}

// NaN and INF, which a schema's double may be, are no number.
export function numberOf(value: string | undefined): number | null {
    const number = value?.trim() ? Number(value) : Number.NaN;
    return Number.isFinite(number) ? number : null;
}

// ── A chart left out ────────────────────────────────────────────────────────────────────────────────────────────

export const CHART_NOT_IMPORTED = 'Chart not imported';
// What follows the kind's name on the line a chart of a kind Eigen can't draw leaves.
export const KIND_NOT_IMPORTED = 'chart not imported';

// What a format shows in place of a chart its reader can't draw: which kind it was, and its title.
export function droppedChart({ title, name }: { title: string; name: string }): string[] {
    const label = name ? `${name} ${KIND_NOT_IMPORTED}` : CHART_NOT_IMPORTED;
    return title ? [label, title] : [label];
}
