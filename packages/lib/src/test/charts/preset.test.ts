import { describe, expect, test } from 'bun:test';
import {
    applyChartSpecChange,
    canonicalChartTypes,
    chartGridlinesChange,
    chartPresetChange,
    chartPresetOf,
    chartReversed,
    chartSeriesAxisChange,
    chartSeriesType,
    chartSeriesTypeChange,
    chartStackingChange,
    DEFAULT_CHART_SERIES_STYLE,
    parseChartSpec,
    sampleChartSpec,
} from '../../charts';
import type {
    ChartSpec,
    ChartSpecChange,
    ChartStacking,
    ChartType,
    ChartValueAxisId,
    StoredChartSpec,
} from '../../types/chart';
import { CHART_PRESETS } from '../../types/chart';
import { chart, inlineData, rangeData } from './spec-fixtures';

// The spec a host reads back after it applies the change onto what it stores.
function after(spec: ChartSpec, change: ChartSpecChange): ChartSpec {
    const stored: StoredChartSpec = JSON.parse(JSON.stringify(spec));
    const next = parseChartSpec(JSON.stringify(applyChartSpecChange(stored, change)));
    if (!next) throw new Error('the change made a spec that does not read');
    return next;
}

// A column chart of one series per stored type, s-0 up, null the chart's own.
function typed(
    types: readonly (ChartType | null)[],
    { type = 'column', axes = [] }: { type?: ChartType; axes?: readonly ChartValueAxisId[] } = {},
): ChartSpec {
    const base = chart({ data: inlineData(types.length, 3) });
    const styles = types.map((own, i) => [
        `s-${i}`,
        { ...DEFAULT_CHART_SERIES_STYLE, type: own, yAxis: axes[i] ?? 'y' },
    ]);
    return { ...base, chart: { ...base.chart, type }, series: Object.fromEntries(styles) };
}

const storedTypes = (spec: ChartSpec) => spec.data.series.map(({ id }) => spec.series[id].type);
const drawnTypes = (spec: ChartSpec) => spec.data.series.map(({ id }) => chartSeriesType(spec, id));

function stacked(spec: ChartSpec, column: ChartStacking, area: ChartStacking): ChartSpec {
    return {
        ...spec,
        plots: { ...spec.plots, column: { stacking: column }, area: { stacking: area, fillOpacity: 30 } },
    };
}

// Both value axes pinned from 0 to 5.
function pinned(spec: ChartSpec): ChartSpec {
    const { x, y, y2 } = spec.axes;
    const scale = { ...y.scale, min: 0, max: 5 };
    return { ...spec, axes: { x, y: { ...y, scale }, y2: { ...y2, scale } } };
}

const maxes = (spec: ChartSpec) => [spec.axes.y.scale.max, spec.axes.y2.scale.max];

describe('canonicalChartTypes', () => {
    test.each<[ChartType[], ChartType, (ChartType | null)[]]>([
        [['line', 'column'], 'column', ['line', null]],
        [['line', 'line'], 'line', [null, null]],
        [['line', 'area', 'line'], 'line', [null, 'area', null]],
        [['area', 'line', 'column'], 'column', ['area', 'line', null]],
    ])('%p is a %s chart', (types, type, series) => {
        expect(canonicalChartTypes(types)).toEqual({ type, series });
    });
});

describe('chartPresetOf', () => {
    test('each preset of the sample reads back as itself, the combo two columns and a line on y', () => {
        for (const preset of CHART_PRESETS) expect(chartPresetOf(sampleChartSpec(preset))).toBe(preset);
        const combo = sampleChartSpec('combo');
        expect(combo.chart).toMatchObject({ type: 'column', orientation: 'vertical' });
        expect(storedTypes(combo)).toEqual([null, null, 'line']);
        expect(combo.data.series.map(({ id }) => combo.series[id].yAxis)).toEqual(['y', 'y', 'y']);
    });

    test('a chart is named by what it draws, whatever type it stores, and a series without values has no say', () => {
        expect(chartPresetOf(typed(['line', 'line']))).toBe('line');
        expect(chartPresetOf(typed([null, 'area'], { type: 'line' }))).toBe('combo');
        const range = chart({ data: rangeData });
        const line = { ...DEFAULT_CHART_SERIES_STYLE, type: 'line' as const };
        expect(chartPresetOf({ ...range, series: { ...range.series, 's-2': line } })).toBe('column');
    });
});

