import { describe, expect, test } from 'bun:test';
import { gradientStops } from '@workspace/lib/background';
import {
    CHART_TITLE_SCALE,
    chartColor,
    chartFontSize,
    DEFAULT_CHART_SERIES_STYLE,
    defaultChartSpec,
    FLAT_CHART_LOOK,
    parseChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import type {
    CellRangeRef,
    ChartData,
    ChartLook,
    ChartSeriesStyle,
    ChartSpec,
    ChartStacking,
    InlineChartSeries,
    RangeChartData,
    RangeChartSeries,
} from '@workspace/lib/types/chart';
import { CHART_STACKINGS } from '@workspace/lib/types/chart';
import { serializeFill, solidFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import type { XmlElement } from '../../lib/core/xml';
import { hasXmlName, xmlAttr, xmlElements, xmlTrimmedText } from '../../lib/core/xml';
import type { DrawingTheme } from '../../lib/ooxml/drawingml';
import { IDENTITY_COLOR_MAP } from '../../lib/ooxml/drawingml';
import { A_NS, C_NS, EMU_PER_PX, parseOoxml, R_NS } from '../../lib/ooxml/ooxml';
import type { ChartHost } from '../../lib/ooxml/ooxml-chart';
import { readChart, readChartPartLook } from '../../lib/ooxml/ooxml-chart';
import {
    chartAxesSimplified,
    chartGraphicXml,
    chartLookSimplified,
    embeddedChartBook,
    writeChart,
} from '../../lib/ooxml/ooxml-chart-writer';
import { seriesIdsByPlace } from '../../scripts/office-audit';
import type { ChartRow } from '../fixtures/chart-parts';
import { axesOf, defaultsOf } from '../fixtures/chart-parts';
import { refsAgainst } from '../fixtures/chart-workbook';

// A ChartSpec written as a c:chartSpace and read back by Eigen's own reader: the same spec, its ranges by the names the
// workbook writes and its numbers inline as literals.

const theme: DrawingTheme = { scheme: new Map(), map: IDENTITY_COLOR_MAP };
const NAMES = new Map([
    ['s1', 'Data'],
    ['s2', "Bob's <sheet>"],
]);
const ranges = (sheetId: string) => NAMES.get(sheetId);
// The sample's box on a page, where one px is EMU_PER_PX.
const FRAME = { width: 600, height: 371, emuPerPx: EMU_PER_PX };
// Inline data names no sheet.
const INLINE = { look: FLAT_CHART_LOOK, frame: FRAME };
const ids = (name: string) => [...NAMES].find(([, written]) => written === name)?.[0];

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

function parsed(spec: unknown): ChartSpec {
    const read = parseChartSpec(JSON.stringify(spec));
    if (!read) throw new Error('the spec does not parse');
    return read;
}

const styled = (color: string | null, more: Partial<ChartSeriesStyle> = {}): ChartSeriesStyle => ({
    ...DEFAULT_CHART_SERIES_STYLE,
    color,
    ...more,
});

// What a test sets over the defaults; chart and axes merge into theirs.
type SpecOver = Partial<Omit<ChartSpec, 'chart' | 'axes' | 'data'>> & {
    chart?: Partial<ChartSpec['chart']>;
    axes?: Partial<ChartSpec['axes']>;
};

// Categories down A2:A4, a series named by B1 over B2:B4 and one named in the spec over Bob's C2:C4.
function rangeSpec(row: ChartRow, over: SpecOver = {}, series: RangeChartSeries[] = RANGE_SERIES): ChartSpec {
    const data: RangeChartData = { source: 'range', categories: ref([1, 3], [0, 0]), series };
    const defaults = defaultsOf(row, data);
    return parsed({
        ...defaults,
        series: RANGE_STYLES,
        ...over,
        chart: { ...defaults.chart, ...over.chart },
        axes: { ...defaults.axes, ...over.axes },
    });
}

const RANGE_SERIES: RangeChartSeries[] = [
    { id: 's-1', name: ref([0, 0], [1, 1]), values: ref([1, 3], [1, 1]) },
    { id: 's-2', name: 'Plan', values: ref([1, 3], [2, 2], 's2') },
];
const RANGE_STYLES: ChartSpec['series'] = { 's-2': styled('#112233') };

const DEFAULT_AXES = defaultChartSpec('column', { source: 'inline', categories: [], series: [] }).axes;
// The category axis's direction over the defaults, Excel's maxMin as true.
const directed = (reversed: boolean | null): SpecOver => {
    const { x } = DEFAULT_AXES;
    return { axes: { x: { ...x, scale: { ...x.scale, reversed } } } };
};
const DEFAULT_PLOTS = defaultChartSpec('column', { source: 'inline', categories: [], series: [] }).plots;
// The stacking of the row's type, which a column or an area has.
const stacked = (row: ChartRow, stacking: ChartStacking): Pick<ChartSpec, 'plots'> => ({
    plots:
        row === 'area'
            ? { ...DEFAULT_PLOTS, area: { ...DEFAULT_PLOTS.area, stacking } }
            : { ...DEFAULT_PLOTS, column: { stacking } },
});

// A cell's text in the workbook a chart embeds.
function cellText(spec: ChartSpec): (r: number, c: number) => string | undefined {
    const sheet = embeddedChartBook(spec)?.sheets()[0];
    if (!sheet) throw new Error('no sheet');
    return (r, c) => {
        const value = sheet.value(r, c);
        return value === null ? undefined : String(value);
    };
}

function root(xml: string): XmlElement {
    const element = parseOoxml(xml);
    if (!element) throw new Error('not XML');
    return element;
}

function read(xml: string, data: Parameters<typeof readChart>[1]['data']): ChartSpec {
    const result = readChart(root(xml), { theme, data, emuPerPx: EMU_PER_PX });
    if (!('spec' in result)) throw new Error(`unsupported: ${JSON.stringify(result.unsupported)}`);
    return seriesIdsByPlace(result.spec);
}

const throughRanges = (spec: ChartSpec, cache?: ChartData) =>
    read(writeChart(spec, { ranges, cache, look: FLAT_CHART_LOOK, frame: FRAME }), { ranges: ids });

// Every element named `local` in the chart namespace, depth first.
function find(element: XmlElement, local: string, ns = C_NS): XmlElement[] {
    const found = hasXmlName(element, ns, local) ? [element] : [];
    return [...found, ...xmlElements(element).flatMap((child) => find(child, local, ns))];
}

const val = (element: XmlElement | undefined, local: string) => {
    const [found] = element ? find(element, local) : [];
    return found && xmlAttr(found, '', 'val');
};

describe('writeChart with range data', () => {
    test.each([
        ['column', 'none'],
        ['column', 'stacked'],
        ['column', 'percent'],
        ['bar', 'none'],
        ['bar', 'stacked'],
        ['bar', 'percent'],
    ] as const)("a %s chart stacked '%s' reads back as itself", (type, stacking) => {
        const spec = rangeSpec(type, stacked(type, stacking));
        expect(throughRanges(spec)).toEqual(spec);
    });

    test('a percent-stacked chart labels its value axis 0%, which reads back as no format', () => {
        const spec = rangeSpec('column', stacked('column', 'percent'));
        const [axis] = find(root(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME })), 'valAx');
        const [numFmt] = find(axis, 'numFmt');
        expect([xmlAttr(numFmt, '', 'formatCode'), xmlAttr(numFmt, '', 'sourceLinked')]).toEqual(['0%', '0']);
        expect(throughRanges(spec).axes.y.labels.format).toBeNull();
    });

    test("a percent-stacked chart's axis stays 0% whatever its format, which an xlsx's cells carry instead", () => {
        const spec = rangeSpec('column', stacked('column', 'percent'));
        const own = { ...spec, axes: { ...spec.axes, y: { ...spec.axes.y, labels: { format: '#,##0' } } } };
        const [axis] = find(root(writeChart(own, { ranges, look: FLAT_CHART_LOOK, frame: FRAME })), 'valAx');
        const [numFmt] = find(axis, 'numFmt');
        expect([xmlAttr(numFmt, '', 'formatCode'), xmlAttr(numFmt, '', 'sourceLinked')]).toEqual(['0%', '0']);
        expect(throughRanges(own).axes.y.labels.format).toBeNull();
    });

    test('a line chart keeps its markers and smooth lines', () => {
        const series = {
            's-1': styled(null, { marker: { visible: true }, line: { smooth: true, widthPx: null } }),
            's-2': styled('#112233'),
        };
        const spec = rangeSpec('line', { series });
        expect(throughRanges(spec)).toEqual(spec);
    });

    test("a pie writes its first series' points as c:dPt fills, an absent one automatic, and reads them back", () => {
        const spec = rangeSpec('pie', { points: { 's-1': { 1: { color: '#abcdef' } } } }, RANGE_SERIES.slice(0, 1));
        const cache: ChartData = {
            categories: ['North', 'South', 'East'],
            series: [{ id: 's-1', name: 'Sales', values: [1, 2, 3] }],
        };
        const xml = writeChart(spec, { ranges, cache, look: FLAT_CHART_LOOK, frame: FRAME });
        expect(throughRanges(spec, cache)).toEqual(axesOf(spec));
        expect(throughRanges(spec, cache).points).toEqual({ 's-1': { 1: { color: '#abcdef' } } });
        // Excel draws the palette's colour for the automatic slices, explicitly.
        const colors = find(root(xml), 'dPt').map((point) => find(point, 'srgbClr', A_NS)[0]);
        expect(colors.map((color) => xmlAttr(color, '', 'val'))).toEqual([
            chartColor(0).slice(1).toUpperCase(),
            'ABCDEF',
            chartColor(2).slice(1).toUpperCase(),
        ]);
    });

    test('titles, legend, blanks and both axes read back, every option off its default', () => {
        const { x, y } = DEFAULT_AXES;
        // A column chart's own legend, on top, is automatic in the file too, so it reads back as null.
        for (const legend of [null, 'bottom', 'left', 'right', 'none'] as const) {
            const spec = rangeSpec('column', {
                title: { text: 'Sales & <costs>' },
                legend: { position: legend },
                chart: { blanks: 'span', fontFamily: 'Source Serif' },
                axes: {
                    ...DEFAULT_AXES,
                    x: { ...x, title: { text: 'Region' }, visible: false, scale: { ...x.scale, reversed: true } },
                    y: {
                        ...y,
                        title: { text: 'Euro' },
                        scale: { ...y.scale, min: -5, max: 12.5 },
                        gridlines: { visible: false },
                        labels: { format: '#,##0.0' },
                        visible: false,
                    },
                },
            });
            expect(throughRanges(spec)).toEqual(spec);
        }
        const reversed = { ...x, scale: { ...x.scale, reversed: true } };
        const zero = rangeSpec('line', { chart: { blanks: 'zero' }, axes: { x: reversed } });
        expect(throughRanges(zero)).toEqual(zero);
    });

    test('a picked colour keeps its alpha, and an automatic one is written as its palette colour', () => {
        const series = [RANGE_SERIES[0], RANGE_SERIES[1], { ...RANGE_SERIES[1], id: 's-3' }];
        const spec = rangeSpec('column', { series: { 's-2': styled('#11223380') } }, series);
        const xml = writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME });
        const back = throughRanges(spec);
        expect(back.data.series.map(({ id }) => back.series[id]?.color)).toEqual([null, '#11223380', null]);
        const fills = find(root(xml), 'ser').map((ser) => xmlAttr(find(ser, 'srgbClr', A_NS)[0], '', 'val'));
        expect(fills).toEqual([chartColor(0), '#112233', chartColor(2)].map((color) => color.slice(1).toUpperCase()));
    });

    // CHARTS.md: c:orientation is the stored direction, null the orientation's own, and the value axis crosses at
    // the end the category axis starts.
    test("the category axis runs as stored, else as Google's, the value axis staying at its start", () => {
        const orientation = (spec: ChartSpec) => {
            const chart = root(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME }));
            return [val(find(chart, 'catAx')[0], 'orientation'), val(find(chart, 'valAx')[0], 'crosses')];
        };
        expect(orientation(rangeSpec('column'))).toEqual(['minMax', 'autoZero']);
        expect(orientation(rangeSpec('bar'))).toEqual(['maxMin', 'max']);
        for (const row of ['column', 'bar'] as const) {
            expect(orientation(rangeSpec(row, directed(true)))).toEqual(['maxMin', 'max']);
            expect(orientation(rangeSpec(row, directed(false)))).toEqual(['minMax', 'autoZero']);
        }
    });

    test("a bar or column chart's direction reads back as stored, its own direction as null", () => {
        for (const [row, own] of [
            ['column', false],
            ['bar', true],
        ] as const) {
            for (const reversed of [true, false, null]) {
                const spec = rangeSpec(row, directed(reversed));
                expect(throughRanges(spec)).toEqual(reversed === own ? rangeSpec(row) : spec);
            }
        }
    });

    test("refs name the workbook's sheets, quoted only where the name needs it, and a sheet it doesn't write is #REF!", () => {
        const xml = writeChart(rangeSpec('column'), { ranges, look: FLAT_CHART_LOOK, frame: FRAME });
        expect(find(root(xml), 'f').map(xmlTrimmedText)).toEqual([
            'Data!$B$1',
            'Data!$A$2:$A$4',
            'Data!$B$2:$B$4',
            'Data!$A$2:$A$4',
            "'Bob''s <sheet>'!$C$2:$C$4",
        ]);
        const lost = read(
            writeChart(rangeSpec('column'), {
                ranges: (id) => (id === 's1' ? 'Data' : undefined),
                look: FLAT_CHART_LOOK,
                frame: FRAME,
            }),
            {
                ranges: ids,
            },
        );
        expect(lost.data.series[1]).toMatchObject({ name: 'Plan', values: null });
    });

    test.each([
        ['Лист1', 'Лист1!$B$1'],
        ['Q1', "'Q1'!$B$1"],
        ['R2D2', "'R2D2'!$B$1"],
    ])('a sheet named %s is written %s', (name, ref) => {
        const xml = writeChart(rangeSpec('column'), { ranges: () => name, look: FLAT_CHART_LOOK, frame: FRAME });
        expect(xmlTrimmedText(find(root(xml), 'f')[0])).toBe(ref);
    });

    test('a series whose values were deleted is written without them, its colour kept', () => {
        const series = [{ ...RANGE_SERIES[0], values: null }, RANGE_SERIES[1]];
        const spec = rangeSpec('column', { series: { ...RANGE_STYLES, 's-1': styled('#445566') } }, series);
        expect(throughRanges(spec)).toEqual(spec);
    });

    test("the caches hold what the cells show, each series' beside its refs", () => {
        const series = { ...RANGE_STYLES, 's-3': styled('#112233') };
        const spec = rangeSpec('column', { series }, [
            RANGE_SERIES[0],
            { ...RANGE_SERIES[1], values: null },
            { ...RANGE_SERIES[1], id: 's-3', name: 'Actual' },
        ]);
        const cache: ChartData = {
            categories: ['North', 'South', 'East'],
            series: [
                { id: 's-1', name: 'Sales', values: [1, null, 3] },
                { id: 's-3', name: 'Actual', values: [4.5, 5, -6e-7] },
            ],
        };
        const inline = read(writeChart(spec, { ranges, cache, look: FLAT_CHART_LOOK, frame: FRAME }), 'cache');
        expect(inline.data).toEqual({
            source: 'inline',
            categories: ['North', 'South', 'East'],
            series: [
                { id: 's-1', name: 'Sales', values: [1, null, 3] },
                { id: 's-2', name: 'Plan', values: [] },
                { id: 's-3', name: 'Actual', values: [4.5, 5, -6e-7] },
            ],
        });
        expect(inline.series).toEqual({ 's-1': DEFAULT_CHART_SERIES_STYLE, ...series });
        expect(throughRanges(spec, cache)).toEqual(spec);
    });

    test('without caches the refs go alone, and the chart still reads back', () => {
        const xml = writeChart(rangeSpec('column'), { ranges, look: FLAT_CHART_LOOK, frame: FRAME });
        expect(find(root(xml), 'numCache')).toEqual([]);
        expect(throughRanges(rangeSpec('column'))).toEqual(rangeSpec('column'));
    });

    test('the same spec writes the same bytes', () => {
        const spec = rangeSpec('pie', {}, RANGE_SERIES.slice(0, 1));
        expect(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME })).toBe(
            writeChart(parsed(spec), { ranges, look: FLAT_CHART_LOOK, frame: FRAME }),
        );
        expect(throughRanges(spec)).toEqual(axesOf(spec));
    });

    test('a pie of several series keeps them all, though it draws only the first', () => {
        const spec = rangeSpec('pie');
        expect(spec.data.series.length).toBeGreaterThan(1);
        expect(throughRanges(spec)).toEqual(axesOf(spec));
    });
});

