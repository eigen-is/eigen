// The layers of a cartesian chart: its series grouped by the type and the value axis they draw in, in paint order, each
// with the values its marks plot, which are shares in a 100% stack. A plain column chart is one layer and a combo
// several, so the plot treats them alike. It lays out its axes from what each layer reaches, then draws layer by layer.

import type { ChartSeriesStyle, ChartSpec, ChartStacking, ChartValueAxisId, InlineChartSeries } from '../types/chart';
import { CHART_VALUE_AXIS_IDS } from '../types/chart';
import { chartSeriesAxis, chartSeriesType, chartStacking } from './defaults';

// Areas draw under columns and columns under lines, so a fill hides no other type.
const PAINT_ORDER = ['area', 'column', 'line'] as const;

export type ChartSeriesGroup = { type: (typeof PAINT_ORDER)[number]; axis: ChartValueAxisId; ids: string[] };

// `index` is the series' place in the chart's drawn data, which keys its shapes, and `values` has one per category.
// `labeled`: the series draws its data labels, as its style says, and none does past the sketch cap.
export type PaintedSeries = InlineChartSeries & {
    index: number;
    color: string;
    lineWidth: number;
    style: ChartSeriesStyle;
    labeled: boolean;
};

// `tops` holds a stacked area's running sums, the edge each series draws, and is null for every other layer.
export type ChartLayer = Pick<ChartSeriesGroup, 'type' | 'axis'> & {
    stacking: ChartStacking;
    series: PaintedSeries[];
    values: (number | null)[][];
    tops: number[][] | null;
};

// Every series by its id, one that draws nothing included, the first value axis before the second within a type.
export function chartSeriesGroups(spec: ChartSpec): ChartSeriesGroup[] {
    const series = spec.data.series.map(({ id }) => ({
        id,
        type: chartSeriesType(spec, id),
        axis: chartSeriesAxis(spec, id),
    }));
    return PAINT_ORDER.flatMap((type) =>
        CHART_VALUE_AXIS_IDS.flatMap((axis) => {
            const ids = series.flatMap((s) => (s.type === type && s.axis === axis ? [s.id] : []));
            return ids.length === 0 ? [] : [{ type, axis, ids }];
        }),
    );
}

export function chartLayers(spec: ChartSpec, series: readonly PaintedSeries[]): ChartLayer[] {
    return chartSeriesGroups(spec).flatMap(({ type, axis, ids }) => {
        const members = series.filter(({ id }) => ids.includes(id));
        if (members.length === 0) return [];
        const stacking = chartStacking(spec, type);
        const raw = members.map(({ values }) => values);
        const values = stacking === 'percent' ? shares(raw) : raw;
        const tops = type === 'area' && stacking !== 'none' ? runningSums(values) : null;
        return [{ type, axis, stacking, series: members, values, tops }];
    });
}

// The slots side by side in each category's band, as the indexes of the series in them: one per stack, else one per
// column series. The columns of both axes share the band, in series order.
export function columnSlots(layers: readonly ChartLayer[]): number[][] {
    const slots = layers.flatMap(({ type, stacking, series }) => {
        if (type !== 'column') return [];
        const indexes = series.map(({ index }) => index);
        return stacking === 'none' ? indexes.map((index) => [index]) : [indexes];
    });
    return slots.sort(([a], [b]) => a - b);
}

// The lowest and highest value a layer reaches, Infinity and -Infinity when it plots none. Stacked columns sum
// positives and negatives apart.
export function layerExtent({ stacking, values, tops }: ChartLayer, zeroBlanks: boolean): [number, number] {
    const rows = tops ?? values;
    const summed = stacking !== 'none' && !tops;
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let c = 0; c < rows[0].length; c++) {
        const plotted = rows.flatMap((row) => row[c] ?? (zeroBlanks ? 0 : []));
        const up = plotted.reduce((sum, value) => sum + Math.max(0, value), 0);
        const down = plotted.reduce((sum, value) => sum + Math.min(0, value), 0);
        const reached = summed ? [down, up] : plotted;
        lo = Math.min(lo, ...reached);
        hi = Math.max(hi, ...reached);
    }
    // Float sums can run a hair past ±100%, which nice ends would round up a whole step.
    return stacking === 'percent' ? [Math.max(-1, lo), Math.min(1, hi)] : [lo, hi];
}

// Each value as its share of its category's absolute sum (Excel's percentStacked, Plot's normalize), so
// positives and negatives together span 100%. A category summing to zero has no shares and draws no bar.
function shares(values: readonly (number | null)[][]): (number | null)[][] {
    const totals = values[0].map((_, c) => values.reduce((sum, row) => sum + Math.abs(row[c] ?? 0), 0));
    return values.map((row) => row.map((value, c) => (value === null || totals[c] === 0 ? null : value / totals[c])));
}

// Each series' tops in one signed running sum, a blank counting 0, as Excel and Google stack areas: a negative value
// dips back inside the layer below, where bars sum their signs apart.
function runningSums(values: readonly (number | null)[][]): number[][] {
    let sum = values[0].map(() => 0);
    return values.map((row) => {
        sum = row.map((value, c) => sum[c] + (value ?? 0));
        return sum;
    });
}
