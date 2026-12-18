// The plot of a column, line or area chart, or a mix of them: a category axis and up to two value axes at right angles,
// their tick and category labels, the gridlines and baseline, and the room the marks and their data labels get. The
// first value axis stands left of the plot and the second right, and a bar chart, columns on their side, turns its one
// value axis below. The layout calls it with the frame the title and legend leave, and with a second context in which
// the marks draw, flat when the chart is past its sketch cap.

import { numberDisplay } from '@workspace/formula/format';
import type { ChartLabel, ChartLayoutInput, ChartShape, ChartSpec, ChartValueAxisId } from '../types/chart';
import { CHART_VALUE_AXIS_IDS } from '../types/chart';
import type { VectorLinearElement } from '../vector/types';
import type { Context, Frame } from './context';
import { LABEL_SHARE } from './context';
import { chartGridlines, chartPlacement, chartReversed, isHorizontalChart, isPercentAxis } from './defaults';
import { fit, hideCrowded, keepUntouched, label, measure } from './labels';
import type { ChartLayer, PaintedSeries } from './layers';
import { chartLayers, columnSlots, layerExtent } from './layers';
import type { ValueText } from './marks';
import { barMarks, lineMarks } from './marks';
import type { Band, ChartTickFormat, ValueAxis } from './scales';
import { bandScale, MAX_TICK_COUNT, valueAxis, valueExtent } from './scales';
import { line, strokePaint } from './shapes';
import { formatPercentTick, formatTickValue } from './ticks';

// Excalidraw's faint range; Google's gridlines are a light gray.
export const GRIDLINE_OPACITY = 20;
// Ems between value ticks: vertical axes stack one-line labels, horizontal ones sit numbers side by side.
const VERTICAL_TICK_SPACING = 4;
const HORIZONTAL_TICK_SPACING = 6;
const ROTATED = -45;
const SIN45 = Math.SQRT1_2;
// Float error can put a label that ends at its room's edge a hair past it.
const EDGE_SLACK = 1e-6;

// A value axis the chart draws, and then with its ticks, as many as the placement finds room for.
type PlotAxis = { id: ChartValueAxisId; extent: [number, number]; tickText: ChartTickFormat };
type PlacedAxis = ValueAxis & { id: ChartValueAxisId };

// The room past the marks that their data labels need on each side, and the widest label at either end category.
type LabelRoom = { above: number; below: number; left: number; right: number; ends: number };

// `bounds` is the plot grown by the room its data labels reserve, which a label may not leave.
type Placement = { plot: Frame; bounds: Frame; band: Band; axes: PlacedAxis[]; names: ChartLabel[] };