describe('writeChart with inline data', () => {
    test.each(['column', 'bar', 'line', 'pie', 'area'] as const)("the %s sample's literals read back as it", (type) => {
        const spec = sampleChartSpec(type);
        // Excel draws a blank in an area as zero, so an area's gap reads back as zero.
        const blanks = type === 'area' ? 'zero' : spec.chart.blanks;
        expect(read(writeChart(spec, INLINE), 'cache')).toEqual(axesOf({ ...spec, chart: { ...spec.chart, blanks } }));
    });

    test('gaps, ragged series and no categories read back', () => {
        const spec = parsed(
            defaultChartSpec('line', {
                source: 'inline',
                categories: [],
                series: [
                    { id: 's-1', name: '', values: [1, null, 3, null] },
                    { id: 's-2', name: 'Two', values: [] },
                ],
            }),
        );
        expect(read(writeChart(spec, INLINE), 'cache')).toEqual(spec);
    });

    test('a name and a category keep the spaces they start or end with', () => {
        const spec = parsed(
            defaultChartSpec('column', {
                source: 'inline',
                categories: [' lead', 'trail '],
                series: [{ id: 's-1', name: ' Revenue ', values: [1, 2] }],
            }),
        );
        expect(read(writeChart(spec, INLINE), 'cache')).toEqual(spec);
    });

    test('a literal read through ranges reads as its literals', () => {
        const spec = sampleChartSpec('column');
        expect(read(writeChart(spec, INLINE), { ranges: ids })).toEqual(spec);
    });

    test("a pie keeps its values' format and its type's gridlines, losing only the axis titles it has no axes for", () => {
        const sample = sampleChartSpec('pie');
        const spec = { ...sample, axes: { ...sample.axes, y: { ...sample.axes.y, labels: { format: '0.0' } } } };
        const back = read(writeChart(spec, INLINE), 'cache');
        expect(back).toEqual(axesOf(spec));
        expect(back.axes.y).toMatchObject({ labels: { format: '0.0' }, gridlines: sample.axes.y.gridlines });
    });

    test("the text is the size Eigen draws it in the box, at the file's scale", () => {
        const spec = { ...sampleChartSpec('column'), title: { text: 'Sales' } };
        const at = (frame: typeof FRAME) => {
            const chart = root(writeChart(spec, { look: FLAT_CHART_LOOK, frame }));
            return [...find(chart, 'defRPr', A_NS), ...find(chart, 'rPr', A_NS)].map((run) => xmlAttr(run, '', 'sz'));
        };
        // 0.035 of the 371 px side is 12.985 px, 9.74 pt on a page; the title 1.3 times it.
        const label = Math.round(chartFontSize(600, 371) * 75);
        const title = Math.round(chartFontSize(600, 371) * CHART_TITLE_SCALE * 75);
        expect(new Set(at(FRAME))).toEqual(new Set([String(label), String(title)]));
        // A slide's px is half a page's: 1920 px across 720 pt.
        expect(at({ ...FRAME, emuPerPx: EMU_PER_PX / 2 })).toContain(String(Math.round(label / 2)));
    });

    test("the bars fill Eigen's share of their category, so Office draws them as wide, up to the widest gap Office allows", () => {
        const gapOf = (row: 'column' | 'bar', stacking: ChartStacking, count: number) => {
            const series = Array.from({ length: count }, (_, i) => ({ id: `s-${i + 1}`, name: '', values: [1, 2] }));
            const data = { source: 'inline' as const, categories: ['a', 'b'], series };
            const spec = parsed({ ...defaultsOf(row, data), ...stacked(row, stacking) });
            return val(root(writeChart(spec, INLINE)), 'gapWidth');
        };
        // One bar fills 61.8% of its category when the gap is 61.8% of a bar's width.
        expect(gapOf('column', 'none', 1)).toBe('62');
        expect(gapOf('bar', 'none', 2)).toBe('124');
        expect(gapOf('column', 'stacked', 3)).toBe('62');
        expect(gapOf('column', 'percent', 3)).toBe('62');
        expect(gapOf('column', 'none', 9)).toBe('500');
    });

    test("a chart drawn tiny keeps its text at Office's smallest size, 1 pt", () => {
        const chart = root(
            writeChart(sampleChartSpec('column'), {
                look: FLAT_CHART_LOOK,
                frame: { ...FRAME, emuPerPx: 100 },
            }),
        );
        expect(new Set(find(chart, 'defRPr', A_NS).map((run) => xmlAttr(run, '', 'sz')))).toEqual(new Set(['100']));
    });
});