describe('chartPresetChange', () => {
    test("every preset but Combo clears the series' types, and each keeps their axes", () => {
        const mixed = typed([null, 'line', 'area'], { axes: ['y', 'y2', 'y'] });
        for (const preset of CHART_PRESETS) {
            const next = after(mixed, chartPresetChange(mixed, preset));
            expect(chartPresetOf(next)).toBe(preset);
            expect(storedTypes(next)).toEqual(preset === 'combo' ? [null, 'line', 'area'] : [null, null, null]);
            expect(next.data.series.map(({ id }) => next.series[id].yAxis)).toEqual(['y', 'y2', 'y']);
        }
    });

    test.each<[number, ChartType[]]>([
        [2, ['column', 'line']],
        [3, ['column', 'column', 'line']],
        [5, ['column', 'column', 'column', 'line', 'line']],
    ])('Combo makes the first half of %d series columns and the rest lines, upright', (count, types) => {
        for (const type of ['column', 'line', 'area', 'pie'] as const) {
            const spec = typed(
                Array.from({ length: count }, () => null),
                { type },
            );
            const turned: ChartSpec = { ...spec, chart: { ...spec.chart, orientation: 'horizontal' } };
            const next = after(turned, chartPresetChange(turned, 'combo'));
            expect(next.chart).toMatchObject({ type: 'column', orientation: 'vertical' });
            expect(drawnTypes(next)).toEqual(types);
        }
    });

    test('Combo splits the drawn series, and a chart with fewer than two, or none, becomes a column chart', () => {
        const [first] = rangeData.series;
        const drawn = [first, { ...first, id: 's-2', values: null }, { ...first, id: 's-3' }, { ...first, id: 's-4' }];
        const range = chart({ data: { ...rangeData, series: drawn } });
        expect(drawnTypes(after(range, chartPresetChange(range, 'combo')))).toEqual([
            'column',
            'column',
            'column',
            'line',
        ]);
        for (const count of [0, 1]) {
            const spec = typed(
                Array.from({ length: count }, () => null),
                { type: 'line' },
            );
            expect(chartPresetOf(after(spec, chartPresetChange(spec, 'combo')))).toBe('column');
        }
    });

    test('stacking carries to a type the chart does not draw yet, and one it draws keeps its own', () => {
        const stackings = (spec: ChartSpec, preset: 'bar' | 'area' | 'combo' | 'line') => {
            const { column, area } = after(spec, chartPresetChange(spec, preset)).plots;
            return [column.stacking, area.stacking];
        };
        const columns = stacked(typed([null, null]), 'percent', 'none');
        expect(stackings(columns, 'area')).toEqual(['percent', 'percent']);
        expect(stackings(columns, 'bar')).toEqual(['percent', 'none']);
        expect(stackings(columns, 'line')).toEqual(['percent', 'none']);
        const areas = stacked(typed([null, null], { type: 'area' }), 'none', 'stacked');
        expect(stackings(areas, 'combo')).toEqual(['stacked', 'stacked']);
        expect(stackings(stacked(typed([null, 'area']), 'none', 'stacked'), 'area')).toEqual(['none', 'stacked']);
    });

    test('a turn keeps the category order the user sees', () => {
        const spec = typed([null, null]);
        const { x } = spec.axes;
        const reversed = { ...spec, axes: { ...spec.axes, x: { ...x, scale: { ...x.scale, reversed: true } } } };
        for (const [start, order] of [
            [spec, false],
            [reversed, true],
        ] as const) {
            const bar = after(start, chartPresetChange(start, 'bar'));
            expect(chartReversed(bar)).toBe(order);
            expect(chartReversed(after(bar, chartPresetChange(bar, 'combo')))).toBe(order);
        }
    });

    test('a pick of the preset the chart already has changes nothing', () => {
        for (const preset of CHART_PRESETS) {
            const spec = sampleChartSpec(preset);
            expect(chartPresetChange(spec, preset)).toEqual([]);
        }
    });
});