// Null when the frame is too small for a plot.
export function layoutCartesian(
    ctx: Context,
    marks: Context,
    spec: ChartSpec,
    categories: readonly string[],
    series: readonly PaintedSeries[],
    frame: Frame,
    sourceFormats: ChartLayoutInput['sourceFormats'],
): ChartShape[] | null {
    const horizontal = isHorizontalChart(spec);
    const { blanks } = spec.chart;
    const layers = chartLayers(spec, series);
    const texts = layers.map((layer) => valueTexts(ctx, spec, layer, sourceFormats?.[layer.axis]));
    const drawnAxes = CHART_VALUE_AXIS_IDS.flatMap((id): PlotAxis[] => {
        const on = layers.filter(({ axis }) => axis === id);
        if (on.length === 0) return [];
        const reaches = on.map((layer) => layerExtent(layer, blanks === 'zero'));
        const extent = valueExtent(
            reaches,
            on.some(({ type }) => type !== 'line'),
        );
        return [{ id, extent, tickText: tickFormat(spec, id, sourceFormats?.[id]) }];
    });
    const room = labelRoom(ctx, layers, texts);
    const columns = columnSlots(layers);
    // Only points can sit on the ticks: a column needs its band.
    const onTicks = columns.length === 0 && chartPlacement(spec) === 'onTicks';
    const { plot, bounds, band, axes, names } = horizontal
        ? placeSideways(ctx, spec, categories, frame, room, drawnAxes)
        : placeUpright(ctx, spec, categories, frame, room, drawnAxes, onTicks);
    const minPlot = 2 * ctx.fontSize;
    if (plot.right - plot.left < minPlot || plot.bottom - plot.top < minPlot) return null;
    ctx.labels.push(...names);

    // Value → pixel along its axis, held to the plot so min/max clip the marks.
    const scaleOf =
        ({ lo, hi }: PlacedAxis) =>
        (value: number): number => {
            const t = Math.min(1, Math.max(0, (value - lo) / (hi - lo)));
            return horizontal ? plot.left + t * (plot.right - plot.left) : plot.bottom - t * (plot.bottom - plot.top);
        };
    const shapes: ChartShape[] = [];
    // The categories run along the first value axis' zero, and the baseline stands in for a gridline there. Without it
    // the gridline draws, as Office keeps its 0 line.
    const baseline = spec.axes.x.visible ? scaleOf(axes[0])(0) : null;
    for (const axis of axes) {
        if (spec.axes[axis.id].visible) ctx.labels.push(...tickLabels(ctx, axis, scaleOf(axis), plot, horizontal));
        if (!chartGridlines(spec, axis.id)) continue;
        // Every tick keeps its gridline, its label hidden or not.
        for (const [i, tick] of axis.ticks.entries()) {
            const at = scaleOf(axis)(tick);
            const key = axis.id === 'y' ? `gridline:${i}` : `gridline:${axis.id}:${i}`;
            if (at !== baseline) shapes.push(rule(ctx, key, at, plot, horizontal, GRIDLINE_OPACITY));
        }
    }
    const drawn = layers.flatMap((layer, i) =>
        axes
            .filter(({ id }) => id === layer.axis)
            .map((axis) => {
                const at = { band, scale: scaleOf(axis), blanks };
                return layer.type === 'column'
                    ? barMarks(marks, layer, texts[i], at, columns, horizontal)
                    : lineMarks(marks, layer, texts[i], at, spec.plots.area.fillOpacity);
            }),
    );
    shapes.push(...drawn.flatMap((layer) => layer.shapes), ...drawn.flatMap((layer) => layer.markers));
    if (baseline !== null) shapes.push(rule(ctx, 'baseline', baseline, plot, horizontal));
    // Crowded data labels hide, never move, as Highcharts' do: the biggest bar's label keeps its place, and on a line
    // the first series'. The tick labels and category names sit outside the bounds, so a label inside can't touch them.
    const ranked = drawn
        .flatMap(({ labels }) => labels)
        .filter(
            ({ box }) =>
                box.left >= bounds.left - EDGE_SLACK &&
                box.right <= bounds.right + EDGE_SLACK &&
                box.top >= bounds.top - EDGE_SLACK &&
                box.bottom <= bounds.bottom + EDGE_SLACK,
        )
        .sort((a, b) => b.area - a.area);
    ctx.labels.push(...keepUntouched(ctx, ranked), ...axisTitles(ctx, spec, axes, plot, frame, horizontal));
    return shapes;
}

// An axis of shares reads percents whatever its format says.
function tickFormat(spec: ChartSpec, axis: ChartValueAxisId, sourceFormat: string | undefined): ChartTickFormat {
    if (isPercentAxis(spec, axis)) return formatPercentTick;
    const format = spec.axes[axis].labels.format ?? sourceFormat;
    return format === undefined ? formatTickValue : (value) => numberDisplay(value, format);
}

// A data label reads its raw value in its axis' format. On an axis of shares that format reads shares, so every label
// there, a raw line's too, takes the source's.
function valueTexts(
    ctx: Context,
    spec: ChartSpec,
    { axis, series }: ChartLayer,
    sourceFormat: string | undefined,
): (ValueText | null)[][] {
    const own = isPercentAxis(spec, axis) ? null : spec.axes[axis].labels.format;
    const format = own ?? sourceFormat ?? 'General';
    return series.map(({ labeled, values }) =>
        values.map((value) => {
            if (!labeled || value === null) return null;
            const text = numberDisplay(value, format);
            return { value, text, width: measure(ctx, text) };
        }),
    );
}

