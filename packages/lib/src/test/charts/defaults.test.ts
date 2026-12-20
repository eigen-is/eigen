import { describe, expect, test } from 'bun:test';
import {
    applyChartSpecChange,
    chartColor,
    chartGridlines,
    chartLegendPosition,
    chartMarkers,
    chartPlacement,
    chartPointColor,
    chartReversed,
    chartSeriesAxis,
    chartSeriesStyle,
    chartSeriesType,
    chartStacking,
    DEFAULT_CHART_SERIES_STYLE,
    INLINE_GRID_MAX_SERIES,
    isHorizontalChart,
    isPercentAxis,
    isStackingChartType,
    isValueAxisDrawn,
    newChartSpecParts,
    parseChartSpec,
    readChartSpec,
    sampleChartSpec,
} from '../../charts';
import { drawnChartSeries } from '../../charts/defaults';
import { EIGEN_ACCENT_COLORS_SHUFFLED } from '../../constants/colors';
import type { CellRangeRef, ChartPlots, ChartSpec, ChartType, ChartValueAxisId } from '../../types/chart';
import { CHART_SPEC_PARTS, CHART_TYPES } from '../../types/chart';
import { isColorToken } from '../../vector/fill';
import { chart, inlineData } from './spec-fixtures';

function turned(type: ChartType, orientation: 'vertical' | 'horizontal'): ChartSpec {
    const spec = sampleChartSpec(type);
    return { ...spec, chart: { ...spec.chart, orientation } };
}

describe('the shape', () => {
    test('a spec is eight parts, each a record', () => {
        const spec = sampleChartSpec('column');
        expect(Object.keys(spec).sort()).toEqual([...CHART_SPEC_PARTS].sort());
        for (const part of Object.values(spec)) expect(typeof part === 'object' && !Array.isArray(part)).toBe(true);
    });
});

describe('sampleChartSpec', () => {
    test('every chart type round-trips through its stored string', () => {
        for (const type of CHART_TYPES) {
            const spec = sampleChartSpec(type);
            expect(spec.chart.type).toBe(type);
            expect(parseChartSpec(JSON.stringify(spec))).toEqual(spec);
        }
    });

    test("the sample: where a star's light goes, three sources over seven 100 nm bins; pie draws the Sun", () => {
        const column = sampleChartSpec('column');
        expect(column.title.text).toBe("Where a star's light goes");
        expect(column.axes.x.title.text).toBe('Wavelength (nm)');
        expect(column.axes.y.title.text).toBe('Share of light, 300–1000 nm (%)');
        expect(chartLegendPosition(column)).toBe('top');
        expect(column.axes.y.gridlines.visible).toBeNull();
        expect(column.axes.x.gridlines.visible).toBe(false);
        expect(column.data).toMatchObject({
            source: 'inline',
            categories: ['300–400', '400–500', '500–600', '600–700', '700–800', '800–900', '900–1000'],
        });
        expect(column.data.series.map((s) => s.name)).toEqual(['Sun', 'Bulb (incandescent)', 'Hot star']);
        expect(column.plots.column.stacking).toBe('none');
        const pie = sampleChartSpec('pie');
        expect(chartLegendPosition(pie)).toBe('none');
        expect(pie.data.series.map((s) => s.name)).toEqual(['Sun']);
    });

    test("each source's shares are positive and sum to 100, so every type and the pie draw them", () => {
        const { data } = sampleChartSpec('column');
        if (data.source !== 'inline') throw new Error(data.source);
        for (const { values } of data.series) {
            expect(values.every((value) => value !== null && value > 0)).toBe(true);
            expect(values.reduce<number>((sum, value) => sum + (value ?? 0), 0)).toBeCloseTo(100, 9);
        }
    });

    test("the sample draws in Google's Inter, or the host's font", () => {
        for (const type of CHART_TYPES) expect(sampleChartSpec(type).chart.fontFamily).toBe('Inter');
        expect(sampleChartSpec('bar', 'Excalifont').chart).toMatchObject({
            type: 'column',
            orientation: 'horizontal',
            fontFamily: 'Excalifont',
        });
    });

    test('a new chart stores a default that depends on its type as null, automatic, never its value', () => {
        for (const type of CHART_TYPES) {
            const parts = newChartSpecParts(sampleChartSpec(type));
            expect(JSON.parse(parts.specLegend)).toEqual({ position: null });
            const axes = JSON.parse(parts.specAxes);
            expect([axes.y.gridlines, axes.y2.gridlines]).toEqual([{ visible: null }, { visible: null }]);
            for (const style of Object.values<{ marker: unknown }>(JSON.parse(parts.specSeries)))
                expect(style.marker).toEqual({ visible: null });
        }
    });
});