describe('data labels', () => {
    const LABELLED: [ChartRow, ChartStacking][] = [
        ['column', 'none'],
        ['bar', 'stacked'],
        ['column', 'percent'],
        ['line', 'none'],
    ];
    // Three series, the second labelled, in the values' format.
    const labelled = (row: ChartRow, stacking: ChartStacking, format: string | null = '#,##0') => {
        const spec = parsed(
            defaultsOf(row, {
                source: 'inline',
                categories: ['North', 'South'],
                series: [1, 2, 3].map((n) => ({ id: `s-${n}`, name: `S${n}`, values: [n * 1000, n * 1500] })),
            }),
        );
        return {
            ...spec,
            ...stacked(row, stacking),
            axes: { ...spec.axes, y: { ...spec.axes.y, labels: { format } } },
            series: { ...spec.series, 's-2': styled(null, { labels: { visible: true } }) },
        };
    };
    const seriesOf = (spec: ChartSpec) => find(root(writeChart(spec, INLINE)), 'ser');

    test.each(LABELLED)(
        'a %s chart stacked %s labels one series of three, and reads back as itself',
        (type, stacking) => {
            const spec = labelled(type, stacking);
            // Eigen draws a 100% stack's labels without the axis format, so the file carries none.
            const back = stacking === 'percent' ? labelled(type, stacking, null) : spec;
            expect(read(writeChart(spec, INLINE), 'cache')).toEqual(back);
            expect(read(writeChart(spec, { ...INLINE, workbook: 'rId1' }), 'cache')).toEqual(back);
            expect(seriesOf(spec).map((ser) => find(ser, 'dLbls').length)).toEqual([0, 1, 0]);
        },
    );

    test.each(LABELLED)('a %s chart stacked %s writes its labels where the schema puts them', (type, stacking) => {
        const [, ser] = seriesOf(labelled(type, stacking));
        const names = xmlElements(ser).map((child) => child.local);
        const at = names.indexOf('dLbls');
        expect(names[at - 1]).toBe(type === 'line' ? 'marker' : 'invertIfNegative');
        expect(names[at + 1]).toBe('cat');
        const [labels] = find(ser, 'dLbls');
        expect(xmlElements(labels).map((child) => child.local)).toEqual([
            ...(stacking === 'percent' ? [] : ['numFmt']),
            'dLblPos',
            'showLegendKey',
            'showVal',
            'showCatName',
            'showSerName',
            'showPercent',
            'showBubbleSize',
        ]);
        const position = type === 'line' ? 't' : stacking === 'none' ? 'outEnd' : 'ctr';
        expect([val(labels, 'dLblPos'), val(labels, 'showVal')]).toEqual([position, '1']);
    });

    test("the labels state the values' format only when the spec has one", () => {
        const [, own] = seriesOf(labelled('column', 'none'));
        const [numFmt] = find(own, 'numFmt');
        expect([xmlAttr(numFmt, '', 'formatCode'), xmlAttr(numFmt, '', 'sourceLinked')]).toEqual(['#,##0', '0']);
        const [, general] = seriesOf(labelled('column', 'none', null));
        expect(find(general, 'numFmt')).toEqual([]);
    });

    test("a chart without labels writes no c:dLbls but a pie's own", () => {
        for (const type of ['column', 'bar', 'line'] as const) {
            expect(writeChart(sampleChartSpec(type), INLINE)).not.toContain('dLbls');
        }
        const pie = sampleChartSpec('pie');
        const labelledPie = { ...pie, series: { 's-1': styled(null, { labels: { visible: true } }) } };
        expect(writeChart(labelledPie, INLINE)).toBe(writeChart(pie, INLINE));
    });

    test("a 100% chart's axis is 0% unlinked, and its labels, caches and cells carry no format, as Eigen draws them", () => {
        const spec = labelled('column', 'percent', '0.0%');
        const part = root(writeChart(spec, INLINE));
        const [numFmt] = find(find(part, 'valAx')[0], 'numFmt');
        expect([xmlAttr(numFmt, '', 'formatCode'), xmlAttr(numFmt, '', 'sourceLinked')]).toEqual(['0%', '0']);
        expect(find(find(part, 'dLbls')[0], 'numFmt')).toEqual([]);
        expect(new Set(find(part, 'formatCode').map(xmlTrimmedText))).toEqual(new Set(['General']));
        expect(embeddedChartBook(spec)?.sheets()[0].look(1, 1).fa).toBeUndefined();
    });
});