// A label past a bar's end or above a point needs room beyond the marks; a stacked segment's sits inside it.
function labelRoom(ctx: Context, layers: readonly ChartLayer[], texts: (ValueText | null)[][][]): LabelRoom {
    const { lineHeight: lh, gap } = ctx;
    const outside = layers.flatMap(({ type, stacking }, i) =>
        stacking !== 'none'
            ? []
            : texts[i]
                  .flat()
                  .flatMap((text) =>
                      text ? [{ width: text.width + gap, negative: type === 'column' && text.value < 0 }] : [],
                  ),
    );
    const widths = (negative: boolean) => outside.filter((l) => l.negative === negative).map(({ width }) => width);
    const ends = texts.flat().flatMap((row) => [row[0]?.width ?? 0, row[row.length - 1]?.width ?? 0]);
    return {
        above: widths(false).length > 0 ? lh + gap : 0,
        below: widths(true).length > 0 ? lh + gap : 0,
        left: Math.max(0, ...widths(true)),
        right: Math.max(0, ...widths(false)),
        ends: Math.max(0, ...ends),
    };
}

function axesAt(ctx: Context, spec: ChartSpec, axes: readonly PlotAxis[], count: number): PlacedAxis[] {
    return axes.map(({ id, extent, tickText }) => ({
        id,
        ...valueAxis(ctx, spec.axes[id].scale, extent, count, tickText),
    }));
}

function titleRoom(ctx: Context, title: string): number {
    return title === '' ? 0 : ctx.lineHeight + ctx.gap;
}

// A bar chart: the names left of their bands and the one value axis below the plot.
function placeSideways(
    ctx: Context,
    spec: ChartSpec,
    categories: readonly string[],
    frame: Frame,
    labels: LabelRoom,
    drawnAxes: readonly PlotAxis[],
): Placement {
    const { lineHeight: lh, gap, fontSize } = ctx;
    const { x, y } = spec.axes;
    const top = frame.top;
    const floor = frame.bottom - titleRoom(ctx, y.title.text);
    const bottom = y.visible ? floor - gap - lh : floor;
    // The names sit centered on their bands, so thin bands keep half a line in from the plot's ends.
    const band = bandScale(categories.length, top, bottom, chartReversed(spec), x.visible ? lh / 2 : 0);
    const every = Math.max(1, Math.ceil(lh / band.step));
    const side = frame.left + titleRoom(ctx, x.title.text);
    const room = (frame.right - side) * LABEL_SHARE;
    const fitted = x.visible ? categories.map((name, i) => (i % every === 0 ? fit(ctx, name, room) : '')) : [];
    const nameEnd = x.visible ? side + Math.max(0, ...fitted.map((name) => measure(ctx, name))) + gap : side;
    const left = nameEnd + labels.left;
    const place = (axes: PlacedAxis[], plot: Frame): Placement => ({
        plot,
        bounds: { ...plot, left: plot.left - labels.left, right: plot.right + labels.right },
        band,
        axes,
        names: fitted.flatMap((name, i) =>
            name === '' ? [] : [label(ctx, name, plot.left - labels.left - gap, band.center(i) - lh / 2, 'end')],
        ),
    });
    // Each try asks for as many ticks as the last try's widest labels have room for, two at least; d3 can answer
    // two with four, so labels that still touch are hidden once drawn.
    let n = Math.min(
        MAX_TICK_COUNT,
        Math.max(2, Math.floor((frame.right - left) / (fontSize * HORIZONTAL_TICK_SPACING))),
    );
    for (;;) {
        const axes = axesAt(ctx, spec, drawnAxes, n);
        if (!y.visible) return place(axes, { left, top, right: frame.right - labels.right, bottom });
        const [{ lo, hi, ticks, widths }] = axes;
        const plot = {
            left: Math.max(left, frame.left + widths[0] / 2),
            top,
            right: frame.right - Math.max(widths[widths.length - 1] / 2, labels.right),
            bottom,
        };
        const perUnit = (plot.right - plot.left) / (hi - lo);
        const needs = widths.map((width, i) => (i === 0 ? 0 : (width + widths[i - 1]) / 2 + gap));
        if (n <= 2 || ticks.every((t, i) => i === 0 || (t - ticks[i - 1]) * perUnit >= needs[i]))
            return place(axes, plot);
        n = Math.max(2, Math.min(n - 1, Math.floor((plot.right - plot.left) / Math.max(...needs))));
    }
}

