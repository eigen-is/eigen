import { describe, expect, test } from 'bun:test';
import {
    CHART_MAX_SIDE,
    chartColor,
    DEFAULT_CHART_SERIES_STYLE,
    FLAT_CHART_LOOK,
    MAX_CHART_LABEL_LENGTH,
    MAX_CHART_POINTS,
    newChartSpecParts,
    readChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import type { SheetChart } from '@workspace/lib/sheets';
import type {
    CellRangeRef,
    ChartSpec,
    ChartSpecTexts,
    RangeChartData,
    RangeChartSeries,
} from '@workspace/lib/types/chart';
import type { Book } from '../../engine/book/handle';
import {
    inlineChartSpec,
    mapChartRefs,
    readSheetChart,
    renderSheetChartSvg,
    resolveRangeChartData,
} from '../../engine/chart-data';
import type { SheetSpec } from '../book';
import { reader, workbookOf } from '../book';

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

const series = (values: CellRangeRef | null, name: string | CellRangeRef = 'Points'): RangeChartSeries => ({
    id: 's-0',
    name,
    values,
});

// Each series' id is its place.
const data = (categories: CellRangeRef | null, ...list: RangeChartSeries[]): RangeChartData => ({
    source: 'range',
    categories,
    series: list.map((s, i) => ({ ...s, id: `s-${i}` })),
});

const bookOf = (spec: SheetSpec): Book => reader(workbookOf(spec));
const draw = (chart: SheetChart, book: Book) => renderSheetChartSvg(chart.id, chart, readSheetChart(chart, book));

//      A          B           C
// 1    Team       Points      Goals
// 2    Ajax       42          3
// 3    PSV        text        1,000
// 4    (empty)    (empty)     7
const book = bookOf({
    cells: { A1: 'Team', B1: 'Points', C1: 'Goals', A2: 'Ajax', B2: 42, C2: 3, A3: 'PSV', B3: 'text', C3: 1000, C4: 7 },
    looks: [['C3', { fa: '#,##0' }]],
});

describe('resolveRangeChartData', () => {
    test('reads numbers from v, anything else as a gap, labels and names from the display text', () => {
        expect(
            resolveRangeChartData(
                data(
                    ref([1, 3], [0, 0]),
                    series(ref([1, 3], [1, 1]), ref([0, 0], [1, 1])),
                    series(ref([1, 3], [2, 2])),
                ),
                book,
            ),
        ).toEqual({
            categories: ['Ajax', 'PSV', ''],
            series: [
                { id: 's-0', name: 'Points', values: [42, null, null] },
                { id: 's-1', name: 'Points', values: [3, 1000, 7] },
            ],
        });
    });

    test('a label reads the display text of a number, in its format', () => {
        const resolved = resolveRangeChartData(data(ref([2, 2], [2, 2]), series(ref([1, 1], [1, 1]))), book);
        expect(resolved).toMatchObject({ categories: ['1,000'] });
    });

    test('a row ref reads across, and null categories count 1, 2, … to the longest series', () => {
        expect(
            resolveRangeChartData(data(null, series(ref([3, 3], [1, 2])), series(ref([1, 1], [1, 1]))), book),
        ).toEqual({
            categories: ['1', '2'],
            series: [
                { id: 's-0', name: 'Points', values: [null, 7] },
                { id: 's-1', name: 'Points', values: [42] },
            ],
        });
    });

    test('a rich-text label or name reads the text of its runs', () => {
        const rich = (...runs: string[]) => ({ s: runs.map((v) => ({ v, bl: 1 as const })) });
        const resolved = resolveRangeChartData(
            data(ref([0, 0], [0, 0]), series(ref([0, 0], [1, 1]), ref([0, 0], [1, 1]))),
            bookOf({ cells: { A1: rich('Team ', 'A'), B1: rich('Points') } }),
        );
        expect(resolved).toMatchObject({ categories: ['Team A'], series: [{ name: 'Points' }] });
    });

    test('a long label is cut to the label limit', () => {
        const long = bookOf({ cells: { A1: 'x'.repeat(500) } });
        const resolved = resolveRangeChartData(data(ref([0, 0], [0, 0]), series(ref([0, 0], [0, 0]))), long);
        expect(resolved).toMatchObject({ categories: ['x'.repeat(MAX_CHART_LABEL_LENGTH)] });
    });

    // The style is keyed by id, so the series after a deleted one keep theirs.
    test('a series whose values were deleted is left out, and the rest keep their ids', () => {
        const goals = series(ref([1, 3], [2, 2]), ref([0, 0], [2, 2]));
        expect(resolveRangeChartData(data(ref([1, 3], [0, 0]), series(null), goals), book)).toEqual({
            categories: ['Ajax', 'PSV', ''],
            series: [{ id: 's-1', name: 'Goals', values: [3, 1000, 7] }],
        });
    });

    test('a ref spanning rows and columns, no series left or a ref to a missing sheet is a ref error', () => {
        expect(resolveRangeChartData(data(null, series(ref([1, 2], [1, 2]))), book)).toBe('ref');
        expect(resolveRangeChartData(data(ref([1, 2], [0, 1]), series(ref([1, 2], [1, 1]))), book)).toBe('ref');
        expect(resolveRangeChartData(data(null, series(null)), book)).toBe('ref');
        expect(resolveRangeChartData(data(null, series(ref([1, 2], [1, 1], 'gone'))), book)).toBe('ref');
        expect(resolveRangeChartData(data(ref([1, 2], [0, 0], 'gone'), series(ref([1, 2], [1, 1]))), book)).toBe('ref');
        expect(resolveRangeChartData(data(null, series(ref([1, 2], [1, 1]), ref([0, 0], [0, 0], 'gone'))), book)).toBe(
            'ref',
        );
    });

    test('more points than the limit is its own state, before a cell is read', () => {
        const half = Math.floor(MAX_CHART_POINTS / 2);
        const column = (c: number) => ref([0, half], [c, c]);
        expect(resolveRangeChartData(data(null, series(column(0)), series(column(1))), book)).toBe('too-many-points');
        expect(resolveRangeChartData(data(ref([0, MAX_CHART_POINTS], [0, 0]), series(column(0))), book)).toBe(
            'too-many-points',
        );
        const atLimit = data(null, series(ref([0, half - 1], [0, 0])), series(ref([0, half - 1], [1, 1])));
        expect(resolveRangeChartData(atLimit, book)).not.toBeString();
    });
});

describe('renderSheetChartSvg', () => {
    const shares = bookOf({ cells: { A1: 'Ajax', B1: 0.25, A2: 'PSV', B2: 0.5 }, looks: [['B1:B2', { fa: '0%' }]] });
    const chart = (format: string | null): SheetChart => {
        const spec = sampleChartSpec('column');
        return {
            id: 'c1',
            index: 'a0',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            ...newChartSpecParts({
                ...spec,
                axes: { ...spec.axes, y: { ...spec.axes.y, labels: { format } } },
                data: data(ref([0, 1], [0, 0]), series(ref([0, 1], [1, 1]), 'Share')),
            }),
        };
    };

    test('draws the box with the cells’ labels, and ticks in the first value cell’s format', () => {
        const svg = draw(chart(null), shares);
        expect(svg).toStartWith('<svg');
        expect(svg).toContain('width="400" height="300"');
        expect(svg).toContain('>Ajax<');
        expect(svg).toContain('>PSV<');
        expect(svg).toContain('>50%<');
    });

    test('a stored axis format wins over the cells’', () => {
        expect(draw(chart('0.00'), shares)).toContain('>0.50<');
    });

    test("a series' data labels read in the first value cell's format", () => {
        const plain = chart(null);
        const series = { 's-0': { ...DEFAULT_CHART_SERIES_STYLE, labels: { visible: true } } };
        const labelled = { ...plain, specSeries: JSON.stringify(series) };
        const count = (svg: string) => svg.split('>25%<').length - 1;
        expect(count(draw(labelled, shares))).toBe(count(draw(plain, shares)) + 1);
    });

    // Shares in B on the first axis and euros in C on the second, after a deleted series that had the second to itself.
    const twoAxes = (): { cells: Book; combo: SheetChart } => {
        const second = { ...DEFAULT_CHART_SERIES_STYLE, yAxis: 'y2' as const };
        const list = [series(null), series(ref([0, 1], [1, 1])), series(ref([0, 1], [2, 2]))];
        const spec = {
            ...sampleChartSpec('column'),
            series: { 's-0': second, 's-1': DEFAULT_CHART_SERIES_STYLE, 's-2': second },
            data: data(ref([0, 1], [0, 0]), ...list),
        };
        return {
            cells: bookOf({
                cells: { A1: 'Ajax', B1: 0.25, C1: 1000, A2: 'PSV', B2: 0.5, C2: 2000 },
                looks: [
                    ['B1', { fa: '0%' }],
                    ['C1', { fa: '#,##0" euro"' }],
                ],
            }),
            combo: { ...chart(null), ...newChartSpecParts(spec) },
        };
    };

    test("each value axis ticks in the format of its own first drawn series' cells", () => {
        const { cells, combo } = twoAxes();
        const svg = draw(combo, cells);
        expect(svg).toContain('>50%<');
        expect(svg).toContain('>2,000 euro<');
    });

    test('a copy carries the format of each axis it draws', () => {
        const { cells, combo } = twoAxes();
        const axes = readChartSpec(inlineChartSpec(combo, cells) ?? {}).spec?.axes;
        expect([axes?.y.labels.format, axes?.y2.labels.format]).toEqual(['0%', '#,##0" euro"']);
    });

    test("a 100% stack's labels read the cells' format, not the axis' own, which reads shares", () => {
        const cells = bookOf({
            cells: { A1: 'Ajax', B1: 1234, A2: 'PSV', B2: 2345 },
            looks: [['B1', { fa: '#,##0' }]],
        });
        const own = chart('0.0%');
        const { spec } = readChartSpec(own);
        if (!spec) throw new Error('the chart reads');
        const labels = { 's-0': { ...DEFAULT_CHART_SERIES_STYLE, labels: { visible: true } } };
        const plots = { ...spec.plots, column: { stacking: 'percent' as const } };
        const svg = draw({ ...own, ...newChartSpecParts({ ...spec, plots, series: labels }) }, cells);
        expect(svg).toContain('>1,234<');
        expect(svg).not.toContain('>123400.0%<');
    });

    test('cells without a format tick as General, as the grid shows them', () => {
        const plain = bookOf({ cells: { A1: 'Ajax', B1: 0.25, A2: 'PSV', B2: 0.5 } });
        const svg = draw(chart(null), plain);
        expect(svg).toContain('>0<');
        expect(svg).toContain('>0.5<');
        expect(svg).not.toContain('>0.0<');
    });

    test('draws the look the chart stores, a hatch inside a clip of its outline, and flat without one', () => {
        const svg = draw({ ...chart(null), seriesFillStyle: 'cross-hatch', color: '#334455', roughness: 1 }, shares);
        expect(svg).toContain('<clipPath id="');
        expect(svg).toContain('<g clip-path="url(#');
        expect(svg).toContain('fill="#334455"');
        const flat = draw(chart(null), shares);
        expect(flat).not.toContain('<clipPath');
        expect(flat).toContain(`fill="${FLAT_CHART_LOOK.color}"`);
    });

    // The editor shows a series' automatic color by its place in the spec, so the chart must too.
    test('an automatic color is the palette color at the series place in the spec, a deleted one before it kept', () => {
        const spec = sampleChartSpec('column');
        const svg = draw(
            {
                ...chart(null),
                ...newChartSpecParts({
                    ...spec,
                    series: {},
                    data: data(null, series(ref([0, 1], [1, 1])), series(null), series(ref([0, 1], [1, 1]))),
                }),
            },
            shares,
        );
        expect(svg).toContain(`fill="${chartColor(0)}"`);
        expect(svg).toContain(`fill="${chartColor(2)}"`);
        expect(svg).not.toContain(chartColor(1));
    });

    // A peer or a file can store any number; at a trillion px the painter overflows its stack.
    test('a stored side past the max draws at the max', () => {
        const svg = draw({ ...chart(null), width: 9.4e11, height: 9.4e11 }, shares);
        expect(svg).toContain(`width="${CHART_MAX_SIDE}" height="${CHART_MAX_SIDE}"`);
    });
});

describe('inlineChartSpec', () => {
    const sheetChart = (spec: ChartSpec): SheetChart => ({
        id: 'c1',
        index: 'a0',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        ...newChartSpecParts(spec),
    });
    // Every series automatic unless styles names it.
    const rangeChart = (list: RangeChartSeries[], styles: ChartSpec['series'] = {}) =>
        sheetChart({
            ...sampleChartSpec('line'),
            title: { text: 'Scores' },
            series: styles,
            data: data(ref([1, 3], [0, 0]), ...list),
        });
    // The copy's colors by its data's series, null automatic.
    const colorsOf = (copied: ChartSpecTexts | null) => {
        const spec = readChartSpec(copied ?? {}).spec;
        return spec?.data.series.map(({ id }) => spec.series[id].color);
    };

    test('a range chart copies as the same chart with its cells read into inline data', () => {
        const { spec } = readChartSpec(
            inlineChartSpec(rangeChart([series(ref([1, 3], [2, 2]), ref([0, 0], [1, 1]))]), book) ?? {},
        );
        expect(spec).toEqual({
            ...sampleChartSpec('line'),
            title: { text: 'Scores' },
            series: { 's-0': DEFAULT_CHART_SERIES_STYLE },
            data: {
                source: 'inline',
                categories: ['Ajax', 'PSV', ''],
                series: [{ id: 's-0', name: 'Points', values: [3, 1000, 7] }],
            },
        });
    });

    test('an automatic color stays automatic, and one a deleted series before it would shift keeps its color', () => {
        const copied = inlineChartSpec(
            rangeChart([series(ref([1, 3], [1, 1])), series(null), series(ref([1, 3], [2, 2]))]),
            book,
        );
        expect(colorsOf(copied)).toEqual([null, chartColor(2)]);
    });

    test('a deleted first series writes the next one’s automatic color on its style, and an own color stays', () => {
        const red = { ...DEFAULT_CHART_SERIES_STYLE, color: '#ff0000' };
        const copied = inlineChartSpec(
            rangeChart([series(null), series(ref([1, 3], [1, 1])), series(ref([1, 3], [2, 2]))], { 's-2': red }),
            book,
        );
        expect(colorsOf(copied)).toEqual([chartColor(1), '#ff0000']);
        expect(JSON.parse(copied?.specSeries ?? '{}')['s-1']).toEqual({ color: chartColor(1) });
    });

    test('ticks drawn from the source cells keep their format, and a stored format stays', () => {
        const shares = bookOf({ cells: { A1: 'Ajax', B1: 0.25 }, looks: [['B1', { fa: '0%' }]] });
        const spec = sampleChartSpec('column');
        const withFormat = (format: string | null) =>
            sheetChart({
                ...spec,
                axes: { ...spec.axes, y: { ...spec.axes.y, labels: { format } } },
                data: data(ref([0, 0], [0, 0]), series(ref([0, 0], [1, 1]))),
            });
        const formatOf = (copied: ChartSpecTexts | null) => readChartSpec(copied ?? {}).spec?.axes.y.labels.format;
        expect(formatOf(inlineChartSpec(withFormat(null), shares))).toBe('0%');
        expect(formatOf(inlineChartSpec(withFormat('0.00'), shares))).toBe('0.00');
    });

    // The text each part stores, so one that doesn't parse travels as it is, and a key that is no part stays behind.
    test('an inline chart copies its eight parts as stored', () => {
        const pie = sampleChartSpec('pie');
        const kept = { specData: JSON.stringify({ ...pie.data, future: 1 }), specTitle: '{"text":' };
        expect(inlineChartSpec({ ...sheetChart(pie), ...kept, ...{ specFuture: '[1]' } }, book)).toEqual({
            ...newChartSpecParts(pie),
            ...kept,
        });
    });

    test('a chart showing #REF!, too much data or nothing copies nothing', () => {
        expect(inlineChartSpec(rangeChart([series(ref([1, 3], [1, 2]))]), book)).toBeNull();
        expect(inlineChartSpec(rangeChart([series(ref([0, MAX_CHART_POINTS], [1, 1]))]), book)).toBeNull();
        expect(inlineChartSpec({ ...rangeChart([]), specData: '{' }, book)).toBeNull();
    });

    test('a chart whose cells pass the spec’s size limit copies nothing', () => {
        const rows = 1000;
        const cells: Record<string, string | number> = {};
        for (let r = 0; r < rows; r += 1) {
            cells[`A${r + 1}`] = 'x'.repeat(100) + r;
            cells[`B${r + 1}`] = r;
        }
        const long = bookOf({ cells });
        const chart = sheetChart({
            ...sampleChartSpec('column'),
            data: data(ref([0, rows - 1], [0, 0]), series(ref([0, rows - 1], [1, 1]))),
        });
        expect(inlineChartSpec(chart, long)).toBeNull();
    });

    // A newer build's chart: a ref under a series key this build doesn't know, and keys beside it.
    const newer = (): SheetChart => {
        const spec = sampleChartSpec('line');
        const range = data(ref([1, 3], [0, 0]), series(ref([1, 3], [1, 1])));
        return {
            ...sheetChart({ ...spec, data: range }),
            specChart: JSON.stringify({ ...spec.chart, future: 1 }),
            specData: JSON.stringify({
                ...range,
                future: 2,
                series: range.series.map((s) => ({ ...s, x: ref([1, 3], [2, 2]), dash: 'dot' })),
            }),
        };
    };

    test("a ref this build doesn't know is left out of the copy, the other keys kept", () => {
        const texts = inlineChartSpec(newer(), book);
        const copied = { chart: JSON.parse(texts?.specChart ?? '{}'), data: JSON.parse(texts?.specData ?? '{}') };
        expect(copied.chart.future).toBe(1);
        expect(copied.data).toMatchObject({ source: 'inline', future: 2, categories: ['Ajax', 'PSV', ''] });
        expect(copied.data.series).toEqual([{ id: 's-0', name: 'Points', values: [42, null, null], dash: 'dot' }]);
    });

    test("a row op moves a ref this build doesn't know, the other keys kept", () => {
        const down = (ref: CellRangeRef): CellRangeRef => ({ ...ref, row: [ref.row[0] + 2, ref.row[1] + 2] });
        const moved = mapChartRefs(newer(), down);
        expect(JSON.parse(moved.specChart).future).toBe(1);
        const stored = JSON.parse(moved.specData);
        expect(stored.future).toBe(2);
        expect(stored.series[0]).toMatchObject({
            x: ref([3, 5], [2, 2]),
            values: ref([3, 5], [1, 1]),
            dash: 'dot',
        });
    });

    test("a chart this build can't draw still moves its refs", () => {
        const unknown = {
            ...newer(),
            specChart: JSON.stringify({ ...JSON.parse(newer().specChart), type: 'scatter' }),
        };
        const down = (ref: CellRangeRef): CellRangeRef => ({ ...ref, row: [ref.row[0] + 2, ref.row[1] + 2] });
        const moved = mapChartRefs(unknown, down);
        expect(JSON.parse(moved.specChart).type).toBe('scatter');
        expect(JSON.parse(moved.specData).categories).toEqual(ref([3, 5], [0, 0]));
        expect(JSON.parse(moved.specData).series[0].x).toEqual(ref([3, 5], [2, 2]));
    });

    test('a chart nested past the stack, under the data or a series, is left as stored and copies as nothing', () => {
        // A chart holding two of these would pass the spec's size limit, so each place gets its own.
        let deep: unknown = ref([1, 3], [2, 2]);
        for (let i = 0; i < 20_000; i += 1) deep = [deep];
        const down = (ref: CellRangeRef): CellRangeRef => ({ ...ref, row: [ref.row[0] + 2, ref.row[1] + 2] });
        for (const place of ['data', 'series'] as const) {
            const raw = JSON.parse(newer().specData);
            (place === 'data' ? raw : raw.series[0]).deep = deep;
            const chart = { ...newer(), specData: JSON.stringify(raw) };
            expect(mapChartRefs(chart, down)).toBe(chart);
            expect(inlineChartSpec(chart, book)).toBeNull();
        }
    });

    test('a ref with a key of its own moves and keeps the key', () => {
        const raw = JSON.parse(newer().specData);
        raw.series[0].x = { ...ref([1, 3], [2, 2]), unit: 'px' };
        const down = (ref: CellRangeRef): CellRangeRef => ({ ...ref, row: [ref.row[0] + 2, ref.row[1] + 2] });
        const moved = mapChartRefs({ ...newer(), specData: JSON.stringify(raw) }, down);
        expect(JSON.parse(moved.specData).series[0].x).toEqual({ ...ref([3, 5], [2, 2]), unit: 'px' });
    });
});
