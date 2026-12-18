// The presets a chart is made from and switched to, such as Bar or Combo, and the edits of what its series draw: their
// types, value axes and stacking, and an axis' gridlines. The panel's rows and Insert → Chart call these, so every chart
// spells a mix of types one way. Each edit also fixes what the switch would break: the order of the categories when the chart turns, and the
// bounds of an axis that starts or stops showing shares.

import type {
    ChartPresetName,
    ChartSpec,
    ChartSpecChange,
    ChartSpecOp,
    ChartStacking,
    ChartType,
    ChartValueAxisId,
    StackingChartType,
} from '../types/chart';
import { CHART_VALUE_AXIS_IDS } from '../types/chart';
import { chartSpecChange } from './change';
import {
    automaticChartGridlines,
    chartReversed,
    chartSeriesStyle,
    chartSeriesType,
    DEFAULT_CHART_FONT,
    defaultChartSpec,
    drawnChartSeries,
    drawnChartTypes,
    isHorizontalChart,
    isPercentAxis,
    isStackingChartType,
} from './defaults';

// Insert → Chart's sample, one dataset for every preset since the Type switch keeps the data: the share of a source's
// light per 100 nm bin from 300 to 1000 nm, Planck's law at 5772 K (Sun), 2700 K (bulb) and 10000 K (hot star), each
// source summing to 100, so the bars compare and the peak moves with temperature. A pie draws the Sun. Its labels draw
// in the host's font.
export function sampleChartSpec(preset: ChartPresetName, fontFamily = DEFAULT_CHART_FONT): ChartSpec {
    const categories = ['300–400', '400–500', '500–600', '600–700', '700–800', '800–900', '900–1000'];
    const sources = [
        { name: 'Sun', values: [13.1, 18.3, 18.6, 16.5, 13.7, 11.0, 8.8] },
        { name: 'Bulb (incandescent)', values: [0.3, 2.5, 7.5, 14.3, 20.9, 25.8, 28.7] },
        { name: 'Hot star', values: [32.4, 23.8, 16.2, 11.0, 7.5, 5.3, 3.8] },
    ];
    const defaults = defaultChartSpec('column', {
        source: 'inline',
        categories,
        series: (preset === 'pie' ? sources.slice(0, 1) : sources).map((source, i) => ({
            ...source,
            id: `s-${i + 1}`,
        })),
    });
    const { x, y, y2 } = defaults.axes;
    return withPreset(
        {
            ...defaults,
            chart: { ...defaults.chart, fontFamily },
            title: { text: "Where a star's light goes" },
            axes: {
                x: { ...x, title: { text: 'Wavelength (nm)' } },
                y: { ...y, title: { text: 'Share of light, 300–1000 nm (%)' } },
                y2,
            },
        },
        preset,
    );
}

// The preset a chart reads as, by what its drawn series show.
export function chartPresetOf(spec: ChartSpec): ChartPresetName {
    const [type, ...others] = new Set(drawnChartTypes(spec));
    if (others.length > 0) return 'combo';
    return isHorizontalChart(spec) ? 'bar' : type;
}

// The one spelling of a chart's types: a column chart when any series is a column, else the first series' type, and a
// series in the chart's type stores null. So a chart left with only lines is a line chart, whose next series is a line.
export function canonicalChartTypes(types: readonly ChartType[]): { type: ChartType; series: (ChartType | null)[] } {
    const type = types.includes('column') ? 'column' : types[0];
    return { type, series: types.map((own) => (own === type ? null : own)) };
}

export function chartPresetChange(spec: ChartSpec, preset: ChartPresetName): ChartSpecChange {
    return settledChange(spec, withPreset(spec, preset));
}

export function chartSeriesTypeChange(spec: ChartSpec, id: string, type: ChartType): ChartSpecChange {
    return settledChange(
        spec,
        withSeriesTypes(spec, (other) => (other === id ? type : chartSeriesType(spec, other))),
    );
}