describe('palette', () => {
    const palette = EIGEN_ACCENT_COLORS_SHUFFLED.map(({ value }) => value);

    test('series take the shared accent colors in the shuffled order calendars assign, so neighbors stay apart', () => {
        expect(palette.map((_, i) => chartColor(i))).toEqual(palette);
    });

    test('a sample stores no colors, so its series and slices take the palette as it is when drawn', () => {
        for (const type of CHART_TYPES) {
            const spec = sampleChartSpec(type);
            expect(spec.data.series.map((s) => spec.series[s.id].color)).toEqual(spec.data.series.map(() => null));
            expect(spec.points).toEqual({});
        }
    });

    test('the grid’s series never repeat a color, and the one past the palette starts over', () => {
        expect(palette.length).toBeGreaterThanOrEqual(INLINE_GRID_MAX_SERIES);
        expect(new Set(palette).size).toBe(palette.length);
        expect(palette.every(isColorToken)).toBe(true);
        expect(chartColor(palette.length)).toBe(chartColor(0));
    });
});

describe('chartSeriesStyle and chartPointColor', () => {
    test("read a spec's own entries only, so an id an object inherits finds nothing", () => {
        const spec = chart({
            series: { 's-1': { ...DEFAULT_CHART_SERIES_STYLE, color: '#eb6834' } },
            points: { 's-1': { 2: { color: '#2a78d6' } } },
        });
        expect(chartSeriesStyle(spec, 's-1').color).toBe('#eb6834');
        expect(chartSeriesStyle(spec, 'toString')).toEqual(DEFAULT_CHART_SERIES_STYLE);
        expect(chartPointColor(spec, 's-1', 2)).toBe('#2a78d6');
        expect([chartPointColor(spec, 's-1', 0), chartPointColor(spec, 'toString', 0)]).toEqual([null, null]);
    });
});

describe('chartPlacement', () => {
    test("an area's points sit on the ticks and every other type's between them, unless the axis says", () => {
        const spec = sampleChartSpec('area');
        expect(chartPlacement(spec)).toBe('onTicks');
        for (const type of ['column', 'line', 'pie'] as const)
            expect(chartPlacement(sampleChartSpec(type))).toBe('between');
        expect(chartPlacement(sampleChartSpec('bar'))).toBe('between');
        const { x } = spec.axes;
        for (const placement of ['between', 'onTicks'] as const) {
            const axes = { ...spec.axes, x: { ...x, scale: { ...x.scale, placement } } };
            expect(chartPlacement({ ...spec, axes })).toBe(placement);
            expect(chartPlacement({ ...spec, chart: { ...spec.chart, type: 'line' }, axes })).toBe(placement);
        }
    });
});

describe('chartReversed', () => {
    // Excel's sense: true runs the category axis from its far end, false from the origin, null the orientation's way.
    const at = (orientation: 'vertical' | 'horizontal', reversed: boolean | null, type: ChartType = 'column') => {
        const spec = turned(type, orientation);
        const { x } = spec.axes;
        return chartReversed({ ...spec, axes: { ...spec.axes, x: { ...x, scale: { ...x.scale, reversed } } } });
    };

    test("null runs Google's way: a column chart left to right, a bar chart top down", () => {
        expect([at('vertical', null), at('horizontal', null)]).toEqual([false, false]);
    });

    test("a stored direction is Excel's: maxMin runs a column chart right to left and a bar chart top down", () => {
        expect([at('vertical', true), at('vertical', false)]).toEqual([true, false]);
        expect([at('horizontal', true), at('horizontal', false)]).toEqual([false, true]);
    });

    test('a line keeps its direction whatever orientation it is given', () => {
        expect([at('horizontal', null, 'line'), at('horizontal', true, 'line')]).toEqual([false, true]);
    });
});