describe('writeChart with an embedded workbook', () => {
    const EMBEDDED = { ...INLINE, workbook: 'rId1' };
    const inline = (row: ChartRow, categories: string[], series: InlineChartSeries[], format: string | null = null) => {
        const spec = parsed(defaultsOf(row, { source: 'inline', categories, series }));
        return { ...spec, axes: { ...spec.axes, y: { ...spec.axes.y, labels: { format } } } };
    };
    const MANY = Array.from({ length: 30 }, (_, i) => ({ id: `s-${i + 1}`, name: `Series ${i}`, values: [i, -i / 4] }));
    const SPECS: [string, ChartSpec][] = [
        [
            'names and categories that need escaping, a gap and a number as text',
            inline(
                'column',
                ['2025', 'North & <south>', '"quoted"'],
                [
                    { id: 's-1', name: "Bob's <sales> & co", values: [1.5, null, -6e-7] },
                    { id: 's-2', name: '', values: [4, 5, 6] },
                ],
                '#,##0.0',
            ),
        ],
        ['a single category', inline('line', ['Only'], [{ id: 's-1', name: 'One', values: [3] }])],
        [
            'names and categories that start or end with a space',
            inline('column', [' lead', 'trail '], [{ id: 's-1', name: ' Revenue ', values: [1, 2] }]),
        ],
        [
            'an empty series beside a ragged one',
            inline(
                'line',
                ['a', 'b', 'c'],
                [
                    { id: 's-1', name: 'Empty', values: [] },
                    { id: 's-2', name: 'Short', values: [1, 2] },
                ],
            ),
        ],
        ['no categories', inline('column', [], [{ id: 's-1', name: 'Alone', values: [] }])],
        ['thirty series, past column Z', inline('bar', ['x', 'y'], MANY)],
        ['a pie in a format of its own', inline('pie', ['a', 'b'], [{ id: 's-1', name: 'Pie', values: [1, 3] }], '0%')],
    ];

    test.each(SPECS)('%s: every ref names cells of the sheet holding what its cache holds', (_, spec) => {
        const refs = refsAgainst(root(writeChart(spec, EMBEDDED)), cellText(spec));
        expect(refs.length).toBeGreaterThan(0);
        for (const { formula, cache, cells } of refs) expect({ formula, cells }).toEqual({ formula, cells: cache });
    });

    test.each(SPECS)('%s: reads back from the caches as itself', (_, spec) => {
        expect(read(writeChart(spec, EMBEDDED), 'cache')).toEqual(axesOf(spec));
    });

    test("the refs name Office's layout: names along row 1 from B, categories down A, each series down its column", () => {
        const formulas = find(root(writeChart(SPECS[5][1], EMBEDDED)), 'f').map(xmlTrimmedText);
        expect(formulas.slice(0, 3)).toEqual(['Sheet1!$B$1', 'Sheet1!$A$2:$A$3', 'Sheet1!$B$2:$B$3']);
        expect(formulas.slice(-3)).toEqual(['Sheet1!$AE$1', 'Sheet1!$A$2:$A$3', 'Sheet1!$AE$2:$AE$3']);
    });

    test('a control character is dropped from a label in the cache and in the cell alike', () => {
        const made = inline('column', [], [{ id: 's-1', name: '', values: [1] }]);
        // Set after the parse, which already drops them: a spec built in code keeps them.
        const spec = {
            ...made,
            data: {
                source: 'inline' as const,
                categories: ['ct\u0001l'],
                series: [{ id: 's-1', name: 'na\u0002me', values: [1] }],
            },
        };
        const text = cellText(spec);
        expect([text(0, 1), text(1, 0), text(1, 1)]).toEqual(['name', 'ctl', '1']);
        for (const { formula, cache, cells } of refsAgainst(root(writeChart(spec, EMBEDDED)), text)) {
            expect({ formula, cells }).toEqual({ formula, cells: cache });
        }
    });

    test('the values keep their format in the cells, and the part names its workbook after its text, never to refresh', () => {
        const [, spec] = SPECS[0];
        const sheet = embeddedChartBook(spec)?.sheets()[0];
        expect([sheet?.value(1, 1), sheet?.look(1, 1).fa]).toEqual([1.5, '#,##0.0']);
        const chart = root(writeChart(spec, EMBEDDED));
        const tail = xmlElements(chart).slice(-2);
        expect(tail.map((element) => element.local)).toEqual(['txPr', 'externalData']);
        expect([xmlAttr(tail[1], R_NS, 'id'), val(tail[1], 'autoUpdate')]).toEqual(['rId1', '0']);
    });

    test('range data names its own cells and embeds no workbook', () => {
        const spec = rangeSpec('column');
        expect(embeddedChartBook(spec)).toBeUndefined();
        const xml = writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME, workbook: 'rId1' });
        expect(xml).toBe(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME }));
    });
});