export function chartSeriesAxisChange(spec: ChartSpec, id: string, axis: ChartValueAxisId): ChartSpecChange {
    const series = { ...spec.series, [id]: { ...chartSeriesStyle(spec, id), yAxis: axis } };
    return settledChange(spec, { ...spec, series });
}

export function chartStackingChange(spec: ChartSpec, stacking: ChartStacking): ChartSpecChange {
    const types = drawnChartTypes(spec).filter(isStackingChartType);
    return settledChange(
        spec,
        types.reduce((next, type) => withStacking(next, type, stacking), spec),
    );
}

// A pick equal to the automatic value stores null, so the gridlines still follow the axes the series move to.
export function chartGridlinesChange(spec: ChartSpec, axis: ChartValueAxisId, visible: boolean): ChartSpecChange {
    const value = visible === automaticChartGridlines(spec, axis) ? null : visible;
    return [{ op: 'set', path: ['axes', axis, 'gridlines', 'visible'], value }];
}

// Google's combo: the first half of the drawn series, rounded up, are columns and the rest lines. A chart that already
// mixes types keeps its mix. A type new to the chart takes the stacking of the one it replaces.
function withPreset(spec: ChartSpec, preset: ChartPresetName): ChartSpec {
    const type = preset === 'bar' || preset === 'combo' ? 'column' : preset;
    const orientation = preset === 'bar' ? 'horizontal' : 'vertical';
    const turned: ChartSpec = { ...spec, chart: { ...spec.chart, orientation } };
    if (preset === 'combo' && chartPresetOf(turned) === 'combo') return turned;

    const drawn = drawnChartTypes(spec);
    const stacking = drawn.find(isStackingChartType);
    const carries = stacking && isStackingChartType(type) && !drawn.includes(type);
    const stacked = carries ? withStacking(turned, type, spec.plots[stacking].stacking) : turned;
    const series = Object.fromEntries(
        spec.data.series.map(({ id }) => [id, { ...chartSeriesStyle(spec, id), type: null }]),
    );
    const plain: ChartSpec = { ...stacked, chart: { ...stacked.chart, type }, series };
    const ids = drawnChartSeries(spec).map(({ id }) => id);
    if (preset !== 'combo' || ids.length < 2) return plain;
    const lines = new Set(ids.slice(Math.ceil(ids.length / 2)));
    return withSeriesTypes(plain, (id) => (lines.has(id) ? 'line' : 'column'));
}

function withSeriesTypes(spec: ChartSpec, typeOf: (id: string) => ChartType): ChartSpec {
    const ids = spec.data.series.map(({ id }) => id);
    const types = canonicalChartTypes(ids.map(typeOf));
    const series = ids.map((id, i) => [id, { ...chartSeriesStyle(spec, id), type: types.series[i] }]);
    return { ...spec, chart: { ...spec.chart, type: types.type }, series: Object.fromEntries(series) };
}

function withStacking(spec: ChartSpec, type: StackingChartType, stacking: ChartStacking): ChartSpec {
    return { ...spec, plots: { ...spec.plots, [type]: { ...spec.plots[type], stacking } } };
}

// The change to the next spec. A chart that turns keeps its categories in the order the user sees, and an axis that
// switches between raw values and shares drops its bounds, since a raw max of 100 would read as 10,000%. Those are set
// to null even where this spec has none, as a peer may have set one meanwhile.
function settledChange(spec: ChartSpec, next: ChartSpec): ChartSpecChange {
    const axes = { ...next.axes };
    const horizontal = isHorizontalChart(next);
    if (horizontal !== isHorizontalChart(spec)) {
        const reversed = chartReversed(spec) ? !horizontal : null;
        axes.x = { ...axes.x, scale: { ...axes.x.scale, reversed } };
    }
    const unbounded = CHART_VALUE_AXIS_IDS.filter((id) => isPercentAxis(next, id) !== isPercentAxis(spec, id)).flatMap(
        (id) =>
            ['min', 'max'].map((end): ChartSpecOp => ({ op: 'set', path: ['axes', id, 'scale', end], value: null })),
    );
    return [...chartSpecChange(spec, { ...next, axes }), ...unbounded];
}
