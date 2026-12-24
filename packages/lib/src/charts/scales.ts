// The axes of a column, bar, line or area chart as numbers. A value axis gets its domain from the data on it, its nice
// ends and its ticks; the category axis gets one band per category. The cartesian layout asks for these and turns them
// into pixels, labels and marks. It also holds every value and pinned bound to a size that can be added up.

import type { ChartAxis } from '../types/chart';
import type { Context } from './context';
import { measure } from './labels';
import { nice, tickStep, ticks } from './ticks';

// The most value ticks asked of d3 however long the axis: Google's axes stop at about 20 labels, and the
// box comes from a peer, so its length must not set the work.
export const MAX_TICK_COUNT = 20;
// The share of its category's band that a category's bars fill, side by side or stacked. It is Google's
// bar.groupWidth, the golden ratio.
export const BAR_GROUP_WIDTH = 0.618;
// d3 ticks a step under one by its inverse, which overflows near the smallest double. So a span under this lays out
// as a zero span.
const MIN_SPAN = 1e-300;
// A spread under this share of the largest magnitude, some 50 float steps, is rounding noise.
const FLAT_SHARE = 1e-14;
// Keeps sums and spans finite whatever a cell or a pinned bound holds; nothing plots past it anyway.
const MAX_VALUE = 1e100;
// A line's axis takes in zero when its smallest magnitude is under this share of its largest, so when the spread is
// over a sixth of the largest magnitude. That is Excel's rule, which LibreOffice's ScaleAutomatism mirrors.
const WIDE_SPREAD = 5 / 6;

// A tick's text from its value and the axis's step.
export type ChartTickFormat = (value: number, step: number) => string;

export type ValueAxis = { lo: number; hi: number; ticks: number[]; texts: string[]; widths: number[] };

export type Band = {
    step: number;
    width: number;
    reversed: boolean;
    start: (i: number) => number;
    center: (i: number) => number;
};

export function holdValue(value: number): number {
    return Math.min(MAX_VALUE, Math.max(-MAX_VALUE, value));
}

// The range an axis shows, from the reach of each layer on it. Bars and areas grow from zero, so with one on it the
// axis takes in zero. With lines alone it does when they are flat or spread wide, and otherwise fits the data.
export function valueExtent(reaches: readonly [number, number][], zeroBased: boolean): [number, number] {
    const from = zeroBased ? [0] : [];
    let lo = Math.min(...from, ...reaches.map(([low]) => low));
    let hi = Math.max(...from, ...reaches.map(([, high]) => high));
    if (lo > 0 && lo / hi < WIDE_SPREAD) lo = 0;
    if (hi < 0 && hi / lo < WIDE_SPREAD) hi = 0;
    if (!(hi - lo >= Math.max(MIN_SPAN, FLAT_SHARE * Math.max(-lo, hi)))) {
        lo = Math.min(lo, 0);
        hi = Math.max(hi, 0);
    }
    return hi - lo >= MIN_SPAN ? [lo, hi] : [0, 1];
}

// Nice ends unless min or max pins one; ticks from d3 over the final domain. d3 can hand back half as many again as
// asked, so a count past MAX_TICK_COUNT asks again for fewer, stepping up to the next nice step.
export function valueAxis(
    ctx: Context,
    { min, max }: ChartAxis['scale'],
    [low, high]: [number, number],
    count: number,
    formatTick: ChartTickFormat,
): ValueAxis {
    for (let n = count; ; n--) {
        let [lo, hi] = nice(low, high, n);
        if (min !== null) lo = holdValue(min);
        if (max !== null) hi = holdValue(max);
        if (lo >= hi) {
            const span = high - low;
            if (min !== null) hi = lo + span;
            else lo = hi - span;
        }
        // Pins too close to tick, or past a double's precision at their size, give way to the data's domain.
        if (!(hi - lo >= MIN_SPAN)) [lo, hi] = nice(low, high, n);
        const values = ticks(lo, hi, n);
        if (values.length > MAX_TICK_COUNT && n > 1) continue;
        const step = tickStep(lo, hi, n);
        const texts = values.map((value) => formatTick(value, step));
        return { lo, hi, ticks: values, texts, widths: texts.map((text) => measure(ctx, text)) };
    }
}

// One band per category, tiling `from` to `to` as Office and Google lay out a category axis, the first at `from` unless
// reversed. The end centers keep `edge` in from the ends; `onTicks` puts the points on the ticks between bands instead.
export function bandScale(count: number, from: number, to: number, reversed: boolean, edge = 0, onTicks = false): Band {
    const length = to - from;
    const ticks = onTicks && count > 1;
    let inset = 0;
    if (ticks) inset = Math.min(edge, length / count / 2);
    else if (count > 1 && length / count / 2 < edge) inset = (edge * count - length / 2) / (count - 1);
    const step = (length - 2 * inset) / (ticks ? count - 1 : count);
    const width = step * BAR_GROUP_WIDTH;
    const center = (i: number) => from + inset + ((reversed ? count - 1 - i : i) + (ticks ? 0 : 0.5)) * step;
    return { step, width, reversed, start: (i) => center(i) - width / 2, center };
}