describe('a combo', () => {
    const FOUR: InlineChartSeries[] = [1, 2, 3, 4].map((n) => ({
        id: `s-${n}`,
        name: `S${n}`,
        values: [n, n * 2, n * 3],
    }));
    // A chart of one series per style, its values inline.
    const combo = (styles: Partial<ChartSeriesStyle>[], over: SpecOver = {}): ChartSpec => {
        const data = { source: 'inline' as const, categories: ['a', 'b', 'c'], series: FOUR.slice(0, styles.length) };
        const defaults = defaultChartSpec('column', data);
        return parsed({
            ...defaults,
            series: Object.fromEntries(styles.map((style, i) => [`s-${i + 1}`, styled(null, style)])),
            ...over,
            chart: { ...defaults.chart, ...over.chart },
            axes: { ...defaults.axes, ...over.axes },
        });
    };
    const LINE = { type: 'line' } as const;
    const AREA = { type: 'area' } as const;
    const RIGHT = { yAxis: 'y2' } as const;
    const HIDDEN = { line: { smooth: false, widthPx: 0 } } as const;
    const { x, y, y2 } = DEFAULT_AXES;
    const REVERSED = { axes: { x: { ...x, scale: { ...x.scale, reversed: true } } } };
    const plots = (column: ChartStacking, area: ChartStacking = 'none') => ({
        plots: { ...DEFAULT_PLOTS, column: { stacking: column }, area: { stacking: area, fillOpacity: 30 } },
    });
    const part = (spec: ChartSpec, look = FLAT_CHART_LOOK) => root(writeChart(spec, { look, frame: FRAME }));
    const through = (spec: ChartSpec, look = FLAT_CHART_LOOK) =>
        read(writeChart(spec, { look, frame: FRAME, workbook: 'rId1' }), 'cache');
    const groupsOf = (chart: XmlElement) =>
        xmlElements(find(chart, 'plotArea')[0])
            .filter(({ local }) => local.endsWith('Chart'))
            .map((group) => [
                group.local,
                ...find(group, 'order').map((order) => Number(xmlAttr(order, '', 'val'))),
                find(group, 'axId')
                    .map((id) => xmlAttr(id, '', 'val'))
                    .join(),
            ]);

    const EACH_AXIS: SpecOver = {
        axes: {
            x: { ...x, title: { text: 'Month' } },
            y: {
                ...y,
                title: { text: 'Sales' },
                gridlines: { visible: false },
                labels: { format: '#,##0' },
                scale: { ...y.scale, min: 0, max: 12 },
            },
            y2: {
                ...y2,
                title: { text: 'Share' },
                visible: false,
                gridlines: { visible: true },
                labels: { format: '0.0%' },
                scale: { ...y2.scale, min: -1, max: 20 },
            },
        },
    };
    // A part keeps its categories on its series, so a chart without any has none.
    const EMPTY = { data: { source: 'inline' as const, categories: [], series: [] } };
    const MARKED = { marker: { visible: true }, line: { smooth: true, widthPx: 5 } };
    test.each<[string, ChartSpec]>([
        ['columns and a line on y2', combo([{}, {}, { ...LINE, ...RIGHT }])],
        ['a line on y before columns on y2', combo([LINE, RIGHT, RIGHT])],
        ['stacked columns and a line', combo([{}, {}, LINE], plots('stacked'))],
        ['100% columns and a raw line', combo([{}, {}, LINE], plots('percent'))],
        ['columns on both axes', combo([{}, RIGHT, {}])],
        ['lines on two axes', combo([{}, RIGHT], { chart: { type: 'line' } })],
        ['an area and a line', combo([{}, LINE], { chart: { type: 'area' } })],
        ['areas on two axes, a blank a zero', combo([{}, RIGHT], { chart: { type: 'area', blanks: 'zero' } })],
        ['every type, the area on y2', combo([LINE, {}, { ...AREA, ...RIGHT }, {}], plots('stacked', 'percent'))],
        ['a reversed column chart', combo([{}, {}], REVERSED)],
        ['a reversed combo on two axes', combo([{}, { ...LINE, ...RIGHT }], REVERSED)],
        [
            'a title, format, bounds and gridlines of its own on each axis',
            combo([{}, { ...LINE, ...RIGHT }], EACH_AXIS),
        ],
        [
            'a labelled, marked, smooth line of another width',
            combo([{}, LINE, { ...LINE, ...MARKED, labels: { visible: true } }]),
        ],
        [
            'a hidden line in a color of its own beside a drawn one',
            combo([{}, LINE, { ...LINE, ...HIDDEN, color: '#123456' }]),
        ],
        ['hidden lines alone beside columns', combo([{}, { ...LINE, ...HIDDEN, marker: { visible: true } }])],
        ['a 100% column chart without series', combo([], { ...plots('percent'), ...EMPTY })],
        [
            'a 100% area chart without series',
            combo([], { chart: { type: 'area', blanks: 'zero' }, ...plots('none', 'percent'), ...EMPTY }),
        ],
        [
            'points on the ticks',
            combo([{}, RIGHT], {
                chart: { type: 'line' },
                axes: { x: { ...x, scale: { ...x.scale, placement: 'onTicks' } } },
            }),
        ],
    ])('%s reads back as itself', (_, spec) => {
        expect(through(spec)).toEqual(spec);
    });

    test('a combo over ranges reads back, a series without values on its own axis too', () => {
        const series = { 's-1': styled(null), 's-2': styled(null, { ...LINE, ...RIGHT }) };
        for (const values of [RANGE_SERIES[1].values, null]) {
            const spec = rangeSpec('column', { series }, [RANGE_SERIES[0], { ...RANGE_SERIES[1], values }]);
            expect(throughRanges(spec)).toEqual(spec);
        }
    });

    test('series all on y2 stand on the right in the file and come back on y', () => {
        const spec = combo([RIGHT, { ...LINE, ...RIGHT }], { axes: { y2: { ...y2, title: { text: 'Right' } } } });
        const back = combo([{}, LINE], { axes: { y: { ...y, title: { text: 'Right' } } } });
        expect(through(spec)).toEqual(back);
        const [axis, ...others] = find(part(spec), 'valAx');
        expect([others.length, val(axis, 'axPos'), val(axis, 'crosses')]).toEqual([0, 'r', 'max']);
    });

    test('a bar chart keeps no series on y2, which it draws on y', () => {
        const spec = combo([{}, RIGHT], { chart: { orientation: 'horizontal' } });
        expect(through(spec)).toEqual({ ...spec, series: { 's-1': styled(null), 's-2': styled(null) } });
    });

    test('one group per type and axis: areas, columns, lines, each series at its place in the chart', () => {
        const spec = combo([LINE, RIGHT, AREA, {}]);
        expect(groupsOf(part(spec))).toEqual([
            ['areaChart', 2, '1,2'],
            ['barChart', 3, '1,2'],
            ['barChart', 1, '3,4'],
            ['lineChart', 0, '1,2'],
        ]);
    });

    test('the second category axis is hidden and untitled and runs as the first, and y2 crosses at the far end', () => {
        const axes = { x: { ...x, title: { text: 'Month' } } };
        const reversed = { ...axes.x, scale: { ...x.scale, reversed: true } };
        const axesOf = (over: SpecOver) => {
            const chart = part(combo([{}, { ...LINE, ...RIGHT }], over));
            return {
                categories: find(chart, 'catAx').map((axis) => [
                    val(axis, 'axId'),
                    val(axis, 'orientation'),
                    val(axis, 'delete'),
                    find(axis, 'title').length,
                    val(axis, 'crossAx'),
                ]),
                values: find(chart, 'valAx').map((axis) => [
                    val(axis, 'axId'),
                    val(axis, 'axPos'),
                    val(axis, 'crosses'),
                    val(axis, 'crossAx'),
                ]),
            };
        };
        expect(axesOf({ axes })).toEqual({
            categories: [
                ['1', 'minMax', '0', 1, '2'],
                ['3', 'minMax', '1', 0, '4'],
            ],
            values: [
                ['2', 'l', 'autoZero', '1'],
                ['4', 'r', 'max', '3'],
            ],
        });
        expect(axesOf({ axes: { x: reversed } })).toEqual({
            categories: [
                ['1', 'maxMin', '0', 1, '2'],
                ['3', 'maxMin', '1', 0, '4'],
            ],
            values: [
                ['2', 'l', 'max', '1'],
                ['4', 'r', 'autoZero', '3'],
            ],
        });
    });

    test('a hidden value axis is written without labels, not deleted, so Excel keeps its series on its own scale', () => {
        const hidden = { visible: false };
        const chart = part(
            combo([{}, { ...LINE, ...RIGHT }], { axes: { y: { ...y, ...hidden }, y2: { ...y2, ...hidden } } }),
        );
        expect(find(chart, 'valAx').map((axis) => [val(axis, 'delete'), val(axis, 'tickLblPos')])).toEqual([
            ['0', 'none'],
            ['0', 'none'],
        ]);
    });

    test("a bar group's gap counts its own columns", () => {
        const gaps = find(part(combo([{}, {}, RIGHT, LINE])), 'gapWidth').map((gap) => xmlAttr(gap, '', 'val'));
        expect(gaps).toEqual(['124', '62']);
    });

    test("each series' cache, label and cell carry its own axis' format, and none on an axis of shares", () => {
        const labels = { visible: true };
        const formats = (stacking: ChartStacking) => {
            const spec = combo([{ labels }, { ...LINE, labels }, { ...LINE, ...RIGHT, labels }], {
                ...EACH_AXIS,
                ...plots(stacking),
            });
            const series = find(part(spec), 'ser');
            const sheet = embeddedChartBook(spec)?.sheets()[0];
            return series.map((ser, i) => [
                find(ser, 'formatCode').map(xmlTrimmedText).join(),
                find(ser, 'numFmt')
                    .map((format) => xmlAttr(format, '', 'formatCode'))
                    .join(),
                sheet?.look(1, i + 1).fa,
            ]);
        };
        expect(formats('none')).toEqual([
            ['#,##0', '#,##0', '#,##0'],
            ['#,##0', '#,##0', '#,##0'],
            ['0.0%', '0.0%', '0.0%'],
        ]);
        expect(formats('percent')).toEqual([
            ['General', '', undefined],
            ['General', '', undefined],
            ['0.0%', '0.0%', '0.0%'],
        ]);
    });

    test('columns on both axes and series all on y2 count as simplified, a line on y2 not', () => {
        expect(chartAxesSimplified(combo([{}, RIGHT]))).toBe(true);
        expect(chartAxesSimplified(combo([RIGHT, { ...LINE, ...RIGHT }]))).toBe(true);
        expect(chartAxesSimplified(combo([{}, { ...LINE, ...RIGHT }]))).toBe(false);
        expect(chartAxesSimplified(combo([RIGHT], { chart: { orientation: 'horizontal' } }))).toBe(false);
        expect(chartAxesSimplified(sampleChartSpec('pie'))).toBe(false);
        expect(chartAxesSimplified(combo([]))).toBe(false);
    });

    test("the look reads back its first drawn line's width, and columns' own when every line is hidden", () => {
        const look = { ...FLAT_CHART_LOOK, seriesStrokeWidth: 3 };
        const widthOf = (spec: ChartSpec) =>
            readChartPartLook(part(spec, look), { theme, emuPerPx: EMU_PER_PX, host: 'xlsx' }).seriesStrokeWidth;
        expect(widthOf(combo([{}, { ...LINE, ...HIDDEN }, LINE]))).toBe(3);
        expect(widthOf(combo([{}, { ...LINE, ...HIDDEN }]))).toBe(3);
    });
});

