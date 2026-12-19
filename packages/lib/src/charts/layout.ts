// A chart as canvas elements plus lines of text: the one layout every surface draws and Convert to shapes unpacks.
// Pure and synchronous, in the box's local coordinates, so the server and the live canvas run the same code. It
// places the title and legend, hands the rest of the box to the pie or the cartesian plot, and draws one centered
// message instead when there is nothing to plot. The look is Google's: text scales with the box, light gridlines,
// no tick marks, zero-based bars.

import type {
    ChartBox,
    ChartData,
    ChartLabel,
    ChartLayout,
    ChartLayoutInput,
    ChartShape,
    ChartSpec,
} from '../types/chart';
import { isBordered, isUnpainted } from '../vector/fill';
import { getLineHeightPx } from '../vector/font-metrics';
import { layoutCartesian } from './cartesian';
import type { Context, Frame } from './context';
import { CHART_TITLE_SCALE, chartContext } from './context';
import { chartColor, chartLegendPosition, chartMarkers, chartSeriesStyle, chartSeriesType } from './defaults';
import { fit, label } from './labels';
import type { PaintedSeries } from './layers';
import type { LegendItem } from './legend';
import { placeLegend } from './legend';
import { inlineRowCount } from './limits';
import { layoutPie, sliceColor } from './pie';
import { rectangle } from './shapes';

// Every line a chart draws in place of a plot.
export const CHART_MESSAGES = {
    noData: 'No data',
    pieNeedsPositive: 'Pie charts need positive values',
    tooSmall: 'Chart too small',
    unreadable: "This chart can't be shown",
    ref: '#REF!',
    tooManyPoints: 'Too much data for a chart',
};

// Past this many points a chart's data marks draw flat, while its frame and legend keep the sketch: a rough or hatched
// mark costs far more than a flat one, and every viewer, copy and export draws it again.
export const MAX_SKETCH_POINTS = 200;

// Keeps sums and spans finite whatever a cell holds; nothing plots past it anyway.
const MAX_VALUE = 1e100;

export function layoutChart({ spec, data, sourceFormats, ...box }: ChartLayoutInput): ChartLayout {
    const ctx = chartContext(box, spec.chart.fontFamily);
    const background = backgroundShapes(ctx);
    const message = (text: string): ChartLayout => ({ shapes: background, labels: messageLabel(ctx, text) });

    const count = inlineRowCount(data);
    if (data.series.length === 0 || count === 0) return message(CHART_MESSAGES.noData);
    const values = data.series.map((series) =>
        Array.from({ length: count }, (_, i) => {
            const value = series.values[i] ?? null;
            return value === null ? null : Math.min(MAX_VALUE, Math.max(-MAX_VALUE, value));
        }),
    );
    if (values.every((row) => row.every((value) => value === null))) return message(CHART_MESSAGES.noData);
    const categories = Array.from({ length: count }, (_, i) => data.categories[i] ?? '');
    // Past the sketch cap a chart draws no data labels, which bounds their collision pass.
    const capped = isSketchCapped(spec, data);
    // An automatic color is the palette's at the series' place in the spec, so a range series after one whose values
    // were deleted keeps the color the editor shows it in.
    const series = data.series.map(({ id, name }, index): PaintedSeries => {
        const style = chartSeriesStyle(spec, id);
        return {
            id,
            name,
            index,
            values: values[index],
            color: style.color ?? chartColor(spec.data.series.findIndex((s) => s.id === id)),
            lineWidth: style.line.widthPx ?? ctx.look.seriesStrokeWidth,
            style,
            labeled: style.labels.visible && !capped,
        };
    });
    const type = spec.chart.type;
    // A pie draws its first series, whose points are its slices.
    const pieId = data.series[0].id;

    if (type === 'pie') {
        const slices = values[0];
        if (slices.some((value) => value !== null && value < 0)) return message(CHART_MESSAGES.pieNeedsPositive);
        if (!slices.some((value) => value !== null && value > 0)) return message(CHART_MESSAGES.noData);
    }

    const items: LegendItem[] =
        type === 'pie'
            ? categories.map((name, i) => ({ name, color: sliceColor(spec, pieId, i), line: null }))
            : series.map(({ id, name, color, lineWidth, style }) => ({
                  name,
                  color,
                  line:
                      chartSeriesType(spec, id) === 'line' ? { width: lineWidth, markers: chartMarkers(style) } : null,
              }));
    const legend = placeLegend(ctx, chartLegendPosition(spec), items, placeTitle(ctx, spec.title.text));
    const frame = legend.frame;

    // Past MAX_SKETCH_POINTS the data marks draw unsketched and solid, their labels still the chart's. An unfilled
    // mark is only its outline, which costs what a solid one does.
    const seriesFillStyle = ctx.look.seriesFillStyle === 'none' ? 'none' : 'solid';
    const marks: Context = capped ? { ...ctx, look: { ...ctx.look, roughness: 0, seriesFillStyle } } : ctx;
    const cartesian = (painted: PaintedSeries[]) =>
        layoutCartesian(ctx, marks, spec, categories, painted, frame, sourceFormats);
    // Data labels are the first thing to give: a plot too small with them is laid out again without.
    const plot =
        type === 'pie'
            ? layoutPie(marks, spec, pieId, categories, values[0], frame)
            : (cartesian(series) ?? cartesian(series.map((s) => ({ ...s, labeled: false }))));
    if (!plot) return message(CHART_MESSAGES.tooSmall);
    return { shapes: [...background, ...plot, ...legend.shapes], labels: ctx.labels };
}