// The names below the plot, the first value axis left of it and the second right.
function placeUpright(
    ctx: Context,
    spec: ChartSpec,
    categories: readonly string[],
    frame: Frame,
    labels: LabelRoom,
    drawnAxes: readonly PlotAxis[],
    onTicks: boolean,
): Placement {
    const { lineHeight: lh, gap, fontSize } = ctx;
    const { x } = spec.axes;
    // The end tick labels overhang the plot by half a line, below it only where no names sit. Data labels above
    // the marks take that half line into their own line, and a negative column's labels sit above the names.
    const overhang = drawnAxes.some(({ id }) => spec.axes[id].visible) ? lh / 2 : 0;
    const top = frame.top + Math.max(overhang, labels.above);
    const below = x.visible ? labels.below : Math.max(overhang, labels.below);
    const reserved = titleRoom(ctx, x.title.text);
    const floor = frame.bottom - reserved;
    const estimate = (x.visible ? floor - gap - lh : floor) - below - top;
    const n = Math.min(MAX_TICK_COUNT, Math.max(2, Math.floor(estimate / (fontSize * VERTICAL_TICK_SPACING))));
    const axes = axesAt(ctx, spec, drawnAxes, n);
    const sideRoom = (side: ChartValueAxisId) =>
        axes
            .filter(({ id }) => id === side)
            .reduce((room, { id, widths }) => {
                const { title, visible } = spec.axes[id];
                return room + titleRoom(ctx, title.text) + (visible ? Math.max(...widths) + gap : 0);
            }, 0);
    const left = frame.left + sideRoom('y');
    const right = frame.right - sideRoom('y2');
    // Points on the ticks keep the end data labels inside the plot, and the end names while they stand upright.
    // Turned names reach in from their tick, so they need no inset, unless dropping it would stand them up.
    const bandFor = (names: readonly string[]) => {
        const widest = Math.max(labels.ends, ...names.map((name) => measure(ctx, name)));
        return bandScale(categories.length, left, right, chartReversed(spec), onTicks ? widest / 2 : 0, onTicks);
    };
    let band = bandFor(x.visible ? [categories[0], categories[categories.length - 1]] : []);
    if (onTicks && x.visible && !upright(ctx, categories, band)) {
        const turned = bandFor([]);
        if (!upright(ctx, categories, turned)) band = turned;
    }
    const placed = x.visible ? placeCategoryLabels(ctx, categories, band, frame, reserved) : { labels: [], height: 0 };
    const plot = { left, top, right, bottom: floor - placed.height - below };
    return {
        plot,
        bounds: { ...plot, top: plot.top - labels.above, bottom: plot.bottom + labels.below },
        band,
        axes,
        names: placed.labels.map((name) => ({ ...name, y: name.y + plot.bottom + below + gap })),
    };
}