describe('a series of its own', () => {
    test('a picked type is written in the one spelling, so a chart left with only lines is a line chart', () => {
        const columns = typed([null, null]);
        const one = after(columns, chartSeriesTypeChange(columns, 's-0', 'line'));
        expect([one.chart.type, ...storedTypes(one)]).toEqual(['column', 'line', null]);
        const both = after(one, chartSeriesTypeChange(one, 's-1', 'line'));
        expect([both.chart.type, ...storedTypes(both)]).toEqual(['line', null, null]);
    });

    test('a picked axis moves the named series alone', () => {
        const spec = typed([null, null, null]);
        const moved = (id: string) => ({ op: 'set' as const, path: ['series', id, 'yAxis'], value: 'y2' });
        expect(chartSeriesAxisChange(spec, ['s-1'], 'y2')).toEqual([moved('s-1')]);
        expect(chartSeriesAxisChange(spec, ['s-0', 's-2'], 'y2')).toEqual([moved('s-0'), moved('s-2')]);
    });

    test('a type that starts to draw takes the stacking drawn already, not the one a switch left behind', () => {
        const areas = pinned(stacked(typed([null, null], { type: 'area' }), 'none', 'percent'));
        const columns = after(areas, chartPresetChange(areas, 'column'));
        const plain = after(columns, chartStackingChange(columns, 'none'));
        expect(plain.plots.area.stacking).toBe('percent');
        const bounded = pinned(plain);
        const mixed = after(bounded, chartSeriesTypeChange(bounded, 's-1', 'area'));
        expect([mixed.plots.column.stacking, mixed.plots.area.stacking]).toEqual(['none', 'none']);
        expect(maxes(mixed)).toEqual([5, 5]);

        const shares = stacked(typed([null, null]), 'percent', 'none');
        expect(after(shares, chartSeriesTypeChange(shares, 's-1', 'area')).plots.area.stacking).toBe('percent');
        // Both draw already, so each keeps its own.
        const both = stacked(typed([null, 'area', null]), 'percent', 'stacked');
        expect(after(both, chartSeriesTypeChange(both, 's-2', 'area')).plots.area.stacking).toBe('stacked');
    });

    test('the stacking is written on every type that stacks in the chart', () => {
        const spec = typed([null, 'area', 'line']);
        const next = after(spec, chartStackingChange(spec, 'stacked'));
        expect([next.plots.column.stacking, next.plots.area.stacking]).toEqual(['stacked', 'stacked']);
        const lone = typed([null, 'line']);
        expect(after(lone, chartStackingChange(lone, 'stacked')).plots.area.stacking).toBe('none');
    });
});

test('gridlines picked as the axis would draw them by itself are automatic again', () => {
    const picks = (spec: ChartSpec, axis: ChartValueAxisId) =>
        [true, false].map(
            (visible) => after(spec, chartGridlinesChange(spec, axis, visible)).axes[axis].gridlines.visible,
        );
    const both = typed([null, 'line'], { axes: ['y', 'y2'] });
    expect(picks(both, 'y')).toEqual([null, false]);
    expect(picks(both, 'y2')).toEqual([true, null]);
    expect(picks(typed([null, null], { axes: ['y2', 'y2'] }), 'y2')).toEqual([null, false]);
});

describe('an axis that switches between raw values and shares drops its bounds', () => {
    test('a stacking change resets the axes the stack is on and leaves the other', () => {
        const spec = pinned(typed([null, 'line'], { axes: ['y2', 'y'] }));
        const percent = after(spec, chartStackingChange(spec, 'percent'));
        expect(maxes(percent)).toEqual([5, null]);
        expect(maxes(after(spec, chartStackingChange(spec, 'stacked')))).toEqual([5, 5]);
    });

    test('the 100% series moved to the other axis resets both', () => {
        const spec = pinned(stacked(typed([null, 'line']), 'percent', 'none'));
        expect(maxes(after(spec, chartSeriesAxisChange(spec, ['s-0'], 'y2')))).toEqual([null, null]);
        expect(maxes(after(spec, chartSeriesAxisChange(spec, ['s-1'], 'y2')))).toEqual([5, 5]);
    });

    test('a type or preset that ends the 100% stack resets its axis', () => {
        const spec = pinned(stacked(typed([null, 'line']), 'percent', 'none'));
        expect(maxes(after(spec, chartSeriesTypeChange(spec, 's-0', 'line')))).toEqual([null, 5]);
        expect(maxes(after(spec, chartPresetChange(spec, 'line')))).toEqual([null, 5]);
    });

    test("a bound a peer set meanwhile goes too, and the peer's other edits stay", () => {
        const spec = typed([null, 'line'], { axes: ['y', 'y2'] });
        const { y, y2 } = spec.axes;
        const newer = {
            ...spec,
            title: { text: 'Peer' },
            axes: {
                ...spec.axes,
                y: { ...y, scale: { ...y.scale, min: 1, max: 100 } },
                y2: { ...y2, scale: { ...y2.scale, max: 100 } },
            },
        };
        const shares = after(newer, chartStackingChange(spec, 'percent'));
        expect([shares.axes.y.scale.min, shares.axes.y.scale.max]).toEqual([null, null]);
        expect([shares.axes.y2.scale.max, shares.title.text]).toEqual([100, 'Peer']);
    });
});

test('a preset clears the series types a pie stores and does not draw', () => {
    const stored = typed([null, 'line'], { type: 'pie' });
    const pie = after(stored, []);
    expect([chartPresetOf(pie), ...drawnTypes(pie)]).toEqual(['pie', 'pie', 'pie']);
    const newer = { ...stored, title: { text: 'Peer' } };
    const column = after(newer, chartPresetChange(pie, 'column'));
    expect([chartPresetOf(column), ...storedTypes(column)]).toEqual(['column', null, null]);
    expect(column.title.text).toBe('Peer');
});