// Whether the chart's data marks draw flat whatever its look, which a panel says. A pie plots only its first series.
export function isSketchCapped(spec: ChartSpec, data: ChartData): boolean {
    const plotted = spec.chart.type === 'pie' ? data.series.slice(0, 1) : data.series;
    return plotted.reduce((sum, series) => sum + series.values.length, 0) > MAX_SKETCH_POINTS;
}

// The same for a chart that holds its data, as a doc's and a canvas's do; a range's lives on its sheet.
export function isInlineSketchCapped(spec: ChartSpec): boolean {
    return spec.data.source === 'inline' && isSketchCapped(spec, spec.data);
}

// The chart's background and one centered line instead of a plot, as a chart with nothing to plot draws.
export function layoutChartMessage(box: ChartBox, text: string, fontFamily: string): ChartLayout {
    const ctx = chartContext(box, fontFamily);
    return { shapes: backgroundShapes(ctx), labels: messageLabel(ctx, text) };
}

// The chart area as one rectangle in the chart's own fill, border and corners. The border is inset by half its width,
// so all of it stays inside the box.
function backgroundShapes(ctx: Context): ChartShape[] {
    if (isUnpainted(ctx.look)) return [];
    const { fill, strokeColor, strokeWidth, strokeStyle, corners } = ctx.look;
    const inset = isBordered(ctx.look) ? strokeWidth / 2 : 0;
    const box = { x: inset, y: inset, width: ctx.width - 2 * inset, height: ctx.height - 2 * inset };
    return [rectangle(ctx, 'background', box, { fill, strokeColor, strokeWidth, strokeStyle }, corners)];
}

function messageLabel(ctx: Context, text: string): ChartLabel[] {
    if (ctx.lineHeight > ctx.height) return [];
    const fitted = fit(ctx, text, ctx.width - 2 * ctx.pad);
    return fitted === '' ? [] : [label(ctx, fitted, ctx.width / 2, (ctx.height - ctx.lineHeight) / 2, 'middle')];
}

// The title on top in bold; returns the frame below it, inside the padding.
function placeTitle(ctx: Context, title: string): Frame {
    const frame = { left: ctx.pad, top: ctx.pad, right: ctx.width - ctx.pad, bottom: ctx.height - ctx.pad };
    const size = ctx.fontSize * CHART_TITLE_SCALE;
    const text = fit(ctx, title, frame.right - frame.left, size, true);
    if (text === '') return frame;
    ctx.labels.push(label(ctx, text, ctx.width / 2, frame.top, 'middle', { fontSize: size, bold: true }));
    return { ...frame, top: frame.top + getLineHeightPx(ctx.fontFamily, size) + ctx.gap };
}
