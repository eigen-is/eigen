// The marks of one layer in a cartesian plot: bars, side by side or stacked, or lines with their markers or filled areas,
// each with the data labels of its values. The plot calls these once its axes are laid out, with the band and scale that
// place a value, and then keeps the data labels that fit.

import type { ChartBlanks, ChartLabel, ChartShape } from '../types/chart';
import { solidFill } from '../vector/fill';
import type { Point } from '../vector/geometry';
import type { Context, Frame } from './context';
import { chartMarkers } from './defaults';
import { label, labelBox } from './labels';
import type { ChartLayer } from './layers';
import type { Band } from './scales';
import type { ShapePaint } from './shapes';
import { areaPaint, ellipse, line, markPaint, rectangle, strokePaint } from './shapes';

// A data label's text and width, measured once before the plot is laid out.
export type ValueText = { value: number; text: string; width: number };

// A data label placed by its mark, with its box and the area of its bar or segment, which ranks it in a crowd.
type ValueLabel = { label: ChartLabel; box: Frame; area: number };

// Where a layer's values land: the category bands, and a value's pixel on the layer's axis.
type LayerPlot = { band: Band; scale: (value: number) => number; blanks: ChartBlanks };

// Markers come apart, since they draw above the lines of every layer.
type LayerMarks = { shapes: ChartShape[]; markers: ChartShape[]; labels: ValueLabel[] };

export function barMarks(
    ctx: Context,
    { series, stacking, values }: ChartLayer,
    texts: (ValueText | null)[][],
    { band, scale, blanks }: LayerPlot,
    slots: readonly number[][],
    horizontal: boolean,
): LayerMarks {
    const { lineHeight: lh, gap } = ctx;
    const stacked = stacking !== 'none';
    const shapes: ChartShape[] = [];
    const labels: ValueLabel[] = [];
    const ups: number[] = [];
    const downs: number[] = [];
    const slot = band.width / slots.length;
    for (const [si, { index, color }] of series.entries()) {
        // An outline straddles its bar's edges, so a bar narrows by its outline to keep its slot, and bars side by
        // side meet outline to outline.
        const paint = markPaint(ctx, color, slot);
        const stroke = paint.strokeWidth;
        const place = slots.findIndex((members) => members.includes(index));
        // A reversed axis turns the band too, so the first series sits where the axis starts.
        const position = band.reversed ? slots.length - 1 - place : place;
        for (const [c, raw] of values[si].entries()) {
            const value = raw ?? (blanks === 'zero' ? 0 : null);
            if (value === null) continue;
            let from = 0;
            if (stacked) {
                from = value >= 0 ? (ups[c] ?? 0) : (downs[c] ?? 0);
                if (value >= 0) ups[c] = from + value;
                else downs[c] = from + value;
            }
            const a = scale(from);
            const b = scale(from + value);
            const offset = band.start(c) + position * slot + stroke / 2;
            const box = horizontal
                ? { x: Math.min(a, b), y: offset, width: Math.abs(b - a), height: slot - stroke }
                : { x: offset, y: Math.min(a, b), width: slot - stroke, height: Math.abs(b - a) };
            shapes.push(rectangle(ctx, `bar:${index}:${c}`, box, paint, 'straight'));
            // A data label sits past the bar's end, on the far side of the axis for a negative bar. A stacked segment
            // centers its label inside, and shows none when the label doesn't fit.
            const text = texts[si][c];
            if (!text || (stacked && (text.width > box.width || lh > box.height))) continue;
            const area = box.width * box.height;
            const middle = { x: box.x + box.width / 2, y: box.y + (box.height - lh) / 2 };
            const negative = text.value < 0;
            if (stacked) {
                labels.push(valueLabel(ctx, text, middle.x, middle.y, 'middle', area));
            } else if (horizontal) {
                const x = negative ? box.x - gap : box.x + box.width + gap;
                labels.push(valueLabel(ctx, text, x, middle.y, negative ? 'end' : 'start', area));
            } else {
                const y = negative ? box.y + box.height + gap : box.y - gap - lh;
                labels.push(valueLabel(ctx, text, middle.x, y, 'middle', area));
            }
        }
    }
    return { shapes, markers: [], labels };
}

// One open line per run of plotted points, as `blanks` breaks them. An area fills each run down to its floor, the layer
// below when stacked, under every edge, and draws no markers or curves.
export function lineMarks(
    ctx: Context,
    { type, series, values, tops }: ChartLayer,
    texts: (ValueText | null)[][],
    { band, scale, blanks }: LayerPlot,
    fillOpacity: number,
): LayerMarks {
    const { lineHeight: lh, gap } = ctx;
    const area = type === 'area';
    const fills: ChartShape[] = [];
    const lines: ChartShape[] = [];
    const markers: ChartShape[] = [];
    const labels: ValueLabel[] = [];
    const diameter = Math.max(8, ctx.fontSize * 0.6);
    const radius = diameter / 2;
    // A marker's outline straddles its edge, so it is held to the radius, as a mark's is.
    const outline = Math.min(ctx.look.seriesStrokeWidth, radius);
    for (const [si, { index, color, lineWidth, style }] of series.entries()) {
        const marker: ShapePaint = {
            fill: solidFill(color),
            strokeColor: color,
            strokeWidth: outline,
            strokeStyle: 'solid',
        };
        const fill = area ? areaPaint(ctx, color) : null;
        const runs: { first: number; points: Point[]; floor: Point[] }[] = [];
        let open = false;
        for (const [c, raw] of (tops ?? values)[si].entries()) {
            const value = raw ?? (blanks === 'zero' ? 0 : null);
            if (value === null) {
                if (blanks === 'gap') open = false;
                continue;
            }
            const point = { x: band.center(c), y: scale(value) };
            const floor = { x: point.x, y: scale(tops && si > 0 ? tops[si - 1][c] : 0) };
            const run = runs[runs.length - 1];
            if (open) {
                run.points.push(point);
                run.floor.push(floor);
            } else runs.push({ first: c, points: [point], floor: [floor] });
            open = true;
            const text = texts[si][c];
            const thickness = Math.abs(floor.y - point.y);
            if (text && !tops) labels.push(valueLabel(ctx, text, point.x, point.y - gap - lh, 'middle', 0));
            else if (text && thickness >= lh) {
                const middle = (point.y + floor.y - lh) / 2;
                labels.push(valueLabel(ctx, text, point.x, middle, 'middle', thickness));
            }
            if (chartMarkers(style) && !area) {
                const box = { x: point.x - radius, y: point.y - radius, width: diameter, height: diameter };
                markers.push(ellipse(ctx, `marker:${index}:${c}`, box, marker));
            }
        }
        for (const run of runs) {
            if (run.points.length < 2) continue;
            if (fill) {
                const around = [...run.points, ...run.floor.reverse(), run.points[0]];
                fills.push(line(ctx, `area:${index}:${run.first}`, around, fill, 'sharp', fillOpacity));
            }
            if (lineWidth === 0) continue;
            const roundness = style.line.smooth && !area ? 'round' : 'sharp';
            const key = `line:${index}:${run.first}`;
            lines.push(line(ctx, key, run.points, strokePaint(color, lineWidth, 'solid'), roundness));
        }
    }
    return { shapes: [...fills, ...lines], markers, labels };
}

function valueLabel(
    ctx: Context,
    { text, width }: ValueText,
    x: number,
    y: number,
    anchor: ChartLabel['anchor'],
    area: number,
): ValueLabel {
    const placed = label(ctx, text, x, y, anchor);
    return { label: placed, box: labelBox(ctx, placed, width), area };
}