describe('the look', () => {
    const LOOK: ChartLook = {
        ...FLAT_CHART_LOOK,
        fill: solidFill('#fafaf0'),
        strokeColor: '#99887780',
        strokeWidth: 4,
        corners: 'curved',
        color: '#112233',
        axisColor: '#44556680',
        axisWidth: 3,
        seriesStrokeWidth: 2.5,
    };
    const { seed: _, ...READ } = LOOK;
    const area = (stacking: ChartStacking = 'none'): ChartSpec => ({
        ...sampleChartSpec('area'),
        plots: {
            ...sampleChartSpec('area').plots,
            area: { stacking, fillOpacity: 30 },
        },
    });
    const write = (spec: ChartSpec, look: ChartLook, emuPerPx = EMU_PER_PX) =>
        root(writeChart(spec, { look, frame: { ...FRAME, emuPerPx } }));
    const lookOf = (spec: ChartSpec, look: ChartLook, emuPerPx = EMU_PER_PX) =>
        readChartPartLook(write(spec, look, emuPerPx), { theme, emuPerPx, host: 'xlsx' });
    // The c:spPr that is the chart space's own child, the chart area's.
    const chartArea = (chart: XmlElement) => xmlElements(chart).find((element) => hasXmlName(element, C_NS, 'spPr'));
    const widthOf = (line: XmlElement | undefined) => line && xmlAttr(line, '', 'w');
    const emu = (px: number) => String(Math.round(px * EMU_PER_PX));

    test.each(['column', 'bar', 'line', 'area'] as const)(
        'a %s chart reads back its whole look but its seed, at any scale',
        (type) => {
            for (const emuPerPx of [EMU_PER_PX, 6350])
                expect(lookOf(sampleChartSpec(type), LOOK, emuPerPx)).toEqual(READ);
        },
    );

    test("an area's fill is its colour at the fill opacity, its line unfilled at the series width; an unfilled one is its line", () => {
        for (const stacking of CHART_STACKINGS) {
            const ser = find(write(area(stacking), LOOK), 'ser');
            expect(ser).toHaveLength(3);
            for (const [i, one] of ser.entries()) {
                const [shape] = find(one, 'spPr');
                const [fill] = find(shape, 'solidFill', A_NS);
                const [color] = find(fill, 'srgbClr', A_NS);
                expect(xmlAttr(color, '', 'val')).toBe(chartColor(i).slice(1).toUpperCase());
                expect(xmlAttr(find(color, 'alpha', A_NS)[0], '', 'val')).toBe('30000');
                const [line] = find(shape, 'ln', A_NS);
                expect([widthOf(line), find(line, 'noFill', A_NS).length]).toEqual([emu(2.5), 1]);
            }
        }
        const opaque = { ...area(), plots: { ...area().plots, area: { stacking: 'none', fillOpacity: 100 } } } as const;
        expect(find(write(opaque, LOOK), 'ser').flatMap((ser) => find(ser, 'alpha', A_NS))).toEqual([]);
        const unfilled = write(area(), { ...LOOK, seriesFillStyle: 'none' });
        const [shape] = find(find(unfilled, 'ser')[0], 'spPr');
        expect(xmlElements(shape).map((element) => element.local)).toEqual(['noFill', 'ln']);
        expect(find(find(shape, 'ln', A_NS)[0], 'srgbClr', A_NS)).toHaveLength(1);
        expect(lookOf(area(), { ...LOOK, seriesFillStyle: 'none' })).toEqual({ ...READ, seriesFillStyle: 'none' });
    });

    test("the border is the chart area's line, none when it is transparent, and keeps its width either way", () => {
        const [line] = find(chartArea(write(sampleChartSpec('column'), LOOK)) ?? root('<x/>'), 'ln', A_NS);
        expect(widthOf(line)).toBe(emu(4));
        expect(find(line ?? root('<x/>'), 'srgbClr', A_NS).map((color) => xmlAttr(color, '', 'val'))).toEqual([
            '998877',
        ]);
        const off = { ...LOOK, strokeColor: TRANSPARENT_COLOR };
        const [none] = find(chartArea(write(sampleChartSpec('column'), off)) ?? root('<x/>'), 'ln', A_NS);
        expect(none && find(none, 'noFill', A_NS)).toHaveLength(1);
        expect(lookOf(sampleChartSpec('column'), off)).toMatchObject({
            strokeColor: TRANSPARENT_COLOR,
            strokeWidth: 4,
        });
    });

    test('a border with a colour but no width draws no line, and reads back its width', () => {
        const thin = { ...LOOK, strokeWidth: 0 };
        const [line] = find(chartArea(write(sampleChartSpec('column'), thin)) ?? root('<x/>'), 'ln', A_NS);
        expect(line && [widthOf(line), find(line, 'noFill', A_NS).length]).toEqual(['0', 1]);
        expect(lookOf(sampleChartSpec('column'), thin)).toMatchObject({
            strokeColor: TRANSPARENT_COLOR,
            strokeWidth: 0,
        });
    });

    test('c:roundedCorners is always written, 1 for any corners but straight', () => {
        const corners = (look: ChartLook) => val(write(sampleChartSpec('column'), look), 'roundedCorners');
        expect(corners({ ...LOOK, corners: 'straight' })).toBe('0');
        expect(corners({ ...LOOK, corners: 'curved' })).toBe('1');
        expect(corners({ ...LOOK, corners: 'round' })).toBe('1');
        for (const corners of ['straight', 'curved'] as const)
            expect(lookOf(sampleChartSpec('column'), { ...LOOK, corners }).corners).toBe(corners);
        expect(lookOf(sampleChartSpec('column'), { ...LOOK, corners: 'round' }).corners).toBe('curved');
    });

    test('the axes and gridlines draw in the axis colour and width, a line series and its markers at the series width', () => {
        const sample = sampleChartSpec('line');
        const marked = styled(null, { marker: { visible: true } });
        const spec = { ...sample, series: Object.fromEntries(sample.data.series.map(({ id }) => [id, marked])) };
        const chart = write(spec, LOOK);
        expect(find(chart, 'marker').flatMap((marker) => find(marker, 'ln', A_NS))).not.toHaveLength(0);
        const lines = (local: string) =>
            find(chart, local).flatMap((owner) => find(owner, 'ln', A_NS).map((line) => widthOf(line)));
        expect(lines('catAx')).toEqual([emu(3)]);
        expect(lines('majorGridlines')).toEqual([emu(3)]);
        expect(new Set(lines('ser'))).toEqual(new Set([emu(2.5)]));
        for (const ser of find(chart, 'ser')) {
            const rounded = find(ser, 'ln', A_NS).filter((line) => xmlAttr(line, '', 'cap') === 'rnd');
            expect(rounded.map((line) => find(line, 'round', A_NS).length)).toEqual([1]);
        }
        expect(
            find(chart, 'catAx')
                .flatMap((axis) => find(axis, 'srgbClr', A_NS))
                .map((c) => xmlAttr(c, '', 'val')),
        ).toEqual(['445566']);
    });

    test('axes and gridlines of no width draw no line, and read back their width', () => {
        const chart = write(sampleChartSpec('column'), { ...LOOK, axisWidth: 0 });
        for (const owner of [...find(chart, 'catAx'), ...find(chart, 'majorGridlines')]) {
            const [line] = find(owner, 'ln', A_NS);
            expect(line && [widthOf(line), find(line, 'noFill', A_NS).length]).toEqual(['0', 1]);
        }
        expect(lookOf(sampleChartSpec('column'), { ...LOOK, axisWidth: 0 }).axisWidth).toBe(0);
    });

    test('series lines, markers and outlines of no width draw no line, and keep their width', () => {
        const line = sampleChartSpec('line');
        const marked = styled(null, { marker: { visible: true } });
        const markers = { ...line, series: Object.fromEntries(line.data.series.map(({ id }) => [id, marked])) };
        const thin = { ...LOOK, seriesStrokeWidth: 0 };
        for (const [spec, look] of [
            [markers, thin],
            [sampleChartSpec('column'), { ...thin, seriesFillStyle: 'hachure' }],
            [sampleChartSpec('pie'), { ...thin, seriesFillStyle: 'none' }],
        ] as const) {
            const lines = find(write(spec, look), 'ser').flatMap((ser) => find(ser, 'ln', A_NS));
            expect(lines.length).toBeGreaterThan(0);
            for (const drawn of lines)
                expect([widthOf(drawn), find(drawn, 'solidFill', A_NS).length]).toEqual(['0', 0]);
        }
    });

    test('a bar or slice is filled with no outline; a hatched one keeps an outline in its colour; both keep the series width', () => {
        const shapes = (type: 'column' | 'pie', look: ChartLook) =>
            find(write(sampleChartSpec(type), look), 'ser').flatMap((ser) => find(ser, 'spPr'));
        for (const type of ['column', 'pie'] as const) {
            for (const shape of shapes(type, LOOK)) {
                const [line] = find(shape, 'ln', A_NS);
                expect(widthOf(line)).toBe(emu(2.5));
                expect(line && find(line, 'noFill', A_NS)).toHaveLength(1);
            }
            for (const shape of shapes(type, { ...LOOK, seriesFillStyle: 'hachure' })) {
                expect(find(shape, 'solidFill', A_NS)).toHaveLength(2);
            }
        }
    });

    test('an unfilled series is its outline in its colour at the series width, its slices too, and reads back as itself', () => {
        const look = { ...LOOK, seriesFillStyle: 'none' as const };
        for (const type of ['column', 'bar', 'pie'] as const) {
            const spec = sampleChartSpec(type);
            const chart = write(spec, look);
            const shapes = find(chart, 'ser').flatMap((ser) => find(ser, 'spPr'));
            expect(shapes.length).toBeGreaterThan(0);
            for (const shape of shapes) {
                const [fill, line] = xmlElements(shape);
                expect(fill && hasXmlName(fill, A_NS, 'noFill')).toBe(true);
                expect(line && [widthOf(line), find(line, 'solidFill', A_NS).length]).toEqual([emu(2.5), 1]);
            }
            expect(lookOf(spec, look)).toMatchObject({ seriesFillStyle: 'none', seriesStrokeWidth: 2.5 });
            const colored = { ...spec, series: { [spec.data.series[0].id]: styled('#123456') } };
            expect(read(writeChart(colored, { look, frame: FRAME }), 'cache')).toEqual(axesOf(parsed(colored)));
        }
    });

    test('a pie has no axes, so its axis colour and width read flat', () => {
        const { axisColor, axisWidth } = FLAT_CHART_LOOK;
        expect(lookOf(sampleChartSpec('pie'), LOOK)).toEqual({
            ...READ,
            axisColor,
            axisWidth,
        });
    });

    test('no background and no label colour read back as themselves', () => {
        const look = { ...LOOK, fill: FLAT_CHART_LOOK.fill, color: 'transparent' };
        expect(lookOf(sampleChartSpec('column'), look)).toMatchObject({
            fill: FLAT_CHART_LOOK.fill,
            color: 'transparent',
        });
    });

    test('a gradient background is written as its middle colour', () => {
        const fill = serializeFill({ type: 'gradient', from: '#000000', to: '#ffffff', angle: 0, style: 'solid' });
        const [, middle] = gradientStops('#000000', '#ffffff', 3);
        expect(lookOf(sampleChartSpec('column'), { ...LOOK, fill }).fill).toBe(solidFill(middle.color));
    });

    test('a sketch, a hatched series, a dashed axis or border, a hatched or gradient background count as simplified', () => {
        const hatched = serializeFill({ type: 'solid', color: '#fafaf0', style: 'hachure' });
        const gradient = serializeFill({ type: 'gradient', from: '#000000', to: '#ffffff', angle: 0, style: 'solid' });
        const simplified: Partial<ChartLook>[] = [
            { roughness: 1 },
            { seriesFillStyle: 'cross-hatch' },
            { axisStyle: 'dashed' },
            { strokeStyle: 'dotted' },
            { fill: hatched },
            { fill: gradient },
        ];
        for (const over of simplified) expect([over, chartLookSimplified({ ...LOOK, ...over })]).toEqual([over, true]);
        const plain: Partial<ChartLook>[] = [
            {},
            { seriesFillStyle: 'none' },
            { strokeStyle: 'dashed', strokeColor: TRANSPARENT_COLOR },
            { fill: serializeFill({ type: 'solid', color: TRANSPARENT_COLOR, style: 'cross-hatch' }) },
        ];
        for (const over of plain) expect([over, chartLookSimplified({ ...LOOK, ...over })]).toEqual([over, false]);
        expect(chartLookSimplified(LOOK, { angle: 30, opacity: 100 })).toBe(true);
    });
});

