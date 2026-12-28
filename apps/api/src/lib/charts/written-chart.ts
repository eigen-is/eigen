// What a chart writer asks of a ChartSpec before it spells it in its own markup: the value axes to write, the format of
// a series' values, the gap between two groups of bars and the one color of a background.

import { gradientStops } from '@workspace/lib/background';
import { BAR_GROUP_WIDTH, chartSeriesAxis, chartSeriesGroups, chartValueFormat } from '@workspace/lib/charts';
import type { ChartSpec, ChartValueAxisId } from '@workspace/lib/types/chart';
import { CHART_VALUE_AXIS_IDS } from '@workspace/lib/types/chart';
import { parseFill } from '@workspace/lib/vector';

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

// A background as one color, a gradient's middle one.
export function plainBackground(fill: string): { color: string; opacity: number } {
    const background = parseFill(fill);
    return background.type === 'solid'
        ? { color: background.color, opacity: 1 }
        : gradientStops(background.from, background.to, 3)[1];
}
