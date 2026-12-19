import { describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import {
    chartColor,
    DEFAULT_CHART_SERIES_STYLE,
    defaultChartSpec,
    MAX_CHART_POINTS,
    MAX_CHART_SERIES,
} from '@workspace/lib/charts';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { ChartSpec } from '@workspace/lib/types/chart';
import { TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { ApiError } from '../../lib/core/errors';
import type { XmlElement } from '../../lib/core/xml';
import { XmlError } from '../../lib/core/xml';
import type { DrawingTheme } from '../../lib/ooxml/drawingml';
import { IDENTITY_COLOR_MAP } from '../../lib/ooxml/drawingml';
import * as ooxml from '../../lib/ooxml/ooxml';
import { A_NS, C_NS, EMU_PER_PX, MC_NS, parseOoxml } from '../../lib/ooxml/ooxml';
import type { ChartHost, ChartRead } from '../../lib/ooxml/ooxml-chart';
import {
    CHART_CONTENT_TYPE,
    CHART_NOT_IMPORTED,
    chartCost,
    chartPart,
    droppedChart,
    readChart,
    readChartPartLook,
} from '../../lib/ooxml/ooxml-chart';
import type { Relationship } from '../../lib/ooxml/opc';

const STRICT = 'http://purl.oclc.org/ooxml';
const ACCENTS = ['#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47'];
const theme: DrawingTheme = {
    scheme: new Map([
        ['dk1', '#000000'],
        ['lt1', '#ffffff'],
        ...ACCENTS.map((accent, i): [string, string] => [`accent${i + 1}`, accent]),
    ]),
    map: IDENTITY_COLOR_MAP,
};

const pts = (values: readonly (string | number | null)[]) =>
    values.map((value, i) => (value === null ? '' : `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`)).join('');
const strRef = (f: string, values: readonly string[]) =>
    `<c:strRef><c:f>${f}</c:f><c:strCache><c:ptCount val="${values.length}"/>${pts(values)}</c:strCache></c:strRef>`;
const numRef = (f: string, values: readonly (number | null)[], format = 'General') =>
    `<c:numRef><c:f>${f}</c:f><c:numCache><c:formatCode>${format}</c:formatCode><c:ptCount val="${values.length}"/>${pts(values)}</c:numCache></c:numRef>`;

const CATEGORIES = ['North', 'South', 'East'];

type Series = { idx: number; name?: string; values: (number | null)[]; extra?: string; cat?: string };

function ser({ idx, name, values, extra = '', cat }: Series): string {
    const column = String.fromCharCode(66 + idx);
    return `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/>${
        name === undefined ? '' : `<c:tx>${strRef(`Sheet1!$${column}$1`, [name])}</c:tx>`
    }${extra}<c:cat>${cat ?? strRef('Sheet1!$A$2:$A$4', CATEGORIES)}</c:cat><c:val>${numRef(
        `Sheet1!$${column}$2:$${column}$4`,
        values,
    )}</c:val></c:ser>`;
}

const TWO_SERIES = [
    { idx: 0, name: 'Plan', values: [1, 2, 3] },
    { idx: 1, name: 'Actual', values: [4.5, 5, 6] },
];

const AXES =
    '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="1"/><c:crossAx val="1"/></c:valAx>';

function bar(series: Series[] = TWO_SERIES, { dir = 'col', grouping = 'clustered', group = 'barChart' } = {}): string {
    return `<c:${group}><c:barDir val="${dir}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${series
        .map(ser)
        .join('')}<c:axId val="1"/><c:axId val="2"/></c:${group}>`;
}

const LEGEND = '<c:legend><c:legendPos val="r"/></c:legend>';

function space(plot: string, { head = '<c:autoTitleDeleted val="0"/>', tail = LEGEND, before = '', ns = '' } = {}) {
    return `<c:chartSpace xmlns:c="${ns ? `${ns}/drawingml/chart` : C_NS}" xmlns:a="${
        ns ? `${ns}/drawingml/main` : A_NS
    }" xmlns:mc="${MC_NS}">${before}<c:chart>${head}<c:plotArea><c:layout/>${plot}</c:plotArea>${tail}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}

function read(xml: string, data: Parameters<typeof readChart>[1]['data'] = 'cache'): ChartRead {
    const root = parseOoxml(xml);
    if (!root) throw new Error('no root');
    return readChart(root, { theme, data, emuPerPx: EMU_PER_PX });
}

function spec(xml: string): ChartSpec {
    const result = read(xml);
    if (!('spec' in result)) throw new Error(`unsupported: ${JSON.stringify(result.unsupported)}`);
    return result.spec;
}

const title = (text: string) =>
    `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

const styled = (color: string | null): ChartSpec['series'][string] => ({ ...DEFAULT_CHART_SERIES_STYLE, color });
const colors = (read: ChartSpec) => read.data.series.map(({ id }) => read.series[id]?.color);

describe('a bar chart', () => {
    test('a clustered column chart reads as a column spec with inline data', () => {
        const scale = { min: null, max: null, reversed: null, placement: null };
        expect(spec(space(bar() + AXES))).toEqual({
            chart: { type: 'column', orientation: 'vertical', blanks: 'gap', fontFamily: 'Inter' },
            title: { text: '' },
            legend: { position: 'right' },
            axes: {
                x: {
                    title: { text: '' },
                    visible: true,
                    gridlines: { visible: false },
                    labels: { format: null },
                    scale,
                },
                y: {
                    title: { text: '' },
                    visible: true,
                    gridlines: { visible: null },
                    labels: { format: null },
                    scale,
                },
                y2: defaultChartSpec('column', { source: 'inline', categories: [], series: [] }).axes.y2,
            },
            plots: { column: { stacking: 'none' }, line: {}, area: { stacking: 'none', fillOpacity: 30 }, pie: {} },
            series: { 'x-0': styled(ACCENTS[0]), 'x-1': styled(ACCENTS[1]) },
            points: {},
            data: {
                source: 'inline',
                categories: CATEGORIES,
                series: [
                    { id: 'x-0', name: 'Plan', values: [1, 2, 3] },
                    { id: 'x-1', name: 'Actual', values: [4.5, 5, 6] },
                ],
            },
        });
    });

    test('barDir bar is a column chart on its side, stacked grouping stacks', () => {
        expect(spec(space(bar(TWO_SERIES, { dir: 'bar', grouping: 'stacked' }) + AXES))).toMatchObject({
            chart: { type: 'column', orientation: 'horizontal' },
            plots: { column: { stacking: 'stacked' } },
        });
        expect(spec(space(bar() + AXES)).chart.orientation).toBe('vertical');
    });

    test('a 3D bar chart is flattened, its standard grouping read as clustered', () => {
        const flat = spec(space(bar(TWO_SERIES, { group: 'bar3DChart', grouping: 'standard' }) + AXES));
        expect(flat).toEqual(spec(space(bar() + AXES)));
    });

    // Excel's minMax category axis runs up from the origin, a bar chart's from the bottom, where Google's runs down.
    test("a bar chart's direction reads as Excel's, null where it is the bar's own top down, its data in order", () => {
        const minMax = spec(space(bar(TWO_SERIES, { dir: 'bar' }) + AXES));
        expect(minMax.axes.x.scale.reversed).toBe(false);
        expect(minMax.data).toMatchObject({
            categories: CATEGORIES,
            series: [{ values: [1, 2, 3] }, { values: [4.5, 5, 6] }],
        });
        expect(spec(space(bar(TWO_SERIES, { dir: 'bar' }))).axes.x.scale.reversed).toBe(false);
        const maxMin = spec(space(bar(TWO_SERIES, { dir: 'bar' }) + AXES.replace('minMax', 'maxMin')));
        expect(maxMin.axes.x.scale.reversed).toBeNull();
        expect(maxMin.data).toMatchObject({ categories: CATEGORIES });
    });

    test("a column or line chart's maxMin axis reads true and its minMax null, its data in order", () => {
        const column = spec(space(bar() + AXES.replace('minMax', 'maxMin')));
        expect(column.axes.x.scale.reversed).toBe(true);
        expect(column.data).toMatchObject({
            categories: CATEGORIES,
            series: [{ values: [1, 2, 3] }, { values: [4.5, 5, 6] }],
        });
        expect(spec(space(bar() + AXES)).axes.x.scale.reversed).toBeNull();
        const line = `<c:lineChart><c:grouping val="standard"/>${ser({ idx: 0, name: 'L', values: [1, 2, 3] })}</c:lineChart>`;
        const reversed = spec(space(line + AXES.replace('minMax', 'maxMin')));
        expect(reversed).toMatchObject({ chart: { type: 'line' }, axes: { x: { scale: { reversed: true } } } });
        expect(reversed.data).toMatchObject({ categories: CATEGORIES, series: [{ values: [1, 2, 3] }] });
        expect(spec(space(line + AXES)).axes.x.scale.reversed).toBeNull();
    });

    // python-pptx's sample (fixtures/charts/SOURCES.md): Office draws Category 1 at the bottom and, in each band,
    // Series 1 lowest. A reversed axis turns the bands with it; turning the data turned only the categories.
    test('a real clustered bar chart reads minMax, with its series and categories in order', async () => {
        const xml = await Bun.file(
            join(import.meta.dir, '../fixtures/charts/python-pptx-cht-chart-type-chart7.xml'),
        ).text();
        const read = spec(xml);
        expect(read).toMatchObject({
            chart: { type: 'column', orientation: 'horizontal' },
            axes: { x: { scale: { reversed: false }, visible: false } },
        });
        expect(read.data).toMatchObject({
            categories: ['Category 1', 'Category 2', 'Category 3', 'Category 4'],
            series: [
                { name: 'Series 1', values: [4.3, 2.5, 3.5, 4.5] },
                { name: 'Series 2', values: [2.4, 4.4, 1.8, 2.8] },
                { name: 'Series 3', values: [2, 2, 3, 5] },
            ],
        });
    });

    test('a reversed value axis is no spec', () => {
        const axes = AXES.replace(
            '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/>',
            '<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="maxMin"/>',
        );
        expect(read(space(bar() + axes))).toEqual({ unsupported: { title: '', name: 'Clustered Column' } });
    });

    test("the chart's text font is its bundled stand-in; a theme font is Inter", () => {
        const font = (typeface: string) =>
            space(bar() + AXES).replace(
                '</c:chartSpace>',
                `<c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr><a:latin typeface="${typeface}"/></a:defRPr></a:pPr></a:p></c:txPr></c:chartSpace>`,
            );
        expect(spec(font('Georgia')).chart.fontFamily).not.toBe('Inter');
        expect(spec(font('+mn-lt')).chart.fontFamily).toBe('Inter');
    });

    test('percent stacked stacks to 100%', () => {
        expect(spec(space(bar(TWO_SERIES, { grouping: 'percentStacked' }) + AXES))).toMatchObject({
            plots: { column: { stacking: 'percent' } },
        });
    });

    test("a series' solid fill is its colour; the rest take the theme's accents, then the palette", () => {
        const fill =
            '<c:spPr><a:solidFill><a:schemeClr val="accent6"><a:alpha val="50000"/></a:schemeClr></a:solidFill></c:spPr>';
        const series = [
            { idx: 0, name: 'A', values: [1], extra: fill },
            { idx: 1, name: 'B', values: [2] },
            { idx: 7, name: 'C', values: [3] },
        ];
        const read = spec(space(bar(series) + AXES));
        expect(colors(read)).toEqual(['#70ad4780', ACCENTS[1], chartColor(7)]);
    });

    // Eigen's writer writes an automatic colour as its palette slot's, so the round trip keeps it automatic.
    test("a series' colour equal to the palette's at its place reads as automatic", () => {
        const fill = (color: string) =>
            `<c:spPr><a:solidFill><a:srgbClr val="${color.slice(1)}"/></a:solidFill></c:spPr>`;
        const series = [
            { idx: 0, name: 'A', values: [1], extra: fill(chartColor(0)) },
            { idx: 1, name: 'B', values: [2], extra: fill(chartColor(0)) },
            { idx: 2, name: 'C', values: [3], extra: fill(chartColor(2).toUpperCase()) },
        ];
        const read = spec(space(bar(series) + AXES));
        expect(colors(read)).toEqual([null, chartColor(0), null]);
    });

    test('series draw in their c:order, and one without a name is named as Excel names it', () => {
        const series = `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="1"/><c:val>${numRef('Sheet1!$B$2', [1])}</c:val></c:ser><c:ser><c:idx val="1"/><c:order val="0"/><c:tx><c:v>Literal</c:v></c:tx><c:val>${numRef('Sheet1!$C$2', [2])}</c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>`;
        expect(spec(space(series + AXES)).data.series.map((s) => s.name)).toEqual(['Literal', 'Series1']);
    });
});

describe('series ids', () => {
    const C16 = 'http://schemas.microsoft.com/office/drawing/2014/chart';
    const unique = (val: string) =>
        `<c:extLst><c:ext uri="{C3380CC4-5D6E-409C-BE32-E72D297353CC}" xmlns:c16="${C16}"><c16:uniqueId val="${val}"/></c:ext></c:extLst>`;
    const ids = (series: Series[]) => spec(space(bar(series) + AXES)).data.series.map(({ id }) => id);

    test("Office's c16:uniqueId is the id without its GUID's braces", () => {
        expect(
            ids([
                { ...TWO_SERIES[0], extra: unique('{00000000-0001-0000-0000-000000000000}') },
                { ...TWO_SERIES[1], extra: unique('{0000000A-0002-0000-0000-00000000BEEF}') },
            ]),
        ).toEqual(['00000000-0001-0000-0000-000000000000', '0000000A-0002-0000-0000-00000000BEEF']);
    });

    test('without one, or with one that is no id or another series took, a series is x- and its c:idx', () => {
        const shared = unique('{00000000-0001-0000-0000-000000000000}');
        expect(ids(TWO_SERIES)).toEqual(['x-0', 'x-1']);
        expect(ids([{ ...TWO_SERIES[0], extra: unique('{not an id}') }, TWO_SERIES[1]])).toEqual(['x-0', 'x-1']);
        expect(
            ids([
                { ...TWO_SERIES[0], extra: shared },
                { ...TWO_SERIES[1], extra: shared },
            ]),
        ).toEqual(['00000000-0001-0000-0000-000000000000', 'x-1']);
    });

    test('a repeated c:idx adds the series place', () => {
        expect(ids([TWO_SERIES[0], { ...TWO_SERIES[1], idx: 0 }])).toEqual(['x-0', 'x-0-1']);
    });
});

describe('a line chart', () => {
    const line = (grouping: string, extra: string, group = '') =>
        `<c:lineChart><c:grouping val="${grouping}"/>${ser({ idx: 0, name: 'Trend', values: [1, 2, 3], extra })}${group}<c:axId val="1"/><c:axId val="2"/></c:lineChart>`;
    const stroke = '<c:spPr><a:ln w="28575"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:ln></c:spPr>';

    test('standard grouping reads its stroke colour, markers and smoothing', () => {
        const plain = spec(space(line('standard', `${stroke}<c:marker><c:symbol val="none"/></c:marker>`) + AXES));
        expect(plain.chart.type).toBe('line');
        expect(plain.series['x-0']).toEqual(styled('#c00000'));
        const marked = spec(space(line('standard', '<c:smooth val="1"/>', '<c:marker val="1"/>') + AXES));
        expect(marked.series['x-0']).toEqual({
            ...styled(ACCENTS[0]),
            line: { smooth: true, widthPx: null },
            marker: { visible: true },
        });
        // No markers is a line's own, stored as null.
        const off = spec(space(line('standard', '', '<c:marker val="0"/>') + AXES));
        expect(off.series['x-0']).toMatchObject({ marker: { visible: null } });
    });

    test('a 3D line chart is flattened; a stacked line is no spec', () => {
        expect(spec(space(line('standard', '').replaceAll('lineChart', 'line3DChart') + AXES)).chart.type).toBe('line');
        expect(read(space(line('stacked', '') + AXES))).toEqual({
            unsupported: { title: 'Trend', name: 'Stacked Line with Markers' },
        });
    });
});

describe('an area chart', () => {
    const area = (series: Series[], { grouping = '<c:grouping val="stacked"/>', group = 'areaChart' } = {}) =>
        `<c:${group}>${grouping}<c:varyColors val="0"/>${series.map(ser).join('')}<c:axId val="1"/><c:axId val="2"/></c:${group}>`;
    const fill = (hex: string, alpha = '', line = '') =>
        `<c:spPr><a:solidFill><a:srgbClr val="${hex}">${alpha}</a:srgbClr></a:solidFill>${line}</c:spPr>`;
    const crossing = (between: string) =>
        AXES.replace('<c:crossAx val="1"/>', `<c:crossAx val="1"/><c:crossBetween val="${between}"/>`);
    // Excel's own stacked area: solid fills, each with a faint line of its own.
    const faint = (hex: string, alpha: number) =>
        `<a:ln w="25400"><a:solidFill><a:srgbClr val="${hex}"><a:alpha val="${alpha}"/></a:srgbClr></a:solidFill></a:ln>`;
    const THREE = [
        { idx: 0, name: 'Plan', values: [1, 2, 3], extra: fill('4472C4', '', faint('4472C4', 10000)) },
        { idx: 1, name: 'Actual', values: [4, null, 6], extra: fill('ED7D31', '', faint('ED7D31', 20000)) },
        { idx: 2, name: 'Spare', values: [7, 8, 9], extra: fill('A5A5A5', '', faint('A5A5A5', 30000)) },
    ];

    test('a stacked area reads as a stacked area spec, its fills its colours, opaque as the file draws them', () => {
        const read = spec(space(area(THREE) + crossing('midCat')));
        expect(read.chart.type).toBe('area');
        expect(read.plots.area).toEqual({ stacking: 'stacked', fillOpacity: 100 });
        expect(colors(read)).toEqual([ACCENTS[0], ACCENTS[1], ACCENTS[2]]);
        expect(read.series['x-0']).toEqual(styled(ACCENTS[0]));
        expect(read.data.series[1].values).toEqual([4, null, 6]);
        expect(read.axes.x.scale.placement).toBeNull();
    });

    test('a grouping reads as stacking, none without one; a 3-D area reads flat', () => {
        for (const [grouping, stacking] of [
            ['<c:grouping val="standard"/>', 'none'],
            ['<c:grouping val="percentStacked"/>', 'percent'],
            ['', 'none'],
        ] as const) {
            expect(spec(space(area(THREE, { grouping }) + AXES)).plots.area.stacking).toBe(stacking);
        }
        const flat = spec(space(area(THREE, { group: 'area3DChart' }) + AXES));
        expect([flat.chart.type, flat.plots.area.stacking]).toEqual(['area', 'stacked']);
    });

    test("the most opaque series' fill alpha is the fill opacity, and every colour keeps its own alpha relative to it", () => {
        const translucent = [40000, 70000, 100000].map((alpha, idx) => ({
            idx,
            name: `S${idx}`,
            values: [1, 2, 3],
            extra: fill('112233', `<a:alpha val="${alpha}"/>`),
        }));
        const read = spec(space(area(translucent) + AXES));
        expect(read.plots.area.fillOpacity).toBe(100);
        expect(colors(read)).toEqual(['#11223366', '#112233b3', '#112233']);
        // Google Sheets fades one colour apart per series, as 10%, 20% and 30%.
        const faded = spec(space(area(translucent.slice(0, 2)) + AXES));
        expect(faded.plots.area.fillOpacity).toBe(70);
        expect(colors(faded)).toEqual(['#11223391', '#112233']);
    });

    test("only a filled series' alpha is the fill opacity; with none filled, or no series, it is the default", () => {
        const line = (alpha: number) =>
            `<c:spPr><a:noFill/><a:ln><a:solidFill><a:srgbClr val="112233"><a:alpha val="${alpha}"/></a:srgbClr></a:solidFill></a:ln></c:spPr>`;
        const unfilled = { idx: 0, name: 'S0', values: [1, 2, 3], extra: line(40000) };
        const filled = { idx: 1, name: 'S1', values: [1, 2, 3], extra: fill('112233', '<a:alpha val="70000"/>') };
        expect(spec(space(area([unfilled, filled]) + AXES)).plots.area.fillOpacity).toBe(70);
        expect(spec(space(area([unfilled]) + AXES)).plots.area.fillOpacity).toBe(30);
        expect(spec(space(area([]) + AXES)).plots.area.fillOpacity).toBe(30);
    });

    test("c:crossBetween sets where the points sit, stored only where it is not the type's own", () => {
        const placement = (plot: string, between: string) =>
            spec(space(plot + crossing(between))).axes.x.scale.placement;
        expect(placement(area(THREE), 'midCat')).toBeNull();
        expect(placement(area(THREE), 'between')).toBe('between');
        expect(placement(bar(), 'between')).toBeNull();
        expect(placement(bar(), 'midCat')).toBe('onTicks');
        expect(spec(space(area(THREE) + AXES)).axes.x.scale.placement).toBeNull();
    });

    test("an area's gap reads as zero, as Excel draws a blank in one; span stays, and a bar's gap stays a gap", () => {
        const blanks = (plot: string, as: string) =>
            spec(space(plot + AXES).replace('<c:dispBlanksAs val="gap"/>', as)).chart.blanks;
        expect(blanks(area(THREE), '<c:dispBlanksAs val="gap"/>')).toBe('zero');
        expect(blanks(area(THREE), '')).toBe('zero');
        expect(blanks(area(THREE), '<c:dispBlanksAs val="span"/>')).toBe('span');
        expect(blanks(bar(), '<c:dispBlanksAs val="gap"/>')).toBe('gap');
        // An unknown value reads as a gap first, which an area then draws as zero.
        expect(blanks(area(THREE), '<c:dispBlanksAs val="nonsense"/>')).toBe('zero');
        expect(blanks(bar(), '<c:dispBlanksAs val="nonsense"/>')).toBe('gap');
    });

    test('an area series has no markers or smooth line, whatever it holds', () => {
        const extra = `${fill('112233')}<c:marker><c:symbol val="circle"/></c:marker><c:smooth val="1"/>`;
        const read = spec(space(area([{ idx: 0, name: 'Plan', values: [1, 2, 3], extra }]) + AXES));
        expect(read.series['x-0']).toEqual(styled('#112233'));
    });

    test("its look: the series line's width when it states one, and none for an unfilled series with a line", () => {
        const root = (xml: string) => {
            const parsed = parseOoxml(xml);
            if (!parsed) throw new Error('no root');
            return readChartPartLook(parsed, { theme, emuPerPx: 9525, host: 'xlsx' });
        };
        expect(root(space(area(THREE) + AXES))).toMatchObject({ seriesFillStyle: 'solid', seriesStrokeWidth: 2.67 });
        const unfilled =
            '<c:spPr><a:noFill/><a:ln w="19050"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln></c:spPr>';
        const outline = area([{ idx: 0, name: 'Plan', values: [1, 2, 3], extra: unfilled }]);
        expect(root(space(outline + AXES))).toMatchObject({ seriesFillStyle: 'none', seriesStrokeWidth: 2 });
    });
});

describe('a pie chart', () => {
    const slice = (idx: number, rgb: string) =>
        `<c:dPt><c:idx val="${idx}"/><c:spPr><a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill></c:spPr></c:dPt>`;
    const pie = (group = 'pieChart') =>
        `<c:${group}><c:varyColors val="1"/>${ser({
            idx: 0,
            name: 'Share',
            values: [10, 20, 30],
            extra: slice(1, '112233'),
        })}${ser({ idx: 1, name: 'Second', values: [1, 1, 1] })}<c:firstSliceAng val="90"/></c:${group}>`;

    test("reads every series, a c:dPt's fill as its first series' point and the accents for the rest", () => {
        const read = spec(space(pie(), { head: title('Market') }));
        expect(read).toMatchObject({ chart: { type: 'pie' }, title: { text: 'Market' } });
        expect(read.points).toEqual({
            'x-0': { 0: { color: ACCENTS[0] }, 1: { color: '#112233' }, 2: { color: ACCENTS[2] } },
        });
        expect(read.series).toEqual({ 'x-0': styled(ACCENTS[0]), 'x-1': styled(ACCENTS[1]) });
        expect(read.data).toEqual({
            source: 'inline',
            categories: CATEGORIES,
            series: [
                { id: 'x-0', name: 'Share', values: [10, 20, 30] },
                { id: 'x-1', name: 'Second', values: [1, 1, 1] },
            ],
        });
    });

    // Past the theme's six accents, varyColors colours a slice with no c:dPt from the palette.
    test("a slice colour equal to the palette's at its place, or a slice past the accents with no c:dPt, is no point", () => {
        const slices = [chartColor(0), '#112233', chartColor(2), chartColor(3), chartColor(4), chartColor(5)];
        const points = slices.map((color, i) => slice(i, color.slice(1))).join('');
        const values = [1, 2, 3, 4, 5, 6, 7, 8];
        const plot = `<c:pieChart><c:varyColors val="1"/>${ser({ idx: 0, name: 'S', values, extra: points })}</c:pieChart>`;
        expect(spec(space(plot)).points).toEqual({ 'x-0': { 1: { color: '#112233' } } });
        const automatic = slices.map((color, i) => slice(i, (i === 1 ? chartColor(1) : color).slice(1))).join('');
        const none = `<c:pieChart><c:varyColors val="1"/>${ser({ idx: 0, name: 'S', values, extra: automatic })}</c:pieChart>`;
        expect(spec(space(none)).points).toEqual({});
    });

    test('a 3D pie is flattened; a doughnut or a pie of pie is no spec', () => {
        expect(spec(space(pie('pie3DChart'))).chart.type).toBe('pie');
        expect(read(space(pie('doughnutChart')))).toEqual({ unsupported: { title: '', name: 'Doughnut' } });
        expect(read(space(pie('ofPieChart')))).toEqual({ unsupported: { title: '', name: 'Pie of Pie' } });
    });
});

describe('a chart with no spec', () => {
    test('another chart type keeps its title', () => {
        const scatter = `<c:scatterChart>${ser({ idx: 0, name: 'S', values: [1] })}</c:scatterChart>`;
        expect(read(space(scatter, { head: title('Spread') }))).toEqual({
            unsupported: { title: 'Spread', name: 'Scatter' },
        });
    });

    test('a log scale is no spec', () => {
        const log = AXES.replace(
            '<c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>',
            '<c:logBase val="10"/><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/>',
        );
        expect(read(space(bar() + log))).toEqual({ unsupported: { title: '', name: 'Clustered Column' } });
    });

    test('a group of a type PowerPoint has no name for is no name', () => {
        expect(read(space(`<c:${'x'.repeat(300)}Chart/>`))).toEqual({ unsupported: { title: '', name: '' } });
    });

    test('a plot area with no chart group is no spec', () => {
        expect(read(space(''))).toEqual({ unsupported: { title: '', name: '' } });
        expect(read(`<c:chartSpace xmlns:c="${C_NS}"/>`)).toEqual({ unsupported: { title: '', name: '' } });
    });
});

describe("the name of a chart with no spec, as PowerPoint's Insert Chart lists it", () => {
    // A second value axis no group names makes any chart no spec, so a kind the reader draws can be named too.
    const series = (extra = '') => `<c:ser><c:idx val="0"/><c:order val="0"/>${extra}</c:ser>`;
    const group = (local: string, options = '', extra = '', count = 1) =>
        `<c:${local}>${options}${Array.from({ length: count }, () => series(extra)).join('')}</c:${local}>`;
    const name = (plot: string) => {
        const result = read(space(`${plot}<c:valAx/><c:valAx/>`));
        if ('spec' in result) throw new Error('a spec');
        return result.unsupported.name;
    };
    const opt = (local: string, value: string) => `<c:${local} val="${value}"/>`;
    const noMarker = '<c:marker><c:symbol val="none"/></c:marker>';
    const noLine = '<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr>';

    test('a bar group by its direction, grouping and depth', () => {
        const bar = (dir: string, grouping: string, local = 'barChart') =>
            name(group(local, opt('barDir', dir) + opt('grouping', grouping)));
        expect(bar('col', 'clustered')).toBe('Clustered Column');
        expect(bar('bar', 'stacked')).toBe('Stacked Bar');
        expect(bar('col', 'percentStacked')).toBe('100% Stacked Column');
        expect(bar('col', 'standard', 'bar3DChart')).toBe('3-D Column');
        expect(bar('bar', 'clustered', 'bar3DChart')).toBe('3-D Clustered Bar');
        expect(bar('col', 'percentStacked', 'bar3DChart')).toBe('3-D 100% Stacked Column');
    });

    test('a line group by its grouping and markers', () => {
        const line = opt('grouping', 'standard') + opt('marker', '1');
        expect(name(group('lineChart', line, noMarker))).toBe('Line');
        expect(name(group('lineChart', line))).toBe('Line with Markers');
        expect(name(group('lineChart', opt('grouping', 'standard') + opt('marker', '0')))).toBe('Line');
        expect(name(group('lineChart', opt('grouping', 'stacked')))).toBe('Stacked Line with Markers');
        expect(name(group('lineChart', opt('grouping', 'percentStacked'), noMarker))).toBe('100% Stacked Line');
        expect(name(group('line3DChart', opt('grouping', 'standard')))).toBe('3-D Line');
    });

    test('an area group by its grouping and depth', () => {
        expect(name(group('areaChart', opt('grouping', 'standard')))).toBe('Area');
        expect(name(group('areaChart', opt('grouping', 'stacked')))).toBe('Stacked Area');
        expect(name(group('area3DChart', opt('grouping', 'percentStacked')))).toBe('3-D 100% Stacked Area');
    });

    test('the pies, a doughnut and the of-pie charts by their second plot', () => {
        expect(name(group('pieChart', opt('varyColors', '1')))).toBe('Pie');
        expect(name(group('pie3DChart'))).toBe('3-D Pie');
        expect(name(group('doughnutChart'))).toBe('Doughnut');
        expect(name(group('ofPieChart', opt('ofPieType', 'pie')))).toBe('Pie of Pie');
        expect(name(group('ofPieChart', opt('ofPieType', 'bar')))).toBe('Bar of Pie');
    });

    // Excel writes lineMarker for every scatter it makes; its series' lines, smoothing and markers tell them apart.
    test("a scatter group by its series' lines, smoothing and markers", () => {
        const scatter = (style: string, extra: string) =>
            name(group('scatterChart', opt('scatterStyle', style), extra));
        expect(scatter('lineMarker', noLine)).toBe('Scatter');
        expect(scatter('marker', '')).toBe('Scatter');
        expect(scatter('lineMarker', opt('smooth', '1'))).toBe('Scatter with Smooth Lines and Markers');
        expect(scatter('lineMarker', noMarker + opt('smooth', '1'))).toBe('Scatter with Smooth Lines');
        expect(scatter('smoothMarker', '')).toBe('Scatter with Smooth Lines and Markers');
        expect(scatter('lineMarker', opt('smooth', '0'))).toBe('Scatter with Straight Lines and Markers');
        expect(scatter('line', '')).toBe('Scatter with Straight Lines');
    });

    test('bubbles, radars and surfaces by their depth, style and wireframe', () => {
        expect(name(group('bubbleChart'))).toBe('Bubble');
        expect(name(group('bubbleChart', opt('bubble3D', '1')))).toBe('3-D Bubble');
        expect(name(group('radarChart', opt('radarStyle', 'marker'), noMarker))).toBe('Radar');
        expect(name(group('radarChart', opt('radarStyle', 'marker')))).toBe('Radar with Markers');
        expect(name(group('radarChart', opt('radarStyle', 'filled')))).toBe('Filled Radar');
        expect(name(group('surfaceChart'))).toBe('Contour');
        expect(name(group('surfaceChart', opt('wireframe', '1')))).toBe('Wireframe Contour');
        expect(name(group('surface3DChart', opt('wireframe', '0')))).toBe('3-D Surface');
        expect(name(group('surface3DChart', opt('wireframe', '1')))).toBe('Wireframe 3-D Surface');
    });

    test('a stock chart by its series, a volume bar group with it one chart', () => {
        const stock = (count: number) => group('stockChart', '', '', count);
        const volume = group('barChart', opt('barDir', 'col'));
        expect(name(stock(3))).toBe('High-Low-Close');
        expect(name(stock(4))).toBe('Open-High-Low-Close');
        expect(name(volume + stock(3))).toBe('Volume-High-Low-Close');
        expect(name(volume + stock(4))).toBe('Volume-Open-High-Low-Close');
    });

    test('two groups are a combo', () => {
        expect(name(group('barChart', opt('barDir', 'col')) + group('lineChart'))).toBe('Combo');
    });

    test('a group inside mc:AlternateContent is named as its choice or fallback, and counted once', () => {
        const alternate = (choice: string, fallback: string) =>
            `<mc:AlternateContent><mc:Choice Requires="c99" xmlns:c99="urn:x">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
        const doughnut = group('doughnutChart');
        expect(name(alternate(doughnut, doughnut))).toBe('Doughnut');
        expect(name(alternate('<c99:sankeyChart/>', doughnut))).toBe('Doughnut');
        const understood = alternate(doughnut, doughnut).replace('Requires="c99"', 'Requires="c"');
        expect(name(understood)).toBe('Doughnut');
        expect(name(group('barChart', opt('barDir', 'col')) + alternate(doughnut, doughnut))).toBe('Combo');
    });
});

describe('a combo', () => {
    type GroupOver = { axis?: number; grouping?: string; dir?: string; options?: string };
    // A chart group of these series on the category axis `axis` - 1 and the value axis `axis`.
    const group = (local: string, series: string[], { axis = 2, grouping, dir, options = '' }: GroupOver = {}) =>
        `<c:${local}>${dir ? `<c:barDir val="${dir}"/>` : ''}<c:grouping val="${grouping ?? 'standard'}"/>${series.join('')}${options}<c:axId val="${axis - 1}"/><c:axId val="${axis}"/></c:${local}>`;
    const columns = (series: string[], over: GroupOver = {}) =>
        group('barChart', series, { dir: 'col', grouping: 'clustered', ...over });
    const lines = (series: string[], over?: GroupOver) => group('lineChart', series, over);
    const areas = (series: string[], over?: GroupOver) => group('areaChart', series, over);
    const one = (idx: number, over: Partial<Series> = {}) => ser({ idx, name: `S${idx}`, values: [1, 2, 3], ...over });

    type AxisOver = { reversed?: boolean; deleted?: boolean; crosses?: string; inner?: string };
    const category = (id: number, { reversed, deleted = id !== 1, inner = '' }: AxisOver = {}) =>
        `<c:catAx><c:axId val="${id}"/><c:scaling><c:orientation val="${reversed ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="${deleted ? 1 : 0}"/>${inner}<c:crossAx val="${id + 1}"/></c:catAx>`;
    const value = (id: number, { crosses = '<c:crosses val="autoZero"/>', inner = '' }: AxisOver = {}) =>
        `<c:valAx><c:axId val="${id}"/>${inner}<c:crossAx val="${id - 1}"/>${crosses}<c:crossBetween val="between"/></c:valAx>`;
    const MAX = { crosses: '<c:crosses val="max"/>' };
    const TWO_AXES = category(1) + value(2) + value(4, MAX) + category(3);
    const typesOf = ({ chart, data, series }: ChartSpec) => [
        chart.type,
        ...data.series.map(({ id }) => series[id].type),
    ];
    const axesOf = ({ data, series }: ChartSpec) =>
        Object.fromEntries(data.series.map(({ id }) => [id, series[id].yAxis]));
    const refused = (plot: string) => expect('unsupported' in read(space(plot))).toBe(true);

    test('groups on one value axis read as one chart, the series of them all in c:order, a column chart by any column', () => {
        const read = spec(space(lines([one(1)]) + columns([one(2), one(0)]) + AXES));
        expect(read.data.series.map(({ name }) => name)).toEqual(['S0', 'S1', 'S2']);
        expect(typesOf(read)).toEqual(['column', null, 'line', null]);
        expect(axesOf(read)).toEqual({ 'x-0': 'y', 'x-1': 'y', 'x-2': 'y' });
        expect(typesOf(spec(space(areas([one(1)]) + lines([one(0)]) + AXES)))).toEqual(['line', null, 'area']);
    });

    test("each type keeps its own grouping, and each line its own group's markers and labels", () => {
        const labels = '<c:dLbls><c:showVal val="1"/></c:dLbls>';
        const read = spec(
            space(
                areas([one(0)], { grouping: 'percentStacked' }) +
                    columns([one(1)], { grouping: 'stacked', options: labels }) +
                    lines([one(2)], { options: '<c:marker val="1"/>' }) +
                    lines([one(3)], { axis: 4, options: '<c:marker val="0"/>' }) +
                    TWO_AXES,
            ),
        );
        expect([read.plots.area.stacking, read.plots.column.stacking]).toEqual(['percent', 'stacked']);
        const styles = read.data.series.map(({ id }) => read.series[id]);
        expect(styles.map(({ labels }) => labels.visible)).toEqual([false, true, false, false]);
        expect(styles.map(({ marker }) => marker.visible)).toEqual([null, null, true, null]);
    });

    test('a chart of groups without series is of its first group', () => {
        expect(typesOf(spec(space(areas([]) + columns([]) + AXES)))).toEqual(['area']);
    });

    test('an only value axis is y for every group, whatever ids they name and wherever it stands', () => {
        const plot = columns([one(0)], { axis: 12 }) + lines([one(1)], { axis: 22 });
        for (const crosses of [MAX.crosses, '<c:crossesAt val="3"/>']) {
            const read = spec(space(plot + category(1) + value(2, { crosses })));
            expect(axesOf(read)).toEqual({ 'x-0': 'y', 'x-1': 'y' });
        }
    });

    test("y2 is the value axis at the far end, which follows its own category axis' direction", () => {
        const plot = columns([one(0)]) + lines([one(1)], { axis: 4 });
        const both = (first: AxisOver, second: AxisOver, reversed = false) =>
            axesOf(
                spec(
                    space(
                        plot +
                            category(1, { reversed }) +
                            value(2, first) +
                            category(3, { reversed }) +
                            value(4, second),
                    ),
                ),
            );
        expect(both({}, MAX)).toEqual({ 'x-0': 'y', 'x-1': 'y2' });
        // The first one listed is the far one.
        expect(both(MAX, {})).toEqual({ 'x-0': 'y2', 'x-1': 'y' });
        // A reversed category axis starts at the far end.
        expect(both(MAX, {}, true)).toEqual({ 'x-0': 'y', 'x-1': 'y2' });
        expect(both({}, MAX, true)).toEqual({ 'x-0': 'y2', 'x-1': 'y' });
        // On one side both, the first listed is y.
        expect(both({}, {})).toEqual({ 'x-0': 'y', 'x-1': 'y2' });
        expect(both(MAX, MAX)).toEqual({ 'x-0': 'y', 'x-1': 'y2' });
    });

    const SECOND = '<c:crosses val="min"/>';
    test.each<[string, string, ('y' | 'y2')[] | null]>([
        [
            'an axis crossing at min is the near one',
            category(1) + value(2, MAX) + category(3) + value(4, { crosses: SECOND }),
            ['y2', 'y'],
        ],
        [
            'an axis that states no crosses is the near one',
            category(1) + value(2, MAX) + category(3) + value(4, { crosses: '' }),
            ['y2', 'y'],
        ],
        [
            'two value axes share one category axis, whose direction both follow',
            category(1, { reversed: true }) +
                value(2) +
                value(4, MAX).replace('<c:crossAx val="3"/>', '<c:crossAx val="1"/>'),
            ['y2', 'y'],
        ],
        ['two value axes of one id are refused', category(1) + value(2) + value(2, MAX), null],
        [
            'a value axis without an id is refused',
            category(1) + value(2) + value(4, MAX).replace('<c:axId val="4"/>', ''),
            null,
        ],
    ])('%s', (_, axes, sides) => {
        const answer = read(space(columns([one(0)]) + lines([one(1)], { axis: 4 }) + axes));
        expect('spec' in answer ? Object.values(axesOf(answer.spec)) : null).toEqual(sides);
    });

    test('the category axis is the one the file shows, and of two hidden ones the one y crosses', () => {
        const x = (shown: boolean) => {
            const near = category(1, { deleted: !shown, inner: title('Near') });
            const plot = columns([one(0)]) + lines([one(1)], { axis: 4 });
            const read = spec(space(plot + category(3, { inner: title('Far') }) + near + value(2) + value(4, MAX)));
            return [read.axes.x.title.text, read.axes.x.visible];
        };
        expect([x(true), x(false)]).toEqual([
            ['Near', true],
            ['Near', false],
        ]);
    });

    test('each value axis reads its own title, format, bounds, visibility and gridlines', () => {
        const format = (code: string, linked: number) => `<c:numFmt formatCode="${code}" sourceLinked="${linked}"/>`;
        const cents = { values: [1, 2, 3], name: 'Cents' };
        const second = one(1, cents).replace('<c:formatCode>General', '<c:formatCode>0.00');
        const first = `<c:scaling><c:max val="9"/><c:min val="-1"/></c:scaling><c:majorGridlines/>${title('Left')}${format('#,##0', 0)}`;
        const last = `<c:scaling><c:max val="1"/></c:scaling>${title('Right')}${format('0%', 1)}<c:tickLblPos val="none"/>`;
        const { axes } = spec(
            space(
                columns([one(0)]) +
                    lines([second], { axis: 4 }) +
                    category(1) +
                    value(2, { inner: first }) +
                    category(3) +
                    value(4, { ...MAX, inner: last }),
            ),
        );
        const scale = { reversed: null, placement: null };
        expect(axes.y).toEqual({
            title: { text: 'Left' },
            visible: true,
            gridlines: { visible: null },
            labels: { format: '#,##0' },
            scale: { ...scale, min: -1, max: 9 },
        });
        expect(axes.y2).toEqual({
            title: { text: 'Right' },
            visible: false,
            gridlines: { visible: null },
            labels: { format: '0.00' },
            scale: { ...scale, min: null, max: 1 },
        });
        const lined = space(
            columns([one(0)]) +
                lines([one(1)], { axis: 4 }) +
                category(1) +
                value(2) +
                category(3) +
                value(4, { ...MAX, inner: '<c:majorGridlines/>' }),
        );
        const { y, y2 } = spec(lined).axes;
        expect([y.gridlines.visible, y2.gridlines.visible]).toEqual([false, true]);
    });

    test('the series of a deleted second value axis read on the first, as Excel draws them', () => {
        const plot = columns([one(0)]) + lines([one(1)], { axis: 4 });
        const gone = (inner: string) => `<c:delete val="1"/>${inner}`;
        const axes = (first: string, second: string) =>
            category(1) + value(2, { inner: first }) + category(3) + value(4, { ...MAX, inner: second });
        const sides = (first: string, second: string, series = plot) => {
            const read = spec(space(series + axes(first, second)));
            const { y, y2 } = read.axes;
            return [Object.values(axesOf(read)).join(), y.title.text, y.visible, y2.title.text, y2.visible];
        };
        const [left, right] = [title('Left'), title('Right')];
        expect(sides(left, gone(right))).toEqual(['y,y', 'Left', true, '', true]);
        expect(sides(gone(left), right)).toEqual(['y,y2', 'Left', false, 'Right', true]);
        expect(sides(gone(left), gone(right))).toEqual(['y,y', 'Left', false, '', true]);
        const log = '<c:scaling><c:logBase val="10"/></c:scaling>';
        expect(sides(left, gone(log))).toEqual(['y,y', 'Left', true, '', true]);
        refused(columns([one(0)]) + columns([one(1)], { axis: 4, grouping: 'stacked' }) + axes('', gone('')));
    });

    test("a 1904 chart shifts the dates of the axis whose format is a date's", () => {
        const dated = one(1, { values: [42369] }).replace('<c:formatCode>General', '<c:formatCode>yyyy-mm-dd');
        const plot = columns([one(0, { values: [5] })]) + lines([dated], { axis: 4 }) + TWO_AXES;
        const { data } = spec(space(plot, { before: '<c:date1904 val="1"/>' }));
        expect(data.series).toMatchObject([{ values: [5] }, { values: [42369 + 1462] }]);
    });

    test("the category names are the first by order that hold a label, else the first series' own", () => {
        const empty = strRef('Sheet1!$D$2:$D$4', ['', ' ', '']);
        const named = strRef('Sheet1!$E$2:$E$4', ['a', 'b', 'c']);
        const plot = (cat: string) => space(lines([one(0, { cat: empty })]) + columns([one(1, { cat })]) + AXES);
        expect(spec(plot(named)).data).toMatchObject({ categories: ['a', 'b', 'c'] });
        expect(spec(plot(empty)).data).toMatchObject({ categories: ['', ' ', ''] });
        const ranged = (cat: string) => {
            const result = read(plot(cat), { ranges: () => 's1' });
            return 'spec' in result && result.spec.data.source === 'range' && result.spec.data.categories?.column;
        };
        expect(ranged(named)).toEqual([4, 4]);
        expect(ranged(empty)).toEqual([3, 3]);
    });

    test('a range chart takes the first labelled names it can follow, else the first it can follow, else its caches', () => {
        const cells = (column: string, labels: string[] = []) => strRef(`Sheet1!$${column}$2:$${column}$4`, labels);
        const defined = strRef('Regions', ['a', 'b', 'c']);
        const named = (...cats: string[]) => {
            const plot = columns(cats.map((cat, idx) => one(idx, { cat })));
            const result = read(space(plot + AXES), { ranges: () => 's1' });
            if (!('spec' in result)) throw new Error('refused');
            const { data } = result.spec;
            return data.source === 'range' ? data.categories?.column[0] : 'caches';
        };
        expect([
            named(cells('D'), defined),
            named(defined, cells('D'), cells('E', ['x', 'y', 'z'])),
            named(defined),
        ]).toEqual([3, 4, 'caches']);
    });

    test("an area's gap reads as zero beside no other type", () => {
        expect(spec(space(areas([one(0)]) + areas([one(1)], { axis: 4 }) + TWO_AXES)).chart.blanks).toBe('zero');
        expect(spec(space(areas([one(0)]) + columns([one(1)]) + AXES)).chart.blanks).toBe('gap');
        expect(spec(space(areas([one(0)]) + lines([one(1)]) + AXES)).chart.blanks).toBe('gap');
    });

    const GONE_SECOND = category(1) + value(2) + category(3) + value(4, { ...MAX, inner: '<c:delete val="1"/>' });

    test('columns in two groups count as simplified, since Office draws one group over the other', () => {
        const simplified = (plot: string) => {
            const result = read(space(plot));
            return 'spec' in result && result.simplified;
        };
        const both = columns([one(0)]) + columns([one(1)], { axis: 4 });
        expect(simplified(both + TWO_AXES)).toBe(true);
        expect(simplified(both + GONE_SECOND)).toBe(true);
        expect(simplified(columns([one(0)]) + lines([one(1)], { axis: 4 }) + TWO_AXES)).toBe(false);
        expect(simplified(columns([one(0)]) + columns([], { axis: 4 }) + lines([one(1)], { axis: 4 }) + TWO_AXES)).toBe(
            false,
        );
    });

    test.each(['stacked', 'percentStacked'])(
        'two %s groups of one type read on two axes but not on one',
        (grouping) => {
            for (const of of [columns, areas]) {
                const both = of([one(0)], { grouping }) + of([one(1)], { axis: 4, grouping });
                expect(axesOf(spec(space(both + TWO_AXES)))).toEqual({ 'x-0': 'y', 'x-1': 'y2' });
                refused(both + GONE_SECOND);
            }
        },
    );

    const MIX = columns([one(0)]) + lines([one(1)], { axis: 4 });
    const BAR = { dir: 'bar' };
    test.each<[string, string]>([
        ['a group of another kind', columns([one(0)]) + group('scatterChart', [one(1)]) + AXES],
        ['a pie beside columns', columns([one(0)]) + group('pieChart', [one(1)]) + AXES],
        ['two pies', group('pieChart', [one(0)]) + group('pieChart', [one(1)])],
        [
            'one type grouped two ways',
            columns([one(0)]) + columns([one(1)], { axis: 4, grouping: 'stacked' }) + TWO_AXES,
        ],
        ['a stacked line', columns([one(0)]) + lines([one(1)], { grouping: 'stacked' }) + AXES],
        ['a bar chart on its side with a line', columns([one(0)], BAR) + lines([one(1)]) + AXES],
        ['a bar chart on its side with upright columns', columns([one(0)], BAR) + columns([one(1)]) + AXES],
        [
            'a bar chart on its side with a second value axis',
            columns([one(0)], BAR) + columns([one(1)], { ...BAR, axis: 4 }) + TWO_AXES,
        ],
        ['a second value axis no group names', columns([one(0)]) + lines([one(1)]) + TWO_AXES],
        ['a group that names no value axis', MIX + lines([one(2)], { axis: 8 }) + TWO_AXES],
        ['a third value axis', MIX + TWO_AXES + value(6)],
        [
            'a reversed second value axis',
            MIX +
                category(1) +
                value(2) +
                category(3) +
                value(4, { ...MAX, inner: '<c:scaling><c:orientation val="maxMin"/></c:scaling>' }),
        ],
        [
            'a log second value axis',
            MIX +
                category(1) +
                value(2) +
                category(3) +
                value(4, { ...MAX, inner: '<c:scaling><c:logBase val="10"/></c:scaling>' }),
        ],
        [
            'one of two value axes placed at a value',
            MIX + category(1) + value(2, { crosses: '<c:crossesAt val="2"/>' }) + category(3) + value(4, MAX),
        ],
        [
            'category axes that run opposite ways',
            MIX + category(1) + value(2) + category(3, { reversed: true }) + value(4, MAX),
        ],
        [
            'a second category axis the file shows',
            MIX + category(1) + value(2) + category(3, { deleted: false }) + value(4, MAX),
        ],
    ])('%s is no spec', (_, plot) => refused(plot));

    test('a chart of more series than the limit over its groups is no spec, and names no kind', () => {
        const half = (from: number) =>
            Array.from({ length: MAX_CHART_SERIES / 2 + 1 }, (_, i) => one(from + i, { values: [1] }));
        expect(read(space(columns(half(0)) + lines(half(20)) + AXES))).toEqual({
            unsupported: { title: '', name: '' },
        });
    });

    test('many groups, axes and ids read in one pass over each', async () => {
        const count = 2000;
        const many = (text: string) => text.repeat(count);
        const xml = space(
            `${many(lines([], { axis: 4 }))}${many(columns([]))}${many(category(5))}${category(1)}${value(2, { inner: many('<c:axPos val="l"/>') })}${value(4, { ...MAX, inner: many('<c:axPos val="r"/>') })}`,
        );
        const root = parseOoxml(xml);
        if (!root) throw new Error('no root');
        const limit = 100 * count;
        const walked = await countCalls(
            limit,
            (count) => count(spyOn(ooxml, 'ooxmlElements'), (_, found) => found.length),
            () => expect('spec' in readChart(root, { theme, data: 'cache', emuPerPx: EMU_PER_PX })).toBe(true),
        );
        expect(walked).toBeLessThan(limit);
    });

    describe('the width of its lines', () => {
        const stroke = (emu: number | null, marker = '') =>
            `<c:spPr><a:ln${emu === null ? '' : ` w="${emu}"`}><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln></c:spPr>${marker}`;
        const hidden = '<c:spPr><a:ln w="28575"><a:noFill/></a:ln></c:spPr>';
        const outlined = '<c:spPr><a:ln w="19050"><a:noFill/></a:ln></c:spPr>';
        const widths = (plot: string) => {
            const root = parseOoxml(space(plot + AXES));
            if (!root) throw new Error('no root');
            const look = readChartPartLook(root, { theme, emuPerPx: EMU_PER_PX, host: 'xlsx' });
            const { data, series } = spec(space(plot + AXES));
            return [look.seriesStrokeWidth, ...data.series.map(({ id }) => series[id].line.widthPx)];
        };
        const lined = (...extras: string[]) => lines(extras.map((extra, idx) => one(idx, { extra })));

        test("the look has the first drawn line's, and a line of another width or a hidden one its own", () => {
            expect(widths(lined(stroke(19050), stroke(19050)))).toEqual([2, null, null]);
            expect(widths(lined(stroke(19050), stroke(38100), stroke(null)))).toEqual([2, null, 4, 3]);
            expect(widths(lined(hidden, stroke(19050)))).toEqual([2, 0, null]);
        });

        test('a chart of hidden lines alone has a look of no width', () => {
            expect(widths(lined(hidden, hidden))).toEqual([0, null, null]);
        });

        test("a combo takes its line's, or its first column's when every line is hidden", () => {
            const column = columns([one(0, { extra: outlined })]);
            expect(widths(column + lines([one(1, { extra: stroke(38100) })]))).toEqual([4, null, null]);
            expect(widths(column + lines([one(1, { extra: hidden })]))).toEqual([2, null, 0]);
            // A column that states no outline leaves the width its axes draw at.
            expect(widths(columns([one(0)]) + lines([one(1, { extra: hidden })]))).toEqual([1, null, 0]);
        });

        test("the widths are in the px of the chart's box", () => {
            const root = parseOoxml(space(lined(stroke(19050), stroke(38100)) + AXES));
            const read = root && readChart(root, { theme, data: 'cache', emuPerPx: EMU_PER_PX / 2 });
            expect(read && 'spec' in read && read.spec.series['x-1'].line.widthPx).toBe(8);
        });

        test('a hidden line draws in the color of its markers', () => {
            const fill = '<a:solidFill><a:srgbClr val="445566"/></a:solidFill>';
            const marked = `${hidden}<c:marker><c:symbol val="circle"/><c:spPr>${fill}</c:spPr></c:marker>`;
            expect(colors(spec(space(lined(marked, hidden) + AXES)))).toEqual(['#445566', ACCENTS[1]]);
        });
    });
});

describe('the data from the caches', () => {
    test('a missing point is null, a point past ptCount is dropped and a non-number is null', () => {
        const values = `<c:numCache><c:ptCount val="4"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="2"><c:v>x</c:v></c:pt><c:pt idx="3"><c:v>4</c:v></c:pt><c:pt idx="9"><c:v>9</c:v></c:pt></c:numCache>`;
        const sparse = `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:f>S!$B$1:$B$4</c:f>${values}</c:numRef></c:val></c:ser></c:barChart>`;
        expect(spec(space(sparse + AXES)).data).toEqual({
            source: 'inline',
            categories: ['1', '2', '3', '4'],
            series: [{ id: 'x-0', name: 'Series1', values: [1, null, null, 4] }],
        });
    });

    test('literals read like caches; numeric categories keep their cached text', () => {
        const literal = `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:cat><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>2023</c:v></c:pt><c:pt idx="1"><c:v>2024.5</c:v></c:pt></c:numLit></c:cat><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>7</c:v></c:pt><c:pt idx="1"><c:v>-1e3</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>`;
        const read = spec(space(literal + AXES));
        expect(read.data).toMatchObject({ categories: ['2023', '2024.5'], series: [{ values: [7, -1000] }] });
    });

    test('a numeric category cache shows in its format; text in it and General keep the cached text', () => {
        const cat = numRef('Sheet1!$A$2:$A$4', [43831, 43862, null], 'mmm yyyy').replace(
            '<c:pt idx="1"><c:v>43862</c:v></c:pt>',
            '<c:pt idx="1"><c:v>43862</c:v></c:pt><c:pt idx="2"><c:v>later</c:v></c:pt>',
        );
        expect(spec(space(bar([{ idx: 0, name: 'A', values: [1, 2, 3], cat }]) + AXES)).data.categories).toEqual([
            'Jan 2020',
            'Feb 2020',
            'later',
        ]);
        const general = numRef('Sheet1!$A$2:$A$3', [2023, 2024.5]);
        expect(spec(space(bar([{ idx: 0, name: 'A', values: [1, 2], cat: general }]) + AXES)).data.categories).toEqual([
            '2023',
            '2024.5',
        ]);
    });

    test('a 1904 chart shifts its cached dates, categories and date values, into the 1900 system', () => {
        const cat = numRef('Sheet1!$A$2:$A$3', [42369, 42370], 'yyyy-mm-dd');
        const dates = bar([{ idx: 0, name: 'A', values: [42369, 2], cat }]);
        const dated = AXES.replace('formatCode="General" sourceLinked="1"', 'formatCode="yyyy-mm-dd" sourceLinked="0"');
        expect(spec(space(dates + dated, { before: '<c:date1904 val="0"/>' })).data).toMatchObject({
            categories: ['2015-12-31', '2016-01-01'],
            series: [{ values: [42369, 2] }],
        });
        expect(spec(space(dates + dated, { before: '<c:date1904 val="1"/>' })).data).toMatchObject({
            categories: ['2020-01-01', '2020-01-02'],
            series: [{ values: [42369 + 1462, 2 + 1462] }],
        });
        const plain = spec(space(dates + AXES, { before: '<c:date1904 val="1"/>' }));
        expect(plain.data.series[0].values).toEqual([42369, 2]);
    });

    test('a line chart of many series over a long group reads its group once', async () => {
        const series = Array.from({ length: MAX_CHART_SERIES }, (_, idx) => ser({ idx, name: `S${idx}`, values: [1] }));
        const filler = '<c:axId val="1"/>'.repeat(200_000);
        const root = parseOoxml(
            space(`<c:lineChart><c:grouping val="standard"/>${series.join('')}${filler}</c:lineChart>${AXES}`),
        );
        if (!root) throw new Error('no root');
        // The read walks the group's 200,000 children six times. Its marker flag looked up again for each of the 32
        // series walked them 37 times.
        const walked = await countCalls(
            2_700_000,
            (count) => count(spyOn(ooxml, 'ooxmlElements'), (_, found) => found.length),
            () => expect('spec' in readChart(root, { theme, data: 'cache', emuPerPx: EMU_PER_PX })).toBe(true),
        );
        expect(walked).toBeLessThan(2_700_000);
    });

    test('multi-level categories read their innermost level', () => {
        const cat = `<c:multiLvlStrRef><c:f>Sheet1!$A$2:$B$4</c:f><c:multiLvlStrCache><c:ptCount val="3"/><c:lvl>${pts(['Jan', 'Feb', 'Mar'])}</c:lvl><c:lvl>${pts(['Q1', null, null])}</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef>`;
        expect(spec(space(bar([{ idx: 0, name: 'A', values: [1, 2, 3], cat }]) + AXES)).data).toMatchObject({
            categories: ['Jan', 'Feb', 'Mar'],
        });
    });

    // A chart refused for its size is a kind Eigen draws, so its line names no kind.
    test('a cache past the point limit is no spec, and its declared count is never allocated', async () => {
        const huge = `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="3000000"/><c:pt idx="2999999"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>`;
        expect(read(space(huge + AXES, { head: title('Big') }))).toEqual({ unsupported: { title: 'Big', name: '' } });
        const noCount = huge.replace('<c:ptCount val="3000000"/>', '');
        expect(read(space(noCount + AXES))).toEqual({ unsupported: { title: '', name: '' } });
        // As cheap as reading a cache of one point; filling the declared count first costs dozens of times as much.
        const small = huge.replace('3000000', '1').replace('2999999', '0');
        const rounds = (chart: string) => () => {
            for (let i = 0; i < 500; i++) read(space(chart + AXES));
        };
        expect(await costRatio({ run: rounds(huge) }, { run: rounds(small) })).toBeLessThan(4);
    });

    test('more points in all than the limit, or more series than the limit, is no spec, and names no kind', () => {
        const half = Array.from({ length: MAX_CHART_POINTS / 2 + 1 }, (_, i) => i);
        expect(
            read(
                space(
                    bar([
                        { idx: 0, name: 'A', values: half },
                        { idx: 1, name: 'B', values: half },
                    ]) + AXES,
                ),
            ),
        ).toEqual({ unsupported: { title: '', name: '' } });
        const many = Array.from({ length: MAX_CHART_SERIES + 1 }, (_, idx) => ({ idx, name: `S${idx}`, values: [1] }));
        expect(read(space(bar(many) + AXES))).toEqual({ unsupported: { title: '', name: '' } });
        const max = Array.from({ length: MAX_CHART_SERIES }, (_, idx) => ({ idx, name: `S${idx}`, values: [1] }));
        expect(spec(space(bar(max) + AXES)).data.series).toHaveLength(MAX_CHART_SERIES);
    });

    test('an overlong label is cut to the limit rather than costing the chart', () => {
        const long = 'x'.repeat(5000);
        expect(spec(space(bar([{ idx: 0, name: long, values: [1] }]) + AXES)).data.series[0]?.name).toHaveLength(200);
    });
});

describe('the title', () => {
    const one = [{ idx: 0, name: 'Revenue', values: [1, 2, 3] }];

    test('rich text runs are joined, paragraphs by a space', () => {
        const rich =
            '<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Sales </a:t></a:r><a:r><a:t>2024</a:t></a:r></a:p><a:p><a:r><a:t>by region</a:t></a:r></a:p></c:rich></c:tx></c:title>';
        expect(spec(space(bar() + AXES, { head: rich })).title.text).toBe('Sales 2024 by region');
    });

    test("a title from a cell is the cell's cached text, its line breaks spaces as a rich title's", () => {
        const cell = `<c:title><c:tx>${strRef('Sheet1!$A$1', ['From cell'])}</c:tx></c:title>`;
        expect(spec(space(bar() + AXES, { head: cell })).title.text).toBe('From cell');
        const lines = `<c:title><c:tx>${strRef('Sheet1!$A$1', ['From\ncell'])}</c:tx></c:title>`;
        expect(spec(space(bar() + AXES, { head: lines })).title.text).toBe('From cell');
    });

    // The writer writes a title as rich text, which reads trimmed, so a title from a cell reads trimmed too.
    test('a title from a cell drops the spaces at its ends, as a rich title does, while a series name keeps them', () => {
        const cell = `<c:title><c:tx>${strRef('Sheet1!$A$1', [' From cell  '])}</c:tx></c:title>`;
        const named = bar([{ idx: 0, name: ' Plan ', values: [1] }]);
        const read = spec(space(named + AXES, { head: cell }));
        expect([read.title.text, read.data.series[0]?.name]).toEqual(['From cell', ' Plan ']);
    });

    test("a literal title's and a series name's line breaks are a space each, a Windows one too", () => {
        const named = bar([{ idx: 0, name: 'Plan&#13;&#10;2024', values: [1] }]);
        expect(spec(space(named + AXES)).data.series[0]?.name).toBe('Plan 2024');
        const literal = '<c:title><c:tx><c:v>From&#13;&#10;Excel&#13;old&#10;Mac</c:v></c:tx></c:title>';
        expect(spec(space(bar() + AXES, { head: literal })).title.text).toBe('From Excel old Mac');
    });

    test('a title with no text is the series name for one series, Chart Title for more', () => {
        const auto = '<c:title><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>';
        expect(spec(space(bar(one) + AXES, { head: auto })).title.text).toBe('Revenue');
        expect(spec(space(bar([{ idx: 0, values: [1] }]) + AXES, { head: auto })).title.text).toBe('');
        expect(spec(space(bar() + AXES, { head: auto })).title.text).toBe('Chart Title');
    });

    test('no title and an auto title not deleted shows the only series name', () => {
        expect(spec(space(bar(one) + AXES)).title.text).toBe('Revenue');
        expect(spec(space(bar([{ idx: 0, values: [1] }]) + AXES)).title.text).toBe('');
        expect(spec(space(bar() + AXES)).title.text).toBe('');
        expect(spec(space(bar(one) + AXES, { head: '<c:autoTitleDeleted val="1"/>' })).title.text).toBe('');
        expect(spec(space(bar(one) + AXES, { head: '<c:autoTitleDeleted/>' })).title.text).toBe('');
        expect(spec(space(bar(one) + AXES, { head: '' })).title.text).toBe('');
    });
});

describe('the axes, legend and blanks', () => {
    const axis = (title: string) =>
        `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

    test('value-axis bounds, titles and a format of its own', () => {
        const axes = `<c:catAx><c:axId val="1"/>${axis('Region')}</c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/><c:max val="100"/><c:min val="-5.5"/></c:scaling>${axis('Units')}<c:numFmt formatCode="0.0%" sourceLinked="0"/></c:valAx>`;
        expect(spec(space(bar() + axes))).toMatchObject({
            axes: {
                x: { title: { text: 'Region' } },
                y: {
                    title: { text: 'Units' },
                    scale: { min: -5.5, max: 100 },
                    gridlines: { visible: false },
                    labels: { format: '0.0%' },
                },
            },
        });
    });

    test("a format linked to its source is the first series' cache format", () => {
        const linked = bar([{ idx: 0, name: 'A', values: [1] }]).replace(
            '<c:formatCode>General',
            '<c:formatCode>#,##0',
        );
        expect(spec(space(linked + AXES)).axes.y.labels.format).toBe('#,##0');
        expect(spec(space(bar() + AXES)).axes.y.labels.format).toBeNull();
    });

    test('a date axis titles the categories', () => {
        const axes = AXES.replace('<c:catAx><c:axId val="1"/>', `<c:dateAx><c:axId val="1"/>${axis('When')}`).replace(
            '</c:catAx>',
            '</c:dateAx>',
        );
        expect(spec(space(bar() + axes)).axes.x.title.text).toBe('When');
    });

    test('legend positions; top right is right; none without a legend', () => {
        const legend = (pos: string) =>
            spec(space(bar() + AXES, { tail: `<c:legend>${pos}</c:legend>` })).legend.position;
        expect(legend('<c:legendPos val="t"/>')).toBeNull();
        expect(legend('<c:legendPos val="b"/>')).toBe('bottom');
        expect(legend('<c:legendPos val="l"/>')).toBe('left');
        expect(legend('<c:legendPos val="tr"/>')).toBe('right');
        expect(legend('')).toBe('right');
        expect(spec(space(bar() + AXES, { tail: '' })).legend.position).toBe('none');
    });

    // A legend where the type would draw one is the type's own, stored as null, so a Type switch brings the new one's.
    test("a legend at the type's own position reads null, automatic", () => {
        const legend = (plot: string, tail: string) => spec(space(plot + AXES, { tail })).legend.position;
        expect(legend(bar(), '<c:legend><c:legendPos val="t"/></c:legend>')).toBeNull();
        const pie = `<c:pieChart><c:varyColors val="1"/>${ser({ idx: 0, name: 'P', values: [1, 2, 3] })}</c:pieChart>`;
        expect(legend(pie, '')).toBeNull();
        expect(legend(pie, LEGEND)).toBe('right');
    });

    test('an axis the file deletes, or whose tick labels are none, is hidden', () => {
        const hide = (axis: string, element: string) =>
            AXES.replace(
                new RegExp(
                    `(<c:${axis}><c:axId val="\\d"/><c:scaling><c:orientation val="minMax"/></c:scaling>)<c:delete val="0"/>`,
                ),
                `$1${element}`,
            );
        const shown = spec(space(bar() + AXES));
        expect([shown.axes.x.visible, shown.axes.y.visible]).toEqual([true, true]);
        const deleted = spec(space(bar() + hide('catAx', '<c:delete val="1"/>')));
        expect([deleted.axes.x.visible, deleted.axes.y.visible]).toEqual([false, true]);
        expect(spec(space(bar() + hide('valAx', '<c:delete/>'))).axes.y.visible).toBe(false);
        const none = AXES.replace('<c:axPos val="l"/>', '<c:axPos val="l"/><c:tickLblPos val="none"/>');
        expect(spec(space(bar() + none)).axes.y.visible).toBe(false);
        expect(spec(space(bar())).axes.y.visible).toBe(true);
    });

    test('dispBlanksAs reads as blanks', () => {
        expect(spec(space(bar() + AXES).replace('val="gap"', 'val="span"')).chart.blanks).toBe('span');
        expect(spec(space(bar() + AXES).replace('<c:dispBlanksAs val="gap"/>', '')).chart.blanks).toBe('gap');
        expect(spec(space(bar() + AXES).replace('<c:dispBlanksAs val="gap"/>', '<c:dispBlanksAs/>')).chart.blanks).toBe(
            'zero',
        );
    });
});

describe('data labels', () => {
    const flags = (shown: Record<string, number>) =>
        Object.entries(shown)
            .map(([flag, on]) => `<c:${flag} val="${on}"/>`)
            .join('');
    const dLbls = (shown: Record<string, number>, inner = '') => `<c:dLbls>${inner}${flags(shown)}</c:dLbls>`;
    const shownBy = (read: ChartSpec) => read.data.series.map(({ id }) => read.series[id].labels.visible);
    // A bar group whose series carry `own` labels each, and the group `group` labels.
    const labelled = (own: string[], group = '', grouping = 'clustered') =>
        `<c:barChart><c:barDir val="col"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${own
            .map((extra, idx) => ser({ idx, name: `S${idx}`, values: [1, 2, 3], extra }))
            .join('')}${group}<c:axId val="1"/><c:axId val="2"/></c:barChart>`;

    test("a series shows its values when its own c:dLbls has c:showVal on, else as its group's say", () => {
        expect(shownBy(spec(space(labelled([dLbls({ showVal: 1 }), '']) + AXES)))).toEqual([true, false]);
        expect(shownBy(spec(space(labelled(['', ''], dLbls({ showVal: 1 })) + AXES)))).toEqual([true, true]);
        const deleted = '<c:dLbls><c:delete val="1"/></c:dLbls>';
        expect(shownBy(spec(space(labelled([deleted, ''], dLbls({ showVal: 1 })) + AXES)))).toEqual([false, true]);
        expect(shownBy(spec(space(labelled([dLbls({ showVal: 0 })], dLbls({ showVal: 1 })) + AXES)))).toEqual([false]);
    });

    test('c:dLbls without c:showVal, or with only a percent, a name or a category, shows no values', () => {
        const shows: Record<string, number>[] = [{}, { showPercent: 1 }, { showCatName: 1, showSerName: 1 }];
        for (const shown of shows) {
            expect(shownBy(spec(space(labelled([dLbls(shown)]) + AXES)))).toEqual([false]);
        }
        expect(shownBy(spec(space(labelled(['<c:dLbls><c:showVal/></c:dLbls>']) + AXES)))).toEqual([true]);
    });

    test("a point's own c:dLbl is ignored, whether it shows a value or deletes one", () => {
        const point = (inner: string) => `<c:dLbl><c:idx val="1"/>${inner}</c:dLbl>`;
        const shows = dLbls({ showVal: 0 }, point(flags({ showVal: 1 })));
        const deletes = dLbls({ showVal: 1 }, point('<c:delete val="1"/>'));
        expect(shownBy(spec(space(labelled([shows, deletes]) + AXES)))).toEqual([false, true]);
    });

    test('a line series reads its labels as a bar series does, and a pie reads none', () => {
        const line = `<c:lineChart><c:grouping val="standard"/>${ser({ idx: 0, name: 'T', values: [1, 2], extra: dLbls({ showVal: 1 }) })}<c:axId val="1"/><c:axId val="2"/></c:lineChart>`;
        expect(shownBy(spec(space(line + AXES)))).toEqual([true]);
        const pie = `<c:pieChart><c:varyColors val="1"/>${ser({ idx: 0, name: 'P', values: [1, 2], extra: dLbls({ showVal: 1 }) })}</c:pieChart>`;
        expect(shownBy(spec(space(pie)))).toEqual([false]);
    });

    test("a 100% stack's labels take the values' format, which in a docx or pptx is the value cache's, whatever its axis says", () => {
        const cached = (format: string, axis: string) =>
            space(
                labelled([dLbls({ showVal: 1 })], '', 'percentStacked').replace(
                    '<c:formatCode>General',
                    `<c:formatCode>${format}`,
                ) + AXES.replace('<c:numFmt formatCode="General" sourceLinked="1"/>', axis),
            );
        const linked = '<c:numFmt formatCode="0%" sourceLinked="1"/>';
        const own = '<c:numFmt formatCode="0%" sourceLinked="0"/>';
        expect(spec(cached('0%', linked)).axes.y.labels.format).toBe('0%');
        expect(spec(cached('#,##0', own)).axes.y.labels.format).toBe('#,##0');
        expect(
            spec(cached('General', '<c:numFmt formatCode="0.0%" sourceLinked="0"/>')).axes.y.labels.format,
        ).toBeNull();
    });
});

describe('markup compatibility, Strict and colour maps', () => {
    test("the Fallback of a choice the reader doesn't know is read", () => {
        const style = `<mc:AlternateContent><mc:Choice Requires="c14" xmlns:c14="http://schemas.microsoft.com/office/drawing/2007/8/2/chart"><c14:style val="102"/></mc:Choice><mc:Fallback><c:style val="2"/></mc:Fallback></mc:AlternateContent>`;
        const wrapped = `<mc:AlternateContent><mc:Choice Requires="c99" xmlns:c99="urn:x"><c99:legend/></mc:Choice><mc:Fallback><c:legend><c:legendPos val="b"/></c:legend></mc:Fallback></mc:AlternateContent>`;
        expect(spec(space(bar() + AXES, { before: style, tail: wrapped })).legend.position).toBe('bottom');
    });

    test('a Strict chart reads as its transitional twin, percentages too', () => {
        const fill = (lumMod: string) =>
            `<c:spPr><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="${lumMod}"/></a:schemeClr></a:solidFill></c:spPr>`;
        const series = (lumMod: string) => [{ idx: 0, name: 'A', values: [1, 2], extra: fill(lumMod) }];
        const strict = spec(space(bar(series('50%')) + AXES, { ns: STRICT }));
        expect(strict).toEqual(spec(space(bar(series('50000')) + AXES)));
        expect(colors(strict)).toEqual(['#203864']);
    });

    test("the chart's own colour map overrides the theme's", () => {
        const text = '<c:spPr><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></c:spPr>';
        const override =
            '<c:clrMapOvr bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
        const xml = space(bar([{ idx: 0, name: 'A', values: [1], extra: text }]) + AXES);
        expect(colors(spec(xml))).toEqual(['#000000']);
        expect(colors(spec(xml.replace('</c:chart>', `</c:chart>${override}`)))).toEqual(['#ffffff']);
    });
});

describe('range data for a workbook', () => {
    const SHEETS = new Map([
        ['Sheet1', 's1'],
        ["My 'Q' sheet", 's2'],
        ['A!B', 's3'],
        ['Лист1', 's4'],
    ]);
    const ranges = { ranges: (name: string) => SHEETS.get(name) };
    const byRange = (xml: string) => {
        const result = read(xml, ranges);
        if (!('spec' in result)) throw new Error(`unsupported: ${JSON.stringify(result.unsupported)}`);
        return result.spec;
    };

    test('refs become cell ranges through the sheet names; the caches are ignored', () => {
        expect(byRange(space(bar() + AXES)).data).toEqual({
            source: 'range',
            categories: { sheetId: 's1', row: [1, 3], column: [0, 0] },
            series: [
                {
                    id: 'x-0',
                    name: { sheetId: 's1', row: [0, 0], column: [1, 1] },
                    values: { sheetId: 's1', row: [1, 3], column: [1, 1] },
                },
                {
                    id: 'x-1',
                    name: { sheetId: 's1', row: [0, 0], column: [2, 2] },
                    values: { sheetId: 's1', row: [1, 3], column: [2, 2] },
                },
            ],
        });
    });

    test('a quoted sheet name, one holding a !, a non-Latin one, relative refs and a reversed range; #REF! is no range, and an unknown sheet reads the caches', () => {
        const series = (f: string) =>
            `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>Lit</c:v></c:tx><c:val><c:numRef><c:f>${f}</c:f></c:numRef></c:val></c:ser></c:barChart>`;
        const values = (f: string) => {
            const [first] = byRange(space(series(f) + AXES)).data.series;
            return first?.values;
        };
        expect(values("'My ''Q'' sheet'!C10:$C$2")).toEqual({ sheetId: 's2', row: [1, 9], column: [2, 2] });
        expect(values('Sheet1!$D$2:B2')).toEqual({ sheetId: 's1', row: [1, 1], column: [1, 3] });
        expect(values("'A!B'!$A$1:$A$3")).toEqual({ sheetId: 's3', row: [0, 2], column: [0, 0] });
        // Excel leaves a name of non-Latin letters unquoted.
        expect(values('Лист1!$B$2:$B$4')).toEqual({ sheetId: 's4', row: [1, 3], column: [1, 1] });
        expect(values('Sheet1!$XFD$1048576')).toEqual({
            sheetId: 's1',
            row: [1048575, 1048575],
            column: [16383, 16383],
        });
        expect(byRange(space(series('Nope!$B$2:$B$4') + AXES)).data.source).toBe('inline');
        expect(values('Sheet1!#REF!')).toBeNull();
        expect(byRange(space(series('Sheet1!B2') + AXES)).data.series[0]?.name).toBe('Lit');
    });

    test('a ref the model cannot hold, or a literal, reads the caches instead', () => {
        const series = (f: string) =>
            `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:f>${f}</c:f></c:numRef></c:val></c:ser></c:barChart>`;
        for (const f of ['(Sheet1!$B$2,Sheet1!$B$4)', 'Sheet1!$B:$B', 'Sheet1!$XFE$1', 'Sheet1!B0', 'B2:B4', '']) {
            expect(byRange(space(series(f) + AXES)).data.source).toBe('inline');
        }
        const literal = `<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>`;
        expect(byRange(space(literal + AXES)).data).toMatchObject({ source: 'inline', series: [{ values: [1] }] });
    });

    test('a pie over more cells than the spec holds slices for reads its caches, as a whole column does, and is no spec when they hold too many too', () => {
        const pie = (f: string, cache: string) =>
            space(
                `<c:pieChart><c:varyColors val="1"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:f>${f}</c:f>${cache}</c:numRef></c:val></c:ser></c:pieChart>`,
            );
        const cache = (count: number) =>
            `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${count}"/>${pts([1, 2, 3])}</c:numCache>`;
        for (const f of ['Sheet1!$B$1:$B$2001', 'Sheet1!$B$1:$B$1048576']) {
            expect(byRange(pie(f, cache(3))).data).toMatchObject({ source: 'inline', series: [{ values: [1, 2, 3] }] });
            expect(read(pie(f, ''), ranges)).toEqual(read(pie('Sheet1!$B:$B', ''), ranges));
            expect('unsupported' in read(pie(f, cache(2001)), ranges)).toBe(true);
        }
    });

    // The sheet draws a row or a column of values or categories, never an area.
    test('a values or categories ref over more than one row and column reads the caches', () => {
        const head = title('Sales');
        const areaValues = space(bar().replace('Sheet1!$B$2:$B$4', 'Sheet1!$B$2:$C$4') + AXES, { head });
        const cat = strRef('Sheet1!$A$2:$B$4', CATEGORIES);
        const areaCategories = space(bar([{ idx: 0, name: 'A', values: [1, 2, 3], cat }]) + AXES, { head });
        for (const xml of [areaValues, areaCategories]) {
            const cached = read(xml);
            expect('spec' in cached && cached.spec.title.text).toBe('Sales');
            expect(read(xml, ranges)).toEqual(cached);
        }
    });

    test('a horizontal bar chart over ranges reads, its axis minMax', () => {
        const flipped = byRange(space(bar(TWO_SERIES, { dir: 'bar' }) + AXES));
        expect(flipped.axes.x.scale.reversed).toBe(false);
        expect(flipped.data.categories).toEqual({ sheetId: 's1', row: [1, 3], column: [0, 0] });
    });

    test('an empty c:cat or c:val names no cells', () => {
        const empty = `<c:lineChart><c:ser><c:idx val="0"/><c:order val="0"/><c:cat/><c:val/></c:ser></c:lineChart>`;
        expect(byRange(space(empty + AXES)).data).toMatchObject({ categories: null, series: [{ values: null }] });
    });

    test('multi-level categories take their innermost column', () => {
        const cat = `<c:multiLvlStrRef><c:f>Sheet1!$A$2:$B$4</c:f></c:multiLvlStrRef>`;
        expect(byRange(space(bar([{ idx: 0, name: 'A', values: [1, 2, 3], cat }]) + AXES)).data.categories).toEqual({
            sheetId: 's1',
            row: [1, 3],
            column: [1, 1],
        });
    });

    test("a pie's points cover its value range", () => {
        const pie = `<c:pieChart><c:varyColors val="1"/>${ser({ idx: 0, name: 'P', values: [1, 2, 3] })}</c:pieChart>`;
        const points = Object.fromEntries(ACCENTS.slice(0, 3).map((color, i) => [i, { color }]));
        expect(byRange(space(pie)).points).toEqual({ 'x-0': points });
    });
});

describe('the chart part an r:id names', () => {
    const CHART = 'http://purl.oclc.org/ooxml/officeDocument/relationships/chart';
    const root = parseOoxml(space(bar() + AXES)) ?? undefined;
    const rels = new Map<string, Relationship>([
        ['rId1', { type: CHART, target: 'word/charts/chart1.xml' }],
        ['rId2', { type: CHART, target: 'word/charts/chart2.xml' }],
        ['rId3', { type: CHART, target: 'word/media/chart1.xml' }],
        ['rId4', { type: `${CHART}UserShapes`, target: 'word/charts/chart1.xml' }],
        ['rId5', { type: CHART, target: 'word/charts/chart1.xml', external: true }],
        ['rId6', { type: CHART, target: 'word/charts/damaged.xml' }],
        ['rId7', { type: CHART, target: 'word/charts/huge.xml' }],
    ]);
    const pkg = {
        part: (path: string): XmlElement | undefined => {
            if (path.endsWith('damaged.xml')) throw new XmlError('malformed');
            if (path.endsWith('huge.xml')) throw new ApiError(413, 'Too large');
            return path === 'word/charts/chart1.xml' ? root : undefined;
        },
        contentTypeOf: (path: string) => (path.endsWith('chart2.xml') ? 'application/xml' : CHART_CONTENT_TYPE),
    };
    const part = (id: string | undefined) => chartPart(pkg, rels, id, 'word/charts/');

    test("is the chart relationship's part under the format's charts folder, of the chart content type", () => {
        expect(part('rId1')).toBe(root);
        for (const id of ['rId2', 'rId3', 'rId4', 'rId5', 'rId8', undefined])
            expect([id, part(id)]).toEqual([id, undefined]);
    });

    test('a damaged part is none; a part past the parse budget refuses the file', () => {
        expect(part('rId6')).toBeUndefined();
        expect(() => part('rId7')).toThrow('Too large');
    });
});

describe('the cost of reading a chart', () => {
    const cost = (xml: string) => {
        const root = parseOoxml(xml);
        if (!root) throw new Error('no root');
        return chartCost(root);
    };
    const chartSpace = (inner: string) => `<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}">${inner}</c:chartSpace>`;

    test("is the part's elements and, per series and two more, the longest cache's declared or last point", () => {
        expect(cost(chartSpace('<c:ser/><c:ser/><c:ptCount val="10"/>'))).toBe(4 + (2 + 2) * 10);
        expect(cost(chartSpace('<c:ser/><c:pt idx="99"/><a:ptCount val="500"/>'))).toBe(4 + (1 + 2) * 100);
        expect(cost(chartSpace('<a:p/>'))).toBe(2);
    });

    test('counts no more series or points than the spec can hold', () => {
        const series = '<c:ser/>'.repeat(MAX_CHART_SERIES + 5);
        expect(cost(chartSpace(`${series}<c:ptCount val="1000000000"/>`))).toBe(
            MAX_CHART_SERIES + 7 + (MAX_CHART_SERIES + 2) * MAX_CHART_POINTS,
        );
    });
});

describe('a chart with no spec, in words', () => {
    test('names its kind and keeps its title; one with no name is a chart', () => {
        expect(droppedChart({ title: 'Spread', name: 'Scatter' })).toEqual(['Scatter chart not imported', 'Spread']);
        expect(droppedChart({ title: '', name: '' })).toEqual([CHART_NOT_IMPORTED]);
    });
});

describe("the chart area's look, as Office draws it", () => {
    const look = (xml: string, host: ChartHost = 'xlsx') => {
        const root = parseOoxml(xml);
        if (!root) throw new Error('no root');
        return readChartPartLook(root, { theme, emuPerPx: 9525, host });
    };
    const corners = (before: string) => look(space(bar(), { before })).corners;
    // A bar chart whose chart area has the shape properties `shape`.
    const area = (shape: string) => space(bar()).replace('</c:chartSpace>', `${shape}</c:chartSpace>`);

    test('c:roundedCorners val 0 reads straight; val 1, no val or no element reads curved, as Excel draws one', () => {
        expect(corners('<c:roundedCorners val="0"/>')).toBe('straight');
        expect(corners('<c:roundedCorners val="1"/>')).toBe('curved');
        expect(corners('<c:roundedCorners/>')).toBe('curved');
        expect(corners('')).toBe('curved');
    });

    test("a part that states no border draws Excel's and Word's 0.75 pt light gray one, and none on a slide", () => {
        for (const shape of ['', '<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></c:spPr>']) {
            const xml = area(shape);
            expect(look(xml, 'xlsx')).toMatchObject({ strokeColor: '#d9d9d9', strokeWidth: 1 });
            expect(look(xml, 'docx')).toMatchObject({ strokeColor: '#d9d9d9', strokeWidth: 1 });
            expect(look(xml, 'pptx')).toMatchObject({ strokeColor: TRANSPARENT_COLOR, strokeWidth: 1 });
        }
    });

    test("a border of the part's own is read, a width without a colour drawn in the automatic one", () => {
        const border = (line: string) => area(`<c:spPr>${line}</c:spPr>`);
        const red = '<a:ln w="19050"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln>';
        expect(look(border(red), 'pptx')).toMatchObject({ strokeColor: '#ff0000', strokeWidth: 2 });
        expect(look(border('<a:ln><a:noFill/></a:ln>'), 'xlsx').strokeColor).toBe(TRANSPARENT_COLOR);
        expect(look(border('<a:ln w="19050"/>'), 'xlsx')).toMatchObject({ strokeColor: '#d9d9d9', strokeWidth: 2 });
    });

    test("an unfilled series with a line reads as no series fill, its colour its line's; a pattern reads solid", () => {
        const unfilled =
            '<c:spPr><a:noFill/><a:ln w="28575"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln></c:spPr>';
        const plot = bar([{ idx: 0, name: 'Plan', values: [1, 2, 3], extra: unfilled }]);
        expect(look(space(plot))).toMatchObject({ seriesFillStyle: 'none', seriesStrokeWidth: 3 });
        expect(colors(spec(space(plot)))).toEqual(['#112233']);
        const hidden = '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>';
        const pattern =
            '<c:spPr><a:pattFill prst="pct5"><a:fgClr><a:srgbClr val="FF0000"/></a:fgClr></a:pattFill></c:spPr>';
        for (const extra of [hidden, pattern, '']) {
            const series = bar([{ idx: 0, name: 'Plan', values: [1, 2, 3], extra }]);
            expect(look(space(series)).seriesFillStyle).toBe('solid');
        }
    });

    test('an unfilled line series with a drawn line reads solid, since its line is its look; an unfilled bar reads none', () => {
        const unfilled =
            '<c:spPr><a:noFill/><a:ln w="28575"><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:ln></c:spPr>';
        const series = ser({ idx: 0, name: 'Trend', values: [1, 2, 3], extra: unfilled });
        const line = `<c:lineChart><c:grouping val="standard"/>${series}<c:axId val="1"/><c:axId val="2"/></c:lineChart>`;
        expect(look(space(line + AXES)).seriesFillStyle).toBe('solid');
        expect(look(space(bar([{ idx: 0, name: 'Plan', values: [1, 2, 3], extra: unfilled }]))).seriesFillStyle).toBe(
            'none',
        );
    });

    test("a bar chart whose series state no line width reads its series width as its axes'", () => {
        const axis = '<c:spPr><a:ln w="28575"/></c:spPr>';
        const plot = `${bar()}${AXES.replace('<c:crossAx val="2"/>', `${axis}<c:crossAx val="2"/>`)}`;
        expect(look(space(plot))).toMatchObject({ axisWidth: 3, seriesStrokeWidth: 3 });
    });
});