describe('an area chart', () => {
    const areaSpec = (over: SpecOver = {}) => rangeSpec('area', { ...over, chart: { blanks: 'zero', ...over.chart } });

    test.each(CHART_STACKINGS)(
        "an area stacked '%s' reads back as itself, its grouping standard when it stacks none",
        (stacking) => {
            const spec = areaSpec(stacked('area', stacking));
            expect(throughRanges(spec)).toEqual(spec);
            const [group] = find(root(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME })), 'areaChart');
            expect(val(group, 'grouping')).toBe(
                { none: 'standard', stacked: 'stacked', percent: 'percentStacked' }[stacking],
            );
        },
    );

    test('its fill opacity and every blanks setting read back, but a gap reads back as zero, as Excel draws it', () => {
        const opacity = areaSpec({ plots: { ...areaSpec().plots, area: { stacking: 'stacked', fillOpacity: 55 } } });
        expect(throughRanges(opacity)).toEqual(opacity);
        const span = areaSpec({ chart: { blanks: 'span' } });
        expect(throughRanges(span)).toEqual(span);
        const gap = areaSpec({ chart: { blanks: 'gap' } });
        expect(throughRanges(gap)).toEqual({ ...gap, chart: { ...gap.chart, blanks: 'zero' } });
    });

    test("an unfilled area writes no fill, so its fill opacity reads back as the default, not its line's alpha", () => {
        const unfilled = { ...FLAT_CHART_LOOK, seriesFillStyle: 'none' } as const;
        for (const fillOpacity of [30, 55]) {
            const spec = areaSpec({ plots: { ...areaSpec().plots, area: { stacking: 'none', fillOpacity } } });
            const back = read(writeChart(spec, { ranges, look: unfilled, frame: FRAME }), { ranges: ids });
            expect(back.plots.area.fillOpacity).toBe(30);
        }
    });

    test("c:crossBetween states where the points sit, midCat for an area's own, and reads back as the spec says", () => {
        const crossing = (spec: ChartSpec) =>
            val(root(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME })), 'crossBetween');
        const placed = (type: ChartRow, placement: 'between' | 'onTicks' | null) => {
            const spec = type === 'area' ? areaSpec() : rangeSpec(type);
            const { x } = spec.axes;
            return parsed({ ...spec, axes: { ...spec.axes, x: { ...x, scale: { ...x.scale, placement } } } });
        };
        for (const [type, placement, written] of [
            ['area', null, 'midCat'],
            ['area', 'between', 'between'],
            ['column', null, 'between'],
            ['line', null, 'between'],
            ['line', 'onTicks', 'midCat'],
            ['bar', 'onTicks', 'midCat'],
        ] as const) {
            const spec = placed(type, placement);
            expect([type, placement, crossing(spec)]).toEqual([type, placement, written]);
            expect(throughRanges(spec)).toEqual(spec);
        }
    });

    test('a labelled area states no position, which Excel holds to the center, and reads back', () => {
        const spec = areaSpec({ series: { ...RANGE_STYLES, 's-1': styled(null, { labels: { visible: true } }) } });
        expect(throughRanges(spec)).toEqual(spec);
        const xml = root(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME }));
        expect(find(xml, 'dLbls')).toHaveLength(1);
        expect(find(xml, 'dLblPos')).toHaveLength(0);
    });

    test('an area series writes no marker and no smooth line, which the schema has no place for', () => {
        const spec = areaSpec({
            series: { 's-1': styled(null, { marker: { visible: true }, line: { smooth: true, widthPx: null } }) },
        });
        const xml = root(writeChart(spec, { ranges, look: FLAT_CHART_LOOK, frame: FRAME }));
        expect([find(xml, 'marker').length, find(xml, 'smooth').length]).toEqual([0, 0]);
        expect(xmlElements(find(xml, 'ser')[0]).map((element) => element.local)).toEqual([
            'idx',
            'order',
            'tx',
            'spPr',
            'cat',
            'val',
        ]);
    });
});

