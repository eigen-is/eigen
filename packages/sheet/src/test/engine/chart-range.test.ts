import { describe, expect, spyOn, test } from 'bun:test';
import { toA1 } from '@workspace/formula/text';
import { DEFAULT_CHART_SERIES_STYLE, MAX_CHART_POINTS, parseChartSpec } from '@workspace/lib/charts';
import type { CellRangeRef } from '@workspace/lib/types/chart';
import { Sheet } from '../../engine/book/handle';
import type { ChartRange } from '../../engine/chart-range';
import {
    chartRangeData,
    chartRangeOf,
    chartRangeText,
    currentRegion,
    parseChartRangeText,
    suggestChartRange,
    suggestChartSpec,
} from '../../engine/chart-range';
import type { SheetSpec } from '../book';
import { reader, workbookOf } from '../book';

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

// A sheet whose cells are the rows given, from A1.
const grid = (id: string, name: string, rows: (string | number)[][]): SheetSpec => ({
    id,
    name,
    cells: Object.fromEntries(rows.flatMap((row, r) => row.map((value, c) => [toA1(r, c), value]))),
});

//      A        B        C        D
// 1    Month    North    South    East
// 2    Jan      10       20       30
// 3    Feb      11       21       31
// 4    Mar      12       22       32
const table = [
    ['Month', 'North', 'South', 'East'],
    ['Jan', 10, 20, 30],
    ['Feb', 11, 21, 31],
    ['Mar', 12, 22, 32],
];

// Two rows of twelve: the rows are longer than the columns.
const wide = [
    ['Year', ...Array.from({ length: 6 }, (_, i) => `M${i + 1}`)],
    ['Sales', ...Array.from({ length: 6 }, (_, i) => i)],
];

const numbers = [
    [1, 2],
    [3, 4],
    [5, 6],
];

const sheets = [
    { id: 's1', name: 'Sheet1' },
    { id: 's2', name: 'Wide sheet' },
    { id: 's3', name: "Bob's" },
];
const book = reader(
    workbookOf(grid('s1', 'Sheet1', table), grid('s2', 'Wide sheet', wide), grid('s3', "Bob's", numbers)),
);

describe('suggestChartRange', () => {
    test('a text first row names series, a text first column names categories, series run down columns', () => {
        expect(suggestChartRange(ref([0, 3], [0, 3]), book)).toEqual({
            ref: ref([0, 3], [0, 3]),
            seriesInRows: false,
            headerRow: true,
            headerColumn: true,
        });
    });

    test('series run along the rows when the rows are longer', () => {
        expect(suggestChartRange(ref([0, 1], [0, 6], 's2'), book)).toMatchObject({
            seriesInRows: true,
            headerRow: true,
            headerColumn: true,
        });
    });

    test('a block of numbers has no headers', () => {
        expect(suggestChartRange(ref([0, 2], [0, 1], 's3'), book)).toMatchObject({
            seriesInRows: false,
            headerRow: false,
            headerColumn: false,
        });
    });

    test('the corner cell alone does not make a header row', () => {
        // A2:C4: its corner, Jan, is text, the rest of its first row numbers.
        expect(suggestChartRange(ref([1, 3], [0, 2], 's1'), book)).toMatchObject({
            headerRow: false,
            headerColumn: true,
        });
    });
});

