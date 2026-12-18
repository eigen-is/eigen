// The chart fixture for this workspace's suites: a fixture stores a chart only as a new chart's parts, never as a
// hand-written part, so a change to the parts reaches every suite through one helper.

import { chartSeriesStyle, defaultChartSpec, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { ChartPresetName, ChartSpec, ChartType } from '@workspace/lib/types/chart';

// The sample chart of a type, stored as a new chart's parts.
export function sampleChartParts(type: ChartType, fontFamily?: string) {
    return newChartSpecParts(sampleChartSpec(type, fontFamily));
}

// A row of the Type menu whose series all draw one type.
export type ChartRow = Exclude<ChartPresetName, 'combo'>;

// A new chart of this data, of a row of the Type menu.
export function defaultsOf(row: ChartRow, data: ChartSpec['data']): ChartSpec {
    const defaults = defaultChartSpec(row === 'bar' ? 'column' : row, data);
    return { ...defaults, chart: { ...defaults.chart, orientation: row === 'bar' ? 'horizontal' : 'vertical' } };
}

// The sample of a Type menu row with its category axis's direction stored, Excel's maxMin as true.
export function directedChartParts(row: ChartRow, reversed: boolean | null) {
    const spec = sampleChartSpec(row);
    const { x } = spec.axes;
    return newChartSpecParts({ ...spec, axes: { ...spec.axes, x: { ...x, scale: { ...x.scale, reversed } } } });
}

const DEFAULT_AXES = defaultChartSpec('column', { source: 'inline', categories: [], series: [] }).axes;

// The spec with data labels on the series the ids name.
export function withDataLabels(spec: ChartSpec, ids: string[]): ChartSpec {
    const series = ids.map((id) => [id, { ...chartSeriesStyle(spec, id), labels: { visible: true } }]);
    return { ...spec, series: { ...spec.series, ...Object.fromEntries(series) } };
}

// A spec as a chart part reads back: a pie has no axes, so the axis fields a Type switch would show read as a new
// pie's, its values' format aside, which the values carry.
export function axesOf(spec: ChartSpec): ChartSpec {
    if (spec.chart.type !== 'pie') return spec;
    const { x, y, y2 } = DEFAULT_AXES;
    return { ...spec, axes: { x, y: { ...y, labels: spec.axes.y.labels }, y2 } };
}