describe('a default that depends on the type', () => {
    const switched = (stored: ReturnType<typeof readChartSpec>['stored'], type: string) =>
        readChartSpec(newChartSpecParts(parseOrThrow(applyChartSpecChange(stored, [set(['chart', 'type'], type)]))));
    const set = (path: string[], value: unknown) => ({ op: 'set' as const, path, value });
    const parseOrThrow = (stored: object) => {
        const spec = parseChartSpec(JSON.stringify(stored));
        if (!spec) throw new Error('unreadable');
        return spec;
    };

    test('a pie switched to column shows a legend again, and back to pie hides it, unless the user set one', () => {
        const pie = readChartSpec(newChartSpecParts(sampleChartSpec('pie')));
        const column = switched(pie.stored, 'column');
        expect(column.spec && chartLegendPosition(column.spec)).toBe('top');
        const back = switched(column.stored, 'pie');
        expect(back.spec && chartLegendPosition(back.spec)).toBe('none');

        const picked = applyChartSpecChange(pie.stored, [set(['legend', 'position'], 'bottom')]);
        const keeps = switched(switched(picked, 'column').stored, 'pie');
        expect(keeps.spec && chartLegendPosition(keeps.spec)).toBe('bottom');
    });

    test('an Excel bar set upright by the orientation alone is a column chart running left to right', () => {
        const bar = sampleChartSpec('bar');
        const { x } = bar.axes;
        const excel = { ...bar, axes: { ...bar.axes, x: { ...x, scale: { ...x.scale, reversed: false } } } };
        expect(chartReversed(excel)).toBe(true);
        const { stored } = readChartSpec(newChartSpecParts(excel));
        const upright = parseOrThrow(applyChartSpecChange(stored, [set(['chart', 'orientation'], 'vertical')]));
        expect(chartReversed(upright)).toBe(false);
    });

    test('a series draws no markers unless it asks, and keeps a stored choice', () => {
        expect(chartMarkers(DEFAULT_CHART_SERIES_STYLE)).toBe(false);
        expect(chartMarkers({ ...DEFAULT_CHART_SERIES_STYLE, marker: { visible: true } })).toBe(true);
    });
});

describe('each type holds its own plot options', () => {
    test('column and area stack; a line and a pie have no stacking, and read none', () => {
        expect(CHART_TYPES.filter(isStackingChartType)).toEqual(['column', 'area']);
        const spec = sampleChartSpec('column');
        const plots: ChartPlots = { ...spec.plots, column: { stacking: 'percent' } };
        expect(CHART_TYPES.map((type) => chartStacking({ plots }, type))).toEqual(['percent', 'none', 'none', 'none']);
        // @ts-expect-error a pie has no stacking
        const pie: ChartPlots['pie'] = { stacking: 'none' };
        // @ts-expect-error a line has no stacking until stacked lines draw
        const line: ChartPlots['line'] = { stacking: 'none' };
        // @ts-expect-error only an area has a fill opacity
        const column: ChartPlots['column'] = { stacking: 'none', fillOpacity: 30 };
        expect([pie, line, column]).toHaveLength(3);
    });

    test('only a chart of columns alone lies on its side: Bar is a horizontal column', () => {
        const lies = (type: ChartType, orientation: 'vertical' | 'horizontal') =>
            isHorizontalChart(turned(type, orientation));
        expect([lies('column', 'horizontal'), lies('column', 'vertical')]).toEqual([true, false]);
        for (const type of ['line', 'area', 'pie'] as const) expect(lies(type, 'horizontal')).toBe(false);
        expect(isHorizontalChart(combo(['column', 'line'], { orientation: 'horizontal' }))).toBe(false);
    });
});