describe('readChartPartLook', () => {
    // Office's default theme: black text on white.
    const office: DrawingTheme = {
        scheme: new Map([
            ['dk1', '#000000'],
            ['lt1', '#ffffff'],
        ]),
        map: IDENTITY_COLOR_MAP,
    };
    // tx1 at a 75% tint, in linear light.
    const AUTOMATIC_LINE = '#8c8c8c';
    const part = (plot: string, shape = '') =>
        root(
            `<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}"><c:chart><c:plotArea>${plot}</c:plotArea></c:chart>${shape}</c:chartSpace>`,
        );
    const AXES = '<c:barChart/><c:catAx/><c:valAx/>';
    const look = (chart: XmlElement, host: ChartHost = 'xlsx', emuPerPx = EMU_PER_PX) =>
        readChartPartLook(chart, { theme: office, emuPerPx, host });

    test("a part that states nothing reads as Office draws it: labels in the theme's tx1, curved corners, a pie's axes flat", () => {
        const dark: DrawingTheme = { scheme: new Map([['lt1', '#fefefe']]), map: new Map([['tx1', 'lt1']]) };
        const chart = root(`<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}"><c:chart/></c:chartSpace>`);
        const { seed: _, ...flat } = FLAT_CHART_LOOK;
        expect(readChartPartLook(chart, { theme: dark, emuPerPx: EMU_PER_PX, host: 'pptx' })).toEqual({
            ...flat,
            color: '#fefefe',
            strokeColor: TRANSPARENT_COLOR,
            strokeWidth: 1,
            corners: 'curved',
            seriesStrokeWidth: flat.axisWidth,
        });
    });

    test("a part that states no background takes the theme's bg1 in a docx and an xlsx, and none on a slide", () => {
        for (const shape of ['', '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>']) {
            expect(look(part(AXES, shape), 'docx').fill).toBe(solidFill('#ffffff'));
            expect(look(part(AXES, shape), 'xlsx').fill).toBe(solidFill('#ffffff'));
            expect(look(part(AXES, shape), 'pptx').fill).toBe(FLAT_CHART_LOOK.fill);
        }
    });

    test("an axis without a line of its own draws Office's automatic one, 0.75 pt of tx1 at a 75% tint", () => {
        for (const axis of ['<c:catAx/>', '<c:catAx><c:spPr><a:noFill/></c:spPr></c:catAx>']) {
            const chart = part(`<c:barChart/>${axis}<c:valAx/>`);
            expect(look(chart)).toMatchObject({ axisColor: AUTOMATIC_LINE, axisWidth: 1 });
            expect(look(chart, 'pptx', 6350).axisWidth).toBe(1.5);
        }
        const widthOnly = part('<c:barChart/><c:catAx><c:spPr><a:ln w="19050"/></c:spPr></c:catAx><c:valAx/>');
        expect(look(widthOnly)).toMatchObject({ axisColor: AUTOMATIC_LINE, axisWidth: 2 });
    });

    test("an Office line chart whose series state no line draws them 2.25 pt, Office's own, its axes 0.75 pt", () => {
        const chart = part('<c:lineChart><c:ser><c:idx val="0"/></c:ser></c:lineChart><c:catAx/><c:valAx/>');
        expect(look(chart)).toMatchObject({ axisWidth: 1, seriesStrokeWidth: 3 });
        expect(look(chart, 'pptx', 6350)).toMatchObject({ axisWidth: 1.5, seriesStrokeWidth: 4.5 });
        const stated = part(
            '<c:lineChart><c:ser><c:spPr><a:ln w="12700" cap="rnd"/></c:spPr></c:ser></c:lineChart><c:catAx/><c:valAx/>',
        );
        expect(look(stated)).toMatchObject({ axisWidth: 1, seriesStrokeWidth: 1.33 });
    });

    test('a line width outside the schema range of 0 to 1584 pt, or no number at all, draws the automatic width', () => {
        const axisWidth = (w: string) =>
            look(part(`<c:barChart/><c:catAx><c:spPr><a:ln w="${w}"/></c:spPr></c:catAx><c:valAx/>`)).axisWidth;
        for (const w of ['', ' ', 'wide', '-9525', '20116801', '1e300']) expect([w, axisWidth(w)]).toEqual([w, 1]);
        expect(axisWidth('0')).toBe(0);
        expect(axisWidth('20116800')).toBe(2112);
        const series = part(
            '<c:lineChart><c:ser><c:spPr><a:ln w="1e300"/></c:spPr></c:ser></c:lineChart><c:catAx/><c:valAx/>',
        );
        expect(look(series)).toMatchObject({ axisWidth: 1, seriesStrokeWidth: 3 });
    });

    test('an axis drawn without a line keeps its gridlines, which the axis look is then', () => {
        const hidden = '<c:catAx><c:spPr><a:ln><a:noFill/></a:ln></c:spPr></c:catAx>';
        const gridlines = (shape: string) =>
            part(`<c:barChart/>${hidden}<c:valAx><c:majorGridlines>${shape}</c:majorGridlines></c:valAx>`);
        const own = '<c:spPr><a:ln w="12700"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr>';
        expect(look(gridlines(own))).toMatchObject({ axisColor: '#d9d9d9', axisWidth: 1.33 });
        expect(look(gridlines(''))).toMatchObject({ axisColor: AUTOMATIC_LINE, axisWidth: 1 });
        expect(look(part(`<c:barChart/>${hidden}<c:valAx/>`)).axisColor).toBe(TRANSPARENT_COLOR);
    });

    test('a gradient background reads as its middle colour, its stops by position, and a pattern as its foreground', () => {
        const gradient =
            '<c:spPr><a:gradFill><a:gsLst><a:gs pos="100000"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="0"><a:srgbClr val="000000"/></a:gs></a:gsLst></a:gradFill></c:spPr>';
        const [, middle] = gradientStops('#000000', '#ffffff', 3);
        expect(look(part(AXES, gradient)).fill).toBe(solidFill(middle.color));
        const pattern =
            '<c:spPr><a:pattFill prst="pct5"><a:fgClr><a:srgbClr val="FF0000"/></a:fgClr><a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill></c:spPr>';
        expect(look(part(AXES, pattern)).fill).toBe(solidFill('#ff0000'));
    });
});

describe('chartGraphicXml', () => {
    test('declares the chart prefixes on c:chart, so any host part can hold it', () => {
        const frame = root(`<a:graphicFrame xmlns:a="${A_NS}">${chartGraphicXml('rId7')}</a:graphicFrame>`);
        const [chart] = find(frame, 'chart');
        expect(chart && xmlAttr(chart, R_NS, 'id')).toBe('rId7');
    });
});
