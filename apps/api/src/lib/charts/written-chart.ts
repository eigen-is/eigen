// What a chart writer asks of a ChartSpec and its look before it spells them in its own markup, such as the value axes to
// write, the format of a series' values, the one color of a background and whether a file draws the look plainer.

import { gradientStops } from '@workspace/lib/background';
import { BAR_GROUP_WIDTH, chartSeriesAxis, chartSeriesGroups, chartValueFormat } from '@workspace/lib/charts';
import type { ChartLook, ChartSpec, ChartValueAxisId } from '@workspace/lib/types/chart';
import { CHART_VALUE_AXIS_IDS } from '@workspace/lib/types/chart';
import { isBordered, isTransparentFill, parseFill } from '@workspace/lib/vector';

// An axis of shares runs from 0 to 1, so it is labeled in this whatever the values' format.
export const PERCENT_AXIS_FORMAT = '0%';

// The widest gap a file may state, in percent of a bar's width.
const MAX_GAP_WIDTH = 500;

// The value axes the series are on, y before y2, or y alone for a chart without series.
export function writtenAxes(spec: ChartSpec): ChartValueAxisId[] {
    const groups = chartSeriesGroups(spec);
    const used = CHART_VALUE_AXIS_IDS.filter((id) => groups.some(({ axis }) => axis === id));
    return used.length > 0 ? used : ['y'];
}

// The format a series' values and their labels are written in. A pie has no value axis to carry y's format, so its
// values do.
export function seriesFormat(spec: ChartSpec, id: string): string | null {
    return chartValueFormat(spec, spec.chart.type === 'pie' ? 'y' : chartSeriesAxis(spec, id));
}

// The gap between categories as a share of one bar's width, so `bars` side by side and the gap make up the category.
// It leaves the bars the share Eigen draws them at.
export function gapWidth(bars: number): number {
    return Math.min(MAX_GAP_WIDTH, Math.round((100 * bars * (1 - BAR_GROUP_WIDTH)) / BAR_GROUP_WIDTH));
}

// The turn and the fade a host draws its chart with, which no file's chart carries.
export type ChartLayer = { angle: number; opacity: number };

// Whether a file draws the look plainer than Eigen does: a sketch, hatch, dash or gradient goes plain, and so does the
// host's layer.
export function chartLookSimplified(look: ChartLook, layer?: ChartLayer): boolean {
    const background = parseFill(look.fill);
    return (
        look.roughness > 0 ||
        look.axisStyle !== 'solid' ||
        (look.strokeStyle !== 'solid' && isBordered(look)) ||
        (look.seriesFillStyle !== 'solid' && look.seriesFillStyle !== 'none') ||
        background.type === 'gradient' ||
        (background.style !== 'solid' && !isTransparentFill(background)) ||
        (layer !== undefined && (layer.angle !== 0 || layer.opacity !== 100))
    );
}

// A background as one color, a gradient's middle one.
export function plainBackground(fill: string): { color: string; opacity: number } {
    const background = parseFill(fill);
    return background.type === 'solid'
        ? { color: background.color, opacity: 1 }
        : gradientStops(background.from, background.to, 3)[1];
}

// A reader's table of names, the other way round. Of two names that read the same, the first is the one written.
export function inverted<K, V>(read: ReadonlyMap<K, V>): Map<V, K> {
    return new Map([...read].reverse().map(([key, value]) => [value, key]));
}