// A chart of one series per type, s-0 up, over three categories, the chart itself a column chart.
function combo(
    types: readonly ChartType[],
    chartPatch: Partial<ChartSpec['chart']> = {},
    axes: readonly ChartValueAxisId[] = [],
): ChartSpec {
    const base = chart({ data: inlineData(types.length, 3) });
    const styles = types.map((type, i) => [`s-${i}`, { ...DEFAULT_CHART_SERIES_STYLE, type, yAxis: axes[i] ?? 'y' }]);
    return { ...base, chart: { ...base.chart, ...chartPatch }, series: Object.fromEntries(styles) };
}

describe('what the drawn series say', () => {
    test("a series draws in its own type, else the chart's, on its own axis, and a bar chart has y alone", () => {
        const spec = combo(['column', 'line'], {}, ['y', 'y2']);
        expect([chartSeriesType(spec, 's-1'), chartSeriesAxis(spec, 's-1')]).toEqual(['line', 'y2']);
        expect(chartSeriesType(chart({ chart: { ...spec.chart, type: 'area' } }), 's-1')).toBe('area');
        expect(chartSeriesAxis(combo(['column', 'column'], { orientation: 'horizontal' }, ['y', 'y2']), 's-1')).toBe(
            'y',
        );
    });

    test('gridlines are automatic on y, and on y2 only when nothing draws on y; a stored choice stands', () => {
        const shown = (spec: ChartSpec) => [chartGridlines(spec, 'y'), chartGridlines(spec, 'y2')];
        expect(shown(combo(['column', 'line'], {}, ['y', 'y2']))).toEqual([true, false]);
        const right = combo(['column', 'line'], {}, ['y2', 'y2']);
        expect(chartGridlines(right, 'y2')).toBe(true);
        const { y2 } = right.axes;
        const off = { ...right, axes: { ...right.axes, y2: { ...y2, gridlines: { visible: false } } } };
        expect(chartGridlines(off, 'y2')).toBe(false);
    });

    test('a value axis draws while a drawn series is on it, and a bar chart has the first alone', () => {
        const drawn = (spec: ChartSpec) => [isValueAxisDrawn(spec, 'y'), isValueAxisDrawn(spec, 'y2')];
        expect(drawn(combo(['column', 'line'], {}, ['y', 'y2']))).toEqual([true, true]);
        expect(drawn(combo(['column', 'line'], {}, ['y2', 'y2']))).toEqual([false, true]);
        expect(drawn(combo(['column', 'column'], { orientation: 'horizontal' }, ['y', 'y2']))).toEqual([true, false]);
    });

    test('an axis shows shares when a drawn series on it is in a 100% stack', () => {
        const spec = combo(['line', 'column', 'column'], {}, ['y', 'y2', 'y2']);
        const percent = { ...spec, plots: { ...spec.plots, column: { stacking: 'percent' as const } } };
        expect([isPercentAxis(percent, 'y'), isPercentAxis(percent, 'y2')]).toEqual([false, true]);
        expect(isPercentAxis(spec, 'y2')).toBe(false);
    });

    test('points sit on the ticks only when every drawn series is an area', () => {
        expect(chartPlacement(combo(['area', 'area']))).toBe('onTicks');
        expect(chartPlacement(combo(['area', 'line']))).toBe('between');
    });

    test('a range series without values has no say, and a chart without a drawn series answers by its type', () => {
        const values: CellRangeRef = { sheetId: 'sheet-1', row: [1, 4], column: [1, 1] };
        const range = (drawn: (CellRangeRef | null)[]): ChartSpec => ({
            ...combo(['column', 'line'], { orientation: 'horizontal' }, ['y', 'y2']),
            plots: { ...chart().plots, column: { stacking: 'percent' } },
            data: {
                source: 'range',
                categories: null,
                series: drawn.map((ref, i) => ({ id: `s-${i}`, name: 'S', values: ref })),
            },
        });
        expect(drawnChartSeries(range([values, null])).map(({ id }) => id)).toEqual(['s-0']);
        expect(isHorizontalChart(range([values, null]))).toBe(true);
        expect(isHorizontalChart(range([null, values]))).toBe(false);
        expect([isHorizontalChart(range([null, null])), isPercentAxis(range([null, null]), 'y')]).toEqual([true, true]);
        expect(chartGridlines(range([null, null]), 'y2')).toBe(false);
    });
});
