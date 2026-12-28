import { describe, expect, test } from 'bun:test';
import {
    chartColor,
    DEFAULT_CHART_SERIES_STYLE,
    FLAT_CHART_LOOK,
    GRIDLINE_OPACITY,
    parseChartSpec,
    readChartSpec,
} from '@workspace/lib/charts';
import type { CellRangeRef, ChartLook, ChartSeriesStyle, ChartSpec, ChartType } from '@workspace/lib/types/chart';
import { CHART_STACKINGS } from '@workspace/lib/types/chart';
import { serializeFill, solidFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import { isChartSimplified, writeChart } from '../../lib/odf/odf-chart-writer';
import { fileSample, readObject } from '../fixtures/odf-charts';
import { present } from '../wait-test-helpers';

const FRAME = { width: 600, height: 371, ptPerPx: 0.75 };
const NAMES = new Map([
    ['s1', 'Data'],
    ['s2', "Bob's <sheet>"],
]);

const parsed = (spec: unknown): ChartSpec => present(parseChartSpec(JSON.stringify(spec)), 'the parsed spec');

function styled(spec: ChartSpec, id: string, style: Partial<ChartSeriesStyle>): ChartSpec {
    return parsed({
        ...spec,
        series: { ...spec.series, [id]: { ...DEFAULT_CHART_SERIES_STYLE, ...spec.series[id], ...style } },
    });
}

const ref = (row: [number, number], column: [number, number], sheetId = 's1'): CellRangeRef => ({
    sheetId,
    row,
    column,
});

function inSheet(spec: ChartSpec): ChartSpec {
    const [first, second] = spec.data.series.map(({ id }) => id);
    return parsed({
        ...spec,
        data: {
            source: 'range',
            categories: ref([1, 3], [0, 0]),
            series: [
                { id: first, name: ref([0, 0], [1, 1]), values: ref([1, 3], [1, 1]) },
                ...(second ? [{ id: second, name: 'Plan & "more"', values: ref([1, 3], [2, 2], 's2') }] : []),
            ],
        },
    });
}

function xmlOf(spec: ChartSpec, look = FLAT_CHART_LOOK): string {
    const shown = { categories: ['a', 'b', 'c'], series: [{ id: 'x-0', name: 'n', values: [1, 2, 3] }] };
    return writeChart(spec, { look, frame: FRAME, ranges: (id) => NAMES.get(id), shown });
}

function back(spec: ChartSpec) {
    const ranges = (name: string) => [...NAMES].find(([, written]) => written === name)?.[0];
    return specIn(xmlOf(spec), spec.data.source === 'inline' ? 'table' : { ranges });
}

function specIn(xml: string, data: NonNullable<Parameters<typeof readObject>[1]>['data']) {
    const read = readObject(xml, { data });
    if (!('parts' in read)) throw new Error(`refused as ${read.unsupported.name}`);
    return { spec: present(readChartSpec(read.parts).spec, 'the spec'), simplified: read.simplified };
}

// Each through the parser, as a stored one is.
const fields = (specs: [name: string, spec: object][]) =>
    specs.map(([name, spec]): [string, ChartSpec] => [name, parsed(spec)]);

const column = fileSample('column');
const { x, y } = column.axes;

const FIELDS = fields([
    ...(['column', 'bar', 'line', 'area', 'pie', 'combo'] as const).map((preset): [string, object] => [
        preset,
        fileSample(preset),
    ]),
    ...(['column', 'area'] as const).flatMap((type) =>
        CHART_STACKINGS.map((stacking): [string, object] => {
            const spec = fileSample(type);
            const plots = { ...spec.plots, [type]: { ...spec.plots[type], stacking } };
            return [`${type} stacked ${stacking}`, { ...spec, plots }];
        }),
    ),
    ['a title', { ...column, title: { text: 'Sales  & <costs>' } }],
    ...(['top', 'bottom', 'left', 'right', 'none'] as const)
        .filter((position) => position !== 'top')
        .map((position): [string, object] => [`legend ${position}`, { ...column, legend: { position } }]),
    ...(['gap', 'zero', 'span'] as const).map((blanks): [string, object] => [
        `blanks ${blanks}`,
        { ...column, chart: { ...column.chart, blanks } },
    ]),
    ['a font', { ...column, chart: { ...column.chart, fontFamily: 'Source Serif' } }],
    [
        'the category axis',
        {
            ...column,
            axes: {
                ...column.axes,
                x: {
                    ...x,
                    title: { text: 'Region' },
                    visible: false,
                    scale: { ...x.scale, reversed: true, placement: 'onTicks' },
                },
            },
        },
    ],
    [
        'the value axis',
        {
            ...column,
            axes: {
                ...column.axes,
                y: {
                    ...y,
                    title: { text: 'Euro' },
                    visible: false,
                    gridlines: { visible: false },
                    scale: { ...y.scale, min: -5, max: 12.5 },
                    labels: { format: '#,##0.00' },
                },
            },
        },
    ],
    ['a color with alpha', styled(column, 'x-1', { color: '#11223380' })],
    ['labels', styled(column, 'x-1', { labels: { visible: true } })],
    ['markers', styled(fileSample('line'), 'x-0', { marker: { visible: true } })],
    [
        'curves',
        parsed({
            ...fileSample('line'),
            series: Object.fromEntries(
                fileSample('line').data.series.map(({ id }) => [
                    id,
                    { ...DEFAULT_CHART_SERIES_STYLE, line: { smooth: true, widthPx: null } },
                ]),
            ),
        }),
    ],
    ['a width of its own', styled(fileSample('line'), 'x-1', { line: { smooth: false, widthPx: 6 } })],
    [
        'a hidden line',
        styled(fileSample('line'), 'x-1', {
            color: '#112233',
            line: { smooth: false, widthPx: 0 },
            marker: { visible: true },
        }),
    ],
    ['two axes', styled(fileSample('combo'), 'x-0', { yAxis: 'y2' })],
    [
        'every series on the second axis',
        {
            ...column,
            axes: { ...column.axes, y: { ...y, title: { text: '' } } },
            series: Object.fromEntries(
                column.data.series.map(({ id }) => [id, { ...DEFAULT_CHART_SERIES_STYLE, yAxis: 'y2' }]),
            ),
        },
    ],
    ['slices', { ...fileSample('pie'), points: { 'x-0': { 1: { color: '#abcdef' } } } }],
    [
        'a series without values',
        {
            ...column,
            data: {
                ...column.data,
                series: column.data.series.map((item, i) => (i > 0 ? item : { ...item, values: [] })),
            },
        },
    ],
    ['no series', parsed({ ...column, data: { source: 'inline', categories: ['a'], series: [] }, series: {} })],
    [
        'a pie without series',
        { ...fileSample('pie'), data: { source: 'inline', categories: [], series: [] }, series: {} },
    ],
]);

describe('writeChart', () => {
    test.each(FIELDS)('%s reads back as itself', (_, spec) => {
        expect(back(spec)).toEqual({ spec: parsed(spec), simplified: false });
    });

    test.each(FIELDS.filter(([, { data }]) => data.series.length > 0))(
        "%s of a sheet's cells reads back as itself",
        (_, spec) => {
            const ofCells = inSheet(spec);
            expect(back(ofCells)).toEqual({ spec: ofCells, simplified: false });
        },
    );

    test('numbers of its own read back, blanks and uneven lengths too, a point past the categories under a blank one', () => {
        const spec = parsed({
            ...column,
            data: {
                source: 'inline',
                categories: ['North  ', ' a & <b>'],
                series: [
                    { id: 'x-0', name: 'One', values: [1.5, null, -6e-7] },
                    { id: 'x-1', name: '', values: [2] },
                ],
            },
        });
        expect(back(spec).spec.data).toEqual({
            source: 'inline',
            categories: ['North  ', ' a & <b>', ''],
            series: [
                { id: 'x-0', name: 'One', values: [1.5, null, -6e-7] },
                { id: 'x-1', name: 'Series2', values: [2] },
            ],
        });
    });

    test('a series beside longer ones takes no cell for the points it lacks, and each keeps its place', () => {
        const blanks: (number | null)[] = Array.from({ length: 1000 }, () => null);
        const lengths = [0, 3, 1000, 1, 3];
        const data = {
            source: 'inline' as const,
            categories: Array.from({ length: 1000 }, (_, i) => `${i}`),
            series: lengths.map((length, i) => ({ id: `x-${i}`, name: `${i}`, values: blanks.slice(0, length) })),
        };
        const spec = parsed({ ...column, data });
        const cells = 1 + lengths.length + 1000 + lengths.reduce((sum, length) => sum + length, 0);
        expect(xmlOf(spec).match(/<table:table-cell/g)).toHaveLength(cells);
        expect(back(spec).spec.data).toEqual(data);
    });

    test('the cells of a sheet the file has none of read back as deleted, and a chart in a sheet has no table', () => {
        const spec = inSheet(column);
        const xml = writeChart(spec, {
            look: FLAT_CHART_LOOK,
            frame: FRAME,
            ranges: (id) => (id === 's1' ? 'Data' : undefined),
        });
        const { spec: read } = specIn(xml, { ranges: () => 's1' });
        expect(read.data.series[1]).toMatchObject({ name: 'Plan & "more"', values: null });
        expect(xml).not.toContain('table:table');
    });

    test("a pie names the slices of a sheet's cells by the palette", () => {
        const xml = xmlOf(inSheet(fileSample('pie')));
        expect(xml.match(/<chart:data-point /g)).toHaveLength(3);
        for (const i of [0, 1, 2]) expect(xml).toContain(`draw:fill-color="${chartColor(i)}"`);
    });
});

describe('what LibreOffice needs to draw it as Eigen does', () => {
    // The style the first such element wears.
    const styleOf = (xml: string, element: string) => {
        const name = xml.match(new RegExp(`<${element}[^>]*? chart:style-name="([^"]*)"`))?.[1];
        return xml.match(new RegExp(`<style:style style:name="${name}".*?</style:style>`))?.[0];
    };
    const [Y, Y2] = ['chart:name="primary-y"', 'chart:name="secondary-y"'].map((name) => `chart:axis[^>]*? ${name}`);
    const pie = fileSample('pie');
    const twoAxes = styled(fileSample('combo'), 'x-1', { yAxis: 'y2' });
    const back = { ...twoAxes, axes: { ...twoAxes.axes, x: { ...x, scale: { ...x.scale, reversed: true } } } };
    const shares = parsed({
        ...column,
        plots: { ...column.plots, column: { stacking: 'percent' } },
        axes: { ...column.axes, y: { ...y, title: { text: 'Share' }, labels: { format: '#,##0.00' } } },
    });
    const labeled = styled(fileSample('line'), 'x-0', { labels: { visible: true } });

    test.each<[string, ChartSpec, string, string]>([
        ['slices run with the clock', pie, Y, 'chart:reverse-direction="true"'],
        ['from the top', pie, 'chart:plot-area', 'chart:angle-offset="90"'],
        [
            'columns on two axes stand beside each other',
            twoAxes,
            'chart:plot-area',
            'chart:group-bars-per-axis="false"',
        ],
        ['the cells of hidden rows are plotted', column, 'chart:plot-area', 'chart:include-hidden-cells="true"'],
        ['the first axis stands where the categories start', twoAxes, Y, 'chart:axis-position="start"'],
        ['the second at their end', twoAxes, Y2, 'chart:axis-position="end"'],
        ['and they swap when the categories run back', back, Y, 'chart:axis-position="end"'],
        ['so the second is at the start', back, Y2, 'chart:axis-position="start"'],
        ['stacked columns lie on each other', shares, Y, 'chart:overlap="100"'],
        ['an axis title reads upward', shares, `${Y}[^>]*><chart:title`, 'style:rotation-angle="90"'],
        ['a gridline is as faint as Eigen draws it', column, 'chart:grid', `svg:stroke-opacity="${GRIDLINE_OPACITY}%"`],
        ['a line’s label stands above its point', labeled, 'chart:series', 'chart:label-position="top"'],
        ['a format is the axis’ own', shares, Y, 'chart:link-data-style-to-source="false"'],
    ])('%s', (_, spec, element, expected) => {
        expect(styleOf(xmlOf(spec), element)).toContain(expected);
    });

    test('an axis of shares is labeled in percent, whatever the values’ format', () => {
        const xml = xmlOf(shares);
        const format = styleOf(xml, Y)?.match(/style:data-style-name="([^"]*)"/)?.[1];
        expect(xml).toContain(`<number:percentage-style style:name="${format}"`);
    });

    test('a chart in a sheet is linked to the file around it, and any other to itself', () => {
        const linkOf = (spec: ChartSpec) => xmlOf(spec).match(/<chart:chart [^>]*xlink:href="([^"]*)"/)?.[1];
        expect([linkOf(inSheet(column)), linkOf(column)]).toEqual(['..', '.']);
    });

    test('a name in quotes doubles its own, and lost cells are spelled so that no others are read', () => {
        const xml = writeChart(inSheet(column), { look: FLAT_CHART_LOOK, frame: FRAME, ranges: () => undefined });
        expect(xml).toContain('loext:label-string="&quot;Plan &amp; &quot;&quot;more&quot;&quot;&quot;"');
        expect(xml).toContain('chart:values-cell-range-address="#REF!.#REF!#REF!"');
        expect(xml).toContain('chart:label-cell-address="#REF!.#REF!#REF!"');
    });
});