describe('chartRangeData', () => {
    const range: ChartRange = { ref: ref([0, 3], [0, 3]), seriesInRows: false, headerRow: true, headerColumn: true };

    test('columns: a series per column named by its header, categories down the first column', () => {
        const data = chartRangeData(range);
        expect(data?.categories).toEqual(ref([1, 3], [0, 0]));
        expect(data?.series.map(({ name, values }) => ({ name, values }))).toEqual([
            { name: ref([0, 0], [1, 1]), values: ref([1, 3], [1, 1]) },
            { name: ref([0, 0], [2, 2]), values: ref([1, 3], [2, 2]) },
            { name: ref([0, 0], [3, 3]), values: ref([1, 3], [3, 3]) },
        ]);
    });

    test('switching rows and columns makes a series per row, named by the first column', () => {
        const data = chartRangeData({ ...range, seriesInRows: true });
        expect(data?.categories).toEqual(ref([0, 0], [1, 3]));
        expect(data?.series.map(({ name, values }) => ({ name, values }))).toEqual([
            { name: ref([1, 1], [0, 0]), values: ref([1, 1], [1, 3]) },
            { name: ref([2, 2], [0, 0]), values: ref([2, 2], [1, 3]) },
            { name: ref([3, 3], [0, 0]), values: ref([3, 3], [1, 3]) },
        ]);
    });

    test('without headers the series are unnamed and the categories counted', () => {
        const data = chartRangeData({ ...range, headerRow: false, headerColumn: false });
        expect(data?.categories).toBeNull();
        expect(data?.series).toHaveLength(4);
        expect(data?.series[0]).toMatchObject({ name: '', values: ref([0, 3], [0, 0]) });
    });

    // A series' style is keyed by its id, so keeping the id keeps the style.
    test("keeps the previous data's series ids by index, and a series past them is new", () => {
        const previous = chartRangeData({ ...range, ref: ref([0, 3], [0, 1]) });
        if (!previous) throw new Error('no data');
        const kept = { ...previous.series[0], id: 's-kept' };
        const data = chartRangeData(range, { ...previous, series: [kept] });
        expect(data?.series[0]).toEqual(kept);
        expect(Object.keys(data?.series[1] ?? {})).toEqual(['id', 'name', 'values']);
        expect(data?.series.map(({ id }) => id.startsWith('s-'))).toEqual([true, true, true]);
        expect(new Set(data?.series.map(({ id }) => id)).size).toBe(3);
    });

    test('a block set up again keeps its series ids by index', () => {
        const before = chartRangeData(range);
        const after = chartRangeData({ ...range, seriesInRows: true }, before ?? undefined);
        expect(after?.series.map(({ id }) => id)).toEqual(before?.series.map(({ id }) => id));
    });

    test('a range with no values or more series than a chart holds has no data', () => {
        expect(chartRangeData({ ...range, ref: ref([0, 0], [0, 3]) })).toBeNull();
        expect(chartRangeData({ ...range, ref: ref([0, 3], [0, 40]) })).toBeNull();
    });
});

describe('chartRangeOf', () => {
    test('reads back the range and setup its data was derived from', () => {
        for (const range of [
            { ref: ref([0, 3], [0, 3]), seriesInRows: false, headerRow: true, headerColumn: true },
            { ref: ref([0, 3], [0, 3]), seriesInRows: true, headerRow: true, headerColumn: false },
            { ref: ref([2, 9], [1, 1]), seriesInRows: false, headerRow: false, headerColumn: false },
        ]) {
            const data = chartRangeData(range);
            if (!data) throw new Error('no data');
            expect(chartRangeOf(data)).toEqual(range);
        }
    });

    test('refs that no block derives have no range', () => {
        const data = chartRangeData({
            ref: ref([0, 3], [0, 3]),
            seriesInRows: false,
            headerRow: true,
            headerColumn: true,
        });
        if (!data) throw new Error('no data');
        expect(chartRangeOf({ ...data, series: [data.series[0], data.series[2]] })).toBeNull();
        expect(chartRangeOf({ ...data, series: [{ ...data.series[0], values: null }] })).toBeNull();
    });
});

describe('the data range as A1 text', () => {
    test('names the sheet only when it is not the chart’s own, quoted when it has to be', () => {
        expect(chartRangeText(ref([0, 3], [0, 3]), sheets, 's1')).toBe('A1:D4');
        expect(chartRangeText(ref([0, 1], [0, 6], 's2'), sheets, 's1')).toBe("'Wide sheet'!A1:G2");
        expect(chartRangeText(ref([1, 1], [1, 1], 's3'), sheets, 's1')).toBe("'Bob''s'!B2");
        expect(chartRangeText(ref([0, 0], [0, 0], 's1'), sheets, 's2')).toBe('Sheet1!A1');
    });

    test('parses to a ref by sheet id, on the chart’s own sheet when unqualified', () => {
        expect(parseChartRangeText(' A1:D4 ', sheets, 's1')).toEqual(ref([0, 3], [0, 3]));
        expect(parseChartRangeText('D4:A1', sheets, 's1')).toEqual(ref([0, 3], [0, 3]));
        expect(parseChartRangeText("'Wide sheet'!A1:G2", sheets, 's1')).toEqual(ref([0, 1], [0, 6], 's2'));
        expect(parseChartRangeText("'Bob''s'!B2", sheets, 's1')).toEqual(ref([1, 1], [1, 1], 's3'));
    });

    // As a formula reads a reference: a name the formula grammar takes bare needs no quotes here either.
    test('reads a bare sheet name as a formula does', () => {
        const named = [...sheets, { id: 's4', name: '数据' }, { id: 's5', name: 'Q1.final' }];
        expect(parseChartRangeText('数据!A1:B2', named, 's1')).toEqual(ref([0, 1], [0, 1], 's4'));
        expect(parseChartRangeText('q1.FINAL!$B$2', named, 's1')).toEqual(ref([1, 1], [1, 1], 's5'));
    });

    test('refuses text that is no range, a missing sheet and a range past the grid', () => {
        expect(parseChartRangeText('', sheets, 's1')).toBeNull();
        expect(parseChartRangeText('North', sheets, 's1')).toBeNull();
        expect(parseChartRangeText('Nowhere!A1:B2', sheets, 's1')).toBeNull();
        expect(parseChartRangeText('A1:A9999999', sheets, 's1')).toBeNull();
    });
});