// The tick labels beside their axis' end of the plot, zero's the last to hide in a crowd.
function tickLabels(
    ctx: Context,
    { id, lo, hi, ticks, texts }: PlacedAxis,
    scale: (value: number) => number,
    plot: Frame,
    horizontal: boolean,
): ChartLabel[] {
    const { lineHeight: lh, gap } = ctx;
    const placed = ticks.map((tick, i) => {
        const at = scale(tick);
        if (horizontal) return label(ctx, texts[i], at, plot.bottom + gap, 'middle');
        return id === 'y'
            ? label(ctx, texts[i], plot.left - gap, at - lh / 2, 'end')
            : label(ctx, texts[i], plot.right + gap, at - lh / 2, 'start');
    });
    const zero = Math.min(hi, Math.max(lo, 0));
    return hideCrowded(ctx, placed, Math.max(0, ticks.indexOf(zero)));
}

// A gridline or the baseline: across the plot at a value axis' pixel.
function rule(
    ctx: Context,
    key: string,
    at: number,
    plot: Frame,
    horizontal: boolean,
    opacity = 100,
): VectorLinearElement & { type: 'line' } {
    const ends = horizontal
        ? [
              { x: at, y: plot.top },
              { x: at, y: plot.bottom },
          ]
        : [
              { x: plot.left, y: at },
              { x: plot.right, y: at },
          ];
    const { axisColor, axisWidth, axisStyle } = ctx.look;
    return line(ctx, key, ends, strokePaint(axisColor, axisWidth, axisStyle), 'sharp', opacity);
}

// An axis beside the plot takes its title turned -90° at the frame's edge, and the one below takes it upright.
function axisTitles(
    ctx: Context,
    spec: ChartSpec,
    axes: readonly PlacedAxis[],
    plot: Frame,
    frame: Frame,
    horizontal: boolean,
): ChartLabel[] {
    const { lineHeight: lh } = ctx;
    const { x, y } = spec.axes;
    const beside = (title: string, left: number) => {
        const text = fit(ctx, title, plot.bottom - plot.top);
        return text === '' ? [] : [label(ctx, text, left, (plot.top + plot.bottom) / 2, 'middle', { rotate: -90 })];
    };
    const sides = horizontal
        ? beside(x.title.text, frame.left)
        : axes.flatMap(({ id }) => beside(spec.axes[id].title.text, id === 'y' ? frame.left : frame.right - lh));
    const below = fit(ctx, horizontal ? y.title.text : x.title.text, plot.right - plot.left);
    if (below === '') return sides;
    return [...sides, label(ctx, below, (plot.left + plot.right) / 2, frame.bottom - lh, 'middle')];
}

// Upright and centered under their bands while they fit; else turned -45° and ellipsized to the room below the plot
// and left of their band, every nth when even turned ones would touch. Its y is from the label row's top.
function placeCategoryLabels(
    ctx: Context,
    names: readonly string[],
    band: Band,
    frame: Frame,
    reserved: number,
): { labels: ChartLabel[]; height: number } {
    const { lineHeight: lh, gap } = ctx;
    if (upright(ctx, names, band)) {
        return {
            labels: names.flatMap((name, i) => (name === '' ? [] : [label(ctx, name, band.center(i), 0, 'middle')])),
            height: gap + lh,
        };
    }
    const every = Math.max(1, Math.ceil(lh / (band.step * SIN45)));
    const maxDrop = (frame.bottom - frame.top - reserved) * LABEL_SHARE;
    const labels: ChartLabel[] = [];
    let drop = 0;
    for (const [i, name] of names.entries()) {
        if (i % every !== 0) continue;
        // Turned about its top end, so it reaches down-left from just right of the band center.
        const x = band.center(i) - (lh * SIN45) / 2;
        const room = Math.min(maxDrop / SIN45 - lh, (x - frame.left) / SIN45);
        const text = fit(ctx, name, room);
        if (text === '') continue;
        labels.push(label(ctx, text, x, 0, 'end', { rotate: ROTATED }));
        drop = Math.max(drop, (measure(ctx, text) + lh) * SIN45);
    }
    return { labels, height: gap + drop };
}

function upright(ctx: Context, names: readonly string[], band: Band): boolean {
    return names.every((name) => measure(ctx, name) <= band.step - ctx.gap / 2);
}
