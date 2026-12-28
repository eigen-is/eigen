// A frame's chart: the object it holds through the core chart reader, from the table the chart keeps its numbers in. Its
// look is the one the core reader reads for every OpenDocument file, at the slide's scale.

import { newChartSpecParts } from '@workspace/lib/charts';
import type { ChartLook } from '@workspace/lib/types/chart';
import type { ChartPartRead, ChartRead } from '../../../charts/file-chart';
import { readChart, readChartLook } from '../../../odf/odf-chart';
import type { DeckWalk } from './package';

// A chart with the look the chart kind stores beside it, or what the reader names one it can't draw as the file does.
type FrameChart = (ChartPartRead & { look: Omit<ChartLook, 'seed'> }) | Extract<ChartRead, { unsupported: unknown }>;

// None when the object is missing or damaged, or costs more work than the read has left. Each frame that shows a chart
// is charged for it.
export function frameChart({ pkg, work, scale }: DeckWalk, href: string | undefined): FrameChart | undefined {
    const chart = pkg.charts.open(href);
    if (!chart || !work.spend(chart.cost)) return undefined;
    const ptPerPx = 1 / scale;
    const read = readChart(chart, { data: 'table', ptPerPx, spaces: work });
    if (!('spec' in read)) return read;
    return {
        parts: newChartSpecParts(read.spec),
        look: readChartLook(chart, ptPerPx),
        simplified: read.simplified,
    };
}