describe('suggestChartSpec', () => {
    test('a column chart titled after its series, the corner cell naming the horizontal axis', () => {
        const spec = suggestChartSpec(ref([0, 3], [0, 3]), book);
        if (typeof spec === 'string') throw new Error(spec);
        expect(spec).toMatchObject({
            chart: { type: 'column' },
            title: { text: 'North, South and East' },
            axes: { x: { title: { text: 'Month' } } },
        });
        // What is stored must read back.
        expect(parseChartSpec(JSON.stringify(spec))).toEqual(spec);
    });

    test('the series store no color, so they draw in the palette as it is, in Inter', () => {
        const spec = suggestChartSpec(ref([0, 3], [0, 3]), book);
        if (typeof spec === 'string') throw new Error(spec);
        expect(spec.data.series.map(({ id }) => spec.series[id])).toEqual([
            DEFAULT_CHART_SERIES_STYLE,
            DEFAULT_CHART_SERIES_STYLE,
            DEFAULT_CHART_SERIES_STYLE,
        ]);
        expect(spec.chart.fontFamily).toBe('Inter');
    });

    test("starts from the default look, not Insert → Chart's sample, so no sample axis title carries over", () => {
        const spec = suggestChartSpec(ref([0, 3], [0, 3]), book);
        if (typeof spec === 'string') throw new Error(spec);
        expect(spec.axes.y).toEqual({
            kind: 'value',
            title: { text: '' },
            visible: true,
            gridlines: { visible: true },
            labels: { format: null },
            scale: { min: null, max: null, reversed: false, placement: null },
        });
    });

    test('one or two series titles read naturally, unnamed series leave it empty', () => {
        expect(suggestChartSpec(ref([0, 3], [0, 1]), book)).toMatchObject({ title: { text: 'North' } });
        expect(suggestChartSpec(ref([0, 3], [0, 2]), book)).toMatchObject({ title: { text: 'North and South' } });
        expect(suggestChartSpec(ref([0, 2], [0, 1], 's3'), book)).toMatchObject({ title: { text: '' } });
    });

    test('more series than a chart holds is refused', () => {
        const many = reader(workbookOf(grid('w', 'W', [Array.from({ length: 40 }, (_, i) => i)])));
        // One row of 40: the row is longer, so 1 series of 40 points.
        expect(suggestChartSpec(ref([0, 0], [0, 39], 'w'), many)).toMatchObject({ data: { series: [{}] } });
        const square = Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => 1));
        expect(suggestChartSpec(ref([0, 39], [0, 39], 'q'), reader(workbookOf(grid('q', 'Q', square))))).toBe(
            'too-many-series',
        );
    });
});

describe('currentRegion', () => {
    test('a single cell grows to the block of filled cells around it', () => {
        expect(currentRegion(ref([2, 2], [2, 2]), book)).toEqual(ref([0, 3], [0, 3]));
    });

    test('a range is kept as selected', () => {
        expect(currentRegion(ref([1, 2], [1, 2]), book)).toEqual(ref([1, 2], [1, 2]));
    });

    test('an empty cell stays itself', () => {
        expect(currentRegion(ref([8, 8], [8, 8]), book)).toEqual(ref([8, 8], [8, 8]));
    });

    test('an empty cell beside a table stays itself', () => {
        expect(currentRegion(ref([1, 1], [4, 4]), book)).toEqual(ref([1, 1], [4, 4]));
    });

    test('a 10,000-row table stops growing past the values a chart draws, in linear reads', () => {
        const rows = Array.from({ length: 10_000 }, (_, r) => Array.from({ length: 5 }, (_, c) => r * c));
        const tall = reader(workbookOf(grid('t', 'Tall', rows)));
        const values = spyOn(Sheet.prototype, 'value');
        const displays = spyOn(Sheet.prototype, 'display');
        try {
            const region = currentRegion(ref([3, 3], [2, 2], 't'), tall);
            expect(suggestChartSpec(region, tall)).toBe('too-many-points');
            expect(values.mock.calls.length + displays.mock.calls.length).toBeLessThan(4 * MAX_CHART_POINTS);
        } finally {
            values.mockRestore();
            displays.mockRestore();
        }
    });
});