describe('the look', () => {
    const lookOf = (type: ChartType, look: ChartLook) => readObject(xmlOf(fileSample(type), look));
    const own: ChartLook = {
        ...FLAT_CHART_LOOK,
        fill: solidFill('#ffeedd80'),
        strokeColor: '#112233',
        strokeWidth: 3,
        color: '#445566',
        axisColor: '#778899',
        axisWidth: 1.5,
        seriesFillStyle: 'none',
        seriesStrokeWidth: 4,
    };

    test.each([
        ['flat', FLAT_CHART_LOOK],
        ['its own', own],
        ['hidden axes', { ...own, axisColor: TRANSPARENT_COLOR }],
        ['solid with a width no bar draws', { ...own, seriesFillStyle: 'solid' as const }],
    ])('%s reads back as itself', (_, look) => {
        const { seed: _seed, ...rest } = look;
        expect(lookOf('column', look)).toMatchObject({ look: rest });
    });
});

describe('isChartSimplified', () => {
    const mixed = fileSample('combo');
    const formatted = (format: string) => ({ ...column, axes: { ...column.axes, y: { ...y, labels: { format } } } });
    test.each([
        ['a flat chart', column, FLAT_CHART_LOOK, false],
        ['a plain format', formatted('#,##0.00'), FLAT_CHART_LOOK, false],
        ['a format OpenDocument has none of', formatted('0;0;0;0;0'), FLAT_CHART_LOOK, true],
        [
            'some lines curved',
            styled(fileSample('line'), 'x-0', { line: { smooth: true, widthPx: null } }),
            FLAT_CHART_LOOK,
            true,
        ],
        [
            'the only line curved',
            styled(mixed, 'x-1', { line: { smooth: true, widthPx: null } }),
            FLAT_CHART_LOOK,
            false,
        ],
        ['a sketch', column, { ...FLAT_CHART_LOOK, roughness: 1 }, true],
        ['round corners nothing shows', column, { ...FLAT_CHART_LOOK, corners: 'curved' as const }, false],
        ['round corners', column, { ...FLAT_CHART_LOOK, corners: 'curved' as const, fill: solidFill('#ffffff') }, true],
        [
            'a gradient',
            column,
            {
                ...FLAT_CHART_LOOK,
                fill: serializeFill({ type: 'gradient', from: '#ffffff', to: '#000000', angle: 0, style: 'solid' }),
            },
            true,
        ],
        ['dashed axes', column, { ...FLAT_CHART_LOOK, axisStyle: 'dashed' as const }, true],
    ])('%s', (_, spec, look, expected) => {
        expect(isChartSimplified(spec, look)).toBe(expected);
    });

    test('columns and areas stacked two ways', () => {
        const spec = styled({ ...column, plots: { ...column.plots, column: { stacking: 'stacked' } } }, 'x-1', {
            type: 'area',
        });
        expect(isChartSimplified(spec, FLAT_CHART_LOOK)).toBe(true);
    });

    test.each([
        [{ angle: 0, opacity: 100 }, false],
        [{ angle: 10, opacity: 100 }, true],
        [{ angle: 0, opacity: 50 }, true],
    ])('a layer of %p', (layer, expected) => {
        expect(isChartSimplified(column, FLAT_CHART_LOOK, layer)).toBe(expected);
    });
});
