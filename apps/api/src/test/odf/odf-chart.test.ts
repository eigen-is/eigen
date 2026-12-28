import { describe, expect, spyOn, test } from 'bun:test';
import { FLAT_CHART_LOOK, readChartSpec } from '@workspace/lib/charts';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { CellRangeRef, ChartLook, ChartPlacement, ChartSpec } from '@workspace/lib/types/chart';
import { solidFill } from '@workspace/lib/vector';
import { parseXml } from '../../lib/core/xml';
import { odfCharts } from '../../lib/odf/odf-chart';
import * as odfText from '../../lib/odf/text';
import { XMLNS } from '../fixtures/odf';
import type { ChartParts } from '../fixtures/odf-charts';
import {
    axis,
    cell,
    chartContent,
    chartEntry,
    chartPackage,
    chartStyle,
    chartTable,
    manifestPart,
    NUMBERS,
    readObject,
    row,
    series,
} from '../fixtures/odf-charts';
import { countXmlScans } from '../fixtures/xml-scans';
import { present } from '../wait-test-helpers';

// Charts as other programs write them. What Eigen writes reads back in odf-chart-writer.test.ts.

const HUGE = '2000000000';
const values = (range: string) => `chart:values-cell-range-address="${range}"`;
const B = values('local-table.$B$2:.$B$3');
const C = values('local-table.$C$2:.$C$3');
const plotStyle = (chart: string) => chartStyle('plot', chart);
const sheets = { ranges: (name: string) => ({ Data: 's1', "Bob's": 's2' })[name] };

type ChartData = Parameters<typeof odfCharts>[1]['data'];
const read = (parts: ChartParts, data?: ChartData) => readObject(chartContent(parts), { data });

function specOf(parts: ChartParts, data?: ChartData): ChartSpec {
    const found = read(parts, data);
    if (!('parts' in found)) throw new Error(`refused as ${found.unsupported.name}`);
    return present(readChartSpec(found.parts).spec, 'the spec');
}

const inline = (parts: ChartParts) => {
    const { data } = specOf(parts);
    return data.source === 'inline'
        ? { categories: data.categories, series: data.series.map(({ name, values: own }) => [name, ...(own ?? [])]) }
        : undefined;
};

describe('a kind Eigen has none of is refused by its name', () => {
    const two = series(B) + series(C);
    test.each<[string, ChartParts, string]>([
        ['a ring', { kind: 'chart:ring' }, 'Doughnut'],
        ['a scatter', { kind: 'chart:scatter' }, 'Scatter'],
        ['a bubble', { kind: 'chart:bubble' }, 'Bubble'],
        ['a stock', { kind: 'chart:stock' }, 'Stock'],
        ['a surface', { kind: 'chart:surface' }, 'Surface'],
        ['a radar', { kind: 'chart:radar' }, 'Radar'],
        ['a filled radar', { kind: 'chart:filled-radar' }, 'Filled Radar'],
        ['one of another program', { kind: 'ooo:com.sun.star.chart2.X' }, ''],
        ['a ring among columns', { plot: series(B) + series(`${C} chart:class="chart:ring"`) }, 'Combo'],
        ['a pie among columns', { plot: series(B) + series(`${C} chart:class="chart:circle"`) }, 'Combo'],
        [
            'stacked lines with depth',
            { kind: 'chart:line', styles: plotStyle('chart:stacked="true" chart:three-dimensional="true"') },
            '3-D Stacked Line',
        ],
        ['stacked lines', { kind: 'chart:line', styles: plotStyle('chart:stacked="true"') }, 'Stacked Line'],
        ['shares as lines', { kind: 'chart:line', styles: plotStyle('chart:percentage="true"') }, '100% Stacked Line'],
        [
            'bars on two axes',
            {
                plot: series(B) + series(`${C} chart:attached-axis="secondary-y"`),
                styles: plotStyle('chart:vertical="true"'),
            },
            'Clustered Bar',
        ],
        [
            'a logarithmic axis',
            { plot: axis('y', '', 'chart:style-name="y"') + two, styles: chartStyle('y', 'chart:logarithmic="true"') },
            'Clustered Column',
        ],
        [
            'an axis that runs back',
            {
                plot: axis('y', '', 'chart:style-name="y"') + two,
                styles: chartStyle('y', 'chart:reverse-direction="true"'),
            },
            'Clustered Column',
        ],
        [
            'a second category axis that shows',
            { plot: axis('x') + axis('x', '', 'chart:name="secondary-x"') + two },
            'Clustered Column',
        ],
        [
            'a hidden second category axis that runs back alone',
            {
                plot: axis('x') + axis('x', '', 'chart:name="secondary-x" chart:style-name="back"') + two,
                styles: chartStyle('back', 'chart:reverse-direction="true" chart:visible="false"'),
            },
            'Clustered Column',
        ],
    ])('%s', (_, parts, name) => {
        const title = 'Sales';
        expect(read({ ...parts, title })).toEqual({ unsupported: { title, name } });
        expect(read({ ...parts, title }, sheets)).toEqual({ unsupported: { title, name } });
    });

    test.each(['chart:bar', 'chart:line', 'chart:area'])(
        '%s with its series behind each other in depth is the flat one, and counts nothing',
        (kind) => {
            const styles = plotStyle('chart:three-dimensional="true" chart:deep="true"');
            const deep = read({ kind, styles });
            expect(deep).toHaveProperty('simplified', false);
            expect(deep).toEqual(read({ kind }));
        },
    );
});

describe('what a chart says of itself', () => {
    const named = (name: string) => `chart:name="${name}"`;
    const styled = (name: string) => `chart:style-name="${name}"`;
    const red = chartStyle('red', '', 'draw:fill="solid" draw:fill-color="#ff0000"');
    const pie = (points: string, styles = red): ChartParts => ({
        kind: 'chart:circle',
        plot: series(B, points),
        styles,
    });
    const onSecond = `${C} chart:attached-axis="secondary-y"`;
    const percent = `<number:percentage-style style:name="P"><number:number number:decimal-places="0" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>`;
    const inPercent = (name: string, chart = '') =>
        percent + chartStyle(name, chart).replace('style:family', 'style:data-style-name="P" style:family');
    const slices = (spec: ChartSpec) => spec.points['x-0'];
    const firstStyle = (spec: ChartSpec) => spec.series['x-0'];

    test.each<[string, ChartParts, (spec: ChartSpec) => unknown, unknown]>([
        [
            'a point that repeats is that many slices',
            pie(`<chart:data-point chart:repeated="2"/><chart:data-point ${styled('red')}/>`),
            slices,
            { 2: { color: '#ff0000' } },
        ],
        [
            'a colored one colors each',
            pie(`<chart:data-point chart:repeated="2" ${styled('red')}/>`),
            slices,
            { 0: { color: '#ff0000' }, 1: { color: '#ff0000' } },
        ],
        [
            'an unfilled slice shows its outline',
            pie(
                `<chart:data-point ${styled('line')}/>`,
                chartStyle('line', '', 'draw:fill="none" draw:stroke="solid" svg:stroke-color="#00ff00"'),
            ),
            slices,
            { 0: { color: '#00ff00' } },
        ],
        [
            'a pie keeps the labels Eigen draws',
            pie('', chartStyle('plot', 'chart:data-label-number="value"')),
            (spec) => firstStyle(spec).labels.visible,
            false,
        ],
        [
            'an axis linked to its cells shows the format it saved',
            {
                plot: axis('y', '', styled('y')) + series(B),
                styles: inPercent('y', 'chart:link-data-style-to-source="true"'),
            },
            (spec) => spec.axes.y.labels.format,
            '0%',
        ],
        [
            'an axis of shares shows its series’ format, and one of lines alone its own',
            {
                plot:
                    axis('y', '', styled('y')) +
                    axis('y', '', `${named('secondary-y')} ${styled('y')}`) +
                    series(B) +
                    series(`${onSecond} chart:class="chart:line"`),
                styles: inPercent('y') + plotStyle('chart:percentage="true"'),
            },
            ({ axes }) => [axes.y.labels.format, axes.y2.labels.format],
            [null, '0%'],
        ],
        [
            'the second axis is named in any case',
            {
                plot:
                    axis('y', '', named('Primary-Y')) +
                    axis('y', '<chart:title><text:p>Euro</text:p></chart:title>', named('Secondary-Y')) +
                    series(B) +
                    series(onSecond),
            },
            ({ axes }) => [axes.y.title.text, axes.y2.title.text],
            ['', 'Euro'],
        ],
        [
            'a second value axis that nothing stands on may run back',
            {
                plot: axis('y') + axis('y', '', `${named('secondary-y')} ${styled('back')}`) + series(B),
                styles: chartStyle('back', 'chart:reverse-direction="true"'),
            },
            (spec) => firstStyle(spec).yAxis,
            'y',
        ],
        [
            'the chart may hold what the plot shares',
            { styles: chartStyle('chart', 'chart:stacked="true"') },
            (spec) => spec.plots.column.stacking,
            'stacked',
        ],
        [
            'an axis without labels is hidden',
            {
                plot: axis('y', '', styled('bare')) + series(B),
                styles: chartStyle('bare', 'chart:display-label="false"'),
            },
            (spec) => spec.axes.y.visible,
            false,
        ],
        [
            'a hidden second category axis may hold the categories, and run back with the first',
            {
                plot:
                    axis('x', '', `${named('primary-x')} ${styled('back')}`) +
                    axis(
                        'x',
                        '<chart:categories table:cell-range-address="local-table.$A$2:.$A$3"/>',
                        `${named('secondary-x')} ${styled('hidden')}`,
                    ) +
                    series(B),
                styles:
                    chartStyle('back', 'chart:reverse-direction="true"') +
                    chartStyle('hidden', 'chart:reverse-direction="true" chart:visible="false"'),
            },
            ({ axes, data }) => [axes.x.scale.reversed, data.categories],
            [true, ['a', 'b']],
        ],
        [
            'a label may show the share beside the value',
            { styles: plotStyle('chart:data-label-number="value-and-percentage"') },
            (spec) => firstStyle(spec).labels.visible,
            true,
        ],
        [
            'any spline is a curve',
            { kind: 'chart:line', styles: plotStyle('chart:interpolation="b-spline"') },
            (spec) => firstStyle(spec).line.smooth,
            true,
        ],
        [
            'a hidden line has no width, whatever it states',
            {
                kind: 'chart:line',
                plot: series(`${B} ${styled('hidden')}`) + series(C),
                styles: chartStyle('hidden', '', 'draw:stroke="none" svg:stroke-width="3pt"'),
            },
            (spec) => firstStyle(spec).line.widthPx,
            0,
        ],
        [
            'a series without cells beside one with them has no values',
            { plot: series(B) + series() },
            ({ data }) => data.series.map((item) => item.values),
            [[1, 3], []],
        ],
    ])('%s', (_, parts, of, expected) => {
        expect(of(specOf(parts))).toEqual(expected);
    });
});

describe('the numbers a chart keeps', () => {
    // As LibreOffice writes a label in levels: whole, and as a list of its levels.
    const inLevels = (...levels: string[]) => {
        const items = levels.map((level) => `<text:list-item><text:p>${level}</text:p></text:list-item>`).join('');
        return `<table:table-cell office:value-type="string"><text:p>${levels.filter(Boolean).join(' ')}</text:p><text:list>${items}</text:list></table:table-cell>`;
    };

    test.each<[string, ChartParts, ReturnType<typeof inline>]>([
        [
            'under the names and beside the categories its series point at',
            {},
            {
                categories: ['a', 'b'],
                series: [
                    ['One', 1, 3],
                    ['Two', 2, 4],
                ],
            },
        ],
        [
            'whose series still point at the sheet it was copied from go by their order',
            {
                plot:
                    axis('x', '<chart:categories table:cell-range-address="Sheet1.$A$5:.$A$9"/>') +
                    series(`${values('Sheet1.$X$5:.$X$9')} chart:label-cell-address="Sheet1.$X$4"`) +
                    series(values('Sheet1.$Z$5:.$Z$9')),
            },
            {
                categories: ['a', 'b'],
                series: [
                    ['One', 1, 3],
                    ['Series2', 2, 4],
                ],
            },
        ],
        [
            'whose series point at nothing go by their order',
            { plot: series() + series() },
            {
                categories: ['a', 'b'],
                series: [
                    ['One', 1, 3],
                    ['Two', 2, 4],
                ],
            },
        ],
        [
            'without categories are counted',
            { plot: series(B) },
            { categories: ['1', '2'], series: [['Series1', 1, 3]] },
        ],
        [
            'that are no numbers are blanks',
            {
                plot: series(values('local-table.$A$1:.$A$5')),
                table: chartTable(
                    ['NaN', 'INF', '-INF', '1e999', '2.5']
                        .map((value) => row(cell(null).replace('NaN', value)))
                        .join(''),
                ),
            },
            { categories: ['1', '2', '3', '4', '5'], series: [['Series1', null, null, null, null, 2.5]] },
        ],
        [
            'of a deleted sheet are none',
            { plot: series(`${values('#REF!.$B$2:.$B$3')} chart:label-cell-address="#REF!"`) + series(C) },
            { categories: ['1', '2'], series: [['Series1'], ['Series2', 2, 4]] },
        ],
        [
            'of a table without rows are none',
            { plot: series(values('local-table.$B$2:.$B$1')) },
            { categories: [], series: [['Series1']] },
        ],
        [
            'past the end of the table are none',
            { plot: series(values('local-table.$B$3:.$B$9')) },
            { categories: ['1'], series: [['Series1', 3]] },
        ],
        [
            'with a name of its own words',
            {
                plot:
                    series(`${B} loext:label-string="Plan" chart:label-cell-address="local-table.$C$1"`) +
                    series(`${C} loext:label-string="&quot;The &quot;&quot;real&quot;&quot; one&quot;"`),
            },
            {
                categories: ['1', '2'],
                series: [
                    ['Plan', 1, 3],
                    ['The "real" one', 2, 4],
                ],
            },
        ],
        [
            'with numbers for names and categories, some without a text',
            {
                plot: series(),
                table: chartTable(row(cell('') + cell(2025)) + row(cell(2026) + cell(1)) + row(cell(0.5) + cell(2))),
            },
            { categories: ['2026', '0.5'], series: [['2025', 1, 2]] },
        ],
        [
            'with labels in levels keep a category’s innermost and all of a series’ name',
            {
                plot: series() + series(),
                table: chartTable(
                    row(cell('') + inLevels('A', 'In0') + inLevels('B', '')) +
                        row(inLevels('2026', 'Q1') + cell(1) + cell(2)) +
                        row(inLevels('', '') + cell(3) + cell(4)),
                ),
            },
            {
                categories: ['Q1', ''],
                series: [
                    ['A In0', 1, 3],
                    ['B', 2, 4],
                ],
            },
        ],
    ])('%s', (_, parts, expected) => {
        expect(inline(parts)).toEqual(expected);
    });

    test('with dates for categories read as the axis shows them', () => {
        const styles = `<number:date-style style:name="D"><number:year number:style="long"/><number:text>/</number:text><number:month number:style="long"/></number:date-style>${chartStyle('x').replace('style:family', 'style:data-style-name="D" style:family')}`;
        const table = chartTable(row(cell('') + cell('One')) + row(cell(46_000) + cell(1)));
        const plot = axis('x', '', 'chart:style-name="x"') + series();
        expect(inline({ plot, styles, table })?.categories).toEqual(['2025/12']);
    });

    test('that are missing are refused, and a chart without series needs none', () => {
        expect(read({ plot: series(B), table: '' })).toEqual({
            unsupported: { title: '', name: 'Clustered Column' },
        });
        expect(inline({ plot: '', table: '' })).toEqual({ categories: [], series: [] });
    });
});

describe("a sheet's cells", () => {
    const at = (attributes: string, table = '') => specOf({ plot: series(attributes), table }, sheets).data;
    const cells = (sheetId: string, row: CellRangeRef['row'], column: CellRangeRef['column']) => ({
        sheetId,
        row,
        column,
    });

    test.each([
        ['a sheet by its name', 'Data.$B$2:Data.$B$9', cells('s1', [1, 8], [1, 1])],
        ['a corner without its sheet', '$Data.B2:.B9', cells('s1', [1, 8], [1, 1])],
        ['a name in quotes', "'Bob''s'.$B$2:'Bob''s'.$D$2", cells('s2', [1, 1], [1, 3])],
        ['one cell', 'Data.$B$2', cells('s1', [1, 1], [1, 1])],
        ['a deleted sheet', '#REF!.$B$2:.$B$9', null],
        ['no address', '', null],
    ])('%s', (_, address, expected) => {
        expect(at(values(address)).series[0].values).toEqual(expected);
    });

    test.each([
        ['another file', "'file:///tmp/a.ods'#$Data.$B$2:.$B$3"],
        ['a sheet the file has none of', 'Gone.$B$2:.$B$3'],
        ['two sheets', "Data.$B$2:'Bob''s'.$B$3"],
        ['two ranges', 'Data.$B$2:.$B$3 Data.$B$5:.$B$6'],
        ['a block of cells', 'Data.$B$2:.$C$3'],
        ['an address of a megabyte', `Data.$B$${'1'.repeat(1_000_000)}`],
    ])('%s is read from the table, and refused without one', (_, address) => {
        expect(at(values(address), NUMBERS)).toMatchObject({ source: 'inline' });
        expect(read({ plot: series(values(address)), table: '' }, sheets)).toMatchObject({
            unsupported: { name: 'Clustered Column' },
        });
    });

    test('of labels in levels are the innermost', () => {
        const levels = (address: string) => axis('x', `<chart:categories table:cell-range-address="${address}"/>`);
        const categoriesOf = (address: string, of: string) =>
            specOf({ plot: levels(address) + series(values(of)) }, sheets).data.categories;
        expect(categoriesOf('Data.$A$2:.$B$9', 'Data.$C$2:.$C$9')).toEqual(cells('s1', [1, 8], [1, 1]));
        expect(categoriesOf('Data.$B$1:.$F$2', 'Data.$B$3:.$F$3')).toEqual(cells('s1', [1, 1], [1, 5]));
    });

    test('give an axis their own number format when it is linked to them', () => {
        const styles = (linked: boolean) =>
            `<number:percentage-style style:name="P"><number:number number:decimal-places="0" number:min-integer-digits="1"/><number:text>%</number:text></number:percentage-style>${chartStyle('y', `chart:link-data-style-to-source="${linked}"`).replace('style:family', 'style:data-style-name="P" style:family')}`;
        const plot = axis('y', '', 'chart:style-name="y"') + series(values('Data.$B$2:.$B$9'));
        const formatOf = (linked: boolean) => specOf({ plot, styles: styles(linked) }, sheets).axes.y.labels.format;
        expect([formatOf(true), formatOf(false)]).toEqual([null, '0%']);
    });
});

describe("a chart's look", () => {
    const styled = `chart:style-name="part"`;
    test.each<[string, ChartParts, Partial<ChartLook>]>([
        [
            'a hidden axis line leaves the axes the gridlines’ color and width',
            {
                plot: axis('x', '', styled) + axis('y', '<chart:grid chart:style-name="grid"/>') + series(B),
                styles:
                    chartStyle('part', '', 'draw:stroke="none"') +
                    chartStyle('grid', '', 'svg:stroke-color="#123456" svg:stroke-width="1.5pt"'),
            },
            { axisColor: '#123456', axisWidth: 2 },
        ],
        [
            'an unfilled series shows its outline',
            {
                plot: series(`${B} ${styled}`),
                styles: chartStyle('part', '', 'draw:fill="none" draw:stroke="solid" svg:stroke-color="#123456"'),
            },
            { seriesFillStyle: 'none' },
        ],
        [
            'one without an outline either is no style of the chart',
            {
                plot: series(`${B} ${styled}`),
                styles: chartStyle('part', '', 'draw:fill="none" draw:stroke="none"'),
            },
            { seriesFillStyle: 'solid' },
        ],
    ])('%s', (_, parts, look) => {
        expect(read(parts)).toMatchObject({ look });
    });
});

describe('what a chart leaves unsaid is as LibreOffice draws it', () => {
    test('its look', () => {
        expect(read({})).toMatchObject({
            look: {
                fill: solidFill('#ffffff'),
                strokeWidth: 0,
                color: FLAT_CHART_LOOK.color,
                axisColor: '#000000',
                seriesFillStyle: 'solid',
            },
        });
    });

    // Null is the place Eigen gives the type by itself.
    test.each<[string, ChartParts, ChartPlacement | null]>([
        ['columns stand between the ticks', {}, null],
        ['lines run from edge to edge', { kind: 'chart:line' }, 'onTicks'],
        ['areas run from edge to edge', { kind: 'chart:area' }, null],
        ['a line beside columns stands with them', { plot: series(B) + series(`${C} chart:class="chart:line"`) }, null],
    ])('%s', (_, parts, placement) => {
        expect(specOf(parts).axes.x.scale.placement).toBe(placement);
    });
});

describe('the objects of a package', () => {
    const packageOf = (entries: string, parts: Record<string, string>) => {
        const asked: string[] = [];
        const spent: number[] = [];
        const all: Record<string, string> = { 'META-INF/manifest.xml': manifestPart(entries), ...parts };
        const part = (path: string) => {
            asked.push(path);
            return parseXml(all[path] ?? '') ?? undefined;
        };
        const spend = (units: number) => {
            spent.push(units);
            return true;
        };
        return { charts: odfCharts({ part }, { data: 'table', work: { spend } }), asked, spent };
    };

    test('one that many frames show is read and paid for once, with the look at the size of each', () => {
        const styles = chartStyle('chart', '', 'draw:stroke="solid" svg:stroke-width="3pt"');
        const content = chartContent({ styles });
        const { charts, asked, spent } = packageOf(chartEntry(), { 'Object 1/content.xml': content });
        const frames: [string, number][] = [
            ['./Object 1', 1],
            ['Object 1', 0.5],
            ['Object 1/', 2],
        ];
        const read = frames.map(([href, ptPerPx]) => present(charts.read(href, ptPerPx), 'the chart'));
        expect(read.map((chart) => 'look' in chart && chart.look.strokeWidth)).toEqual([3, 6, 1.5]);
        expect(new Set(read.map((chart) => 'parts' in chart && chart.parts)).size).toBe(1);
        expect(asked.filter((path) => path === 'Object 1/content.xml')).toHaveLength(1);
        expect(spent).toHaveLength(1);
    });

    test('a damaged one is asked for once too', () => {
        const { charts, asked } = packageOf(chartEntry(), {});
        expect([charts.read('Object 1', 1), charts.read('Object 1', 1)]).toEqual([undefined, undefined]);
        expect(asked.filter((path) => path === 'Object 1/content.xml')).toHaveLength(1);
    });

    test.each([
        '../Object 1',
        '/etc/Object 1',
        'https://eigen.test/Object 1',
        'file:///Object 1',
        'Object 2',
        '',
        undefined,
    ])('nothing outside it, or the manifest calls no chart, is opened: %p', (href) => {
        const { charts, asked } = packageOf(chartEntry('../Object 1/') + chartEntry('/etc/Object 1/'), {});
        expect(charts.isChart(href)).toBe(false);
        expect(charts.read(href, 1)).toBeUndefined();
        expect(asked).toEqual(['META-INF/manifest.xml']);
    });

    test('a chart inside a chart is never opened', () => {
        const inside = '<draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>';
        const { charts, asked } = packageOf(chartEntry(), {
            'Object 1/content.xml': chartContent().replace('<chart:plot-area', `${inside}<chart:plot-area`),
        });
        expect(charts.read('Object 1', 1)).toHaveProperty('parts');
        expect(asked.filter((path) => path === 'Object 1/content.xml')).toHaveLength(1);
    });
});

describe('a small chart that asks for much', () => {
    const many = (count: number, one: string) => one.repeat(count);
    const rows = `table:number-rows-repeated="${HUGE}"`;
    const columns = `table:number-columns-repeated="${HUGE}"`;
    const wide = chartTable(row(cell(1, columns), rows));
    const costOf = (content: string, styles?: string) => {
        let cost = 0;
        const spend = (units: number) => {
            cost = units;
            return false;
        };
        expect(chartPackage(content, { work: { spend }, styles }).read('Object 1', 1)).toBeUndefined();
        return cost;
    };
    const numberStyle = (inside: string) =>
        `<style:style style:name="y" style:family="chart" style:data-style-name="N"/><number:number-style style:name="N">${inside}<number:number number:decimal-places="2" number:min-integer-digits="1"/></number:number-style>`;
    const formatted = axis('y', '', 'chart:style-name="y"') + series(B);
    const maps = numberStyle(many(1000, '<style:map style:condition="value()&gt;0" style:apply-style-name="N"/>'));

    // Its cost holds what it spreads, and the read stays within what was charged.
    test.each<[string, ChartParts, number]>([
        ['one cell over the whole grid', { plot: series(), table: wide }, 2001 * 65],
        ['empty rows without end', { plot: series(), table: chartTable(row('', rows)) }, 2001],
        [
            'a point without end',
            { kind: 'chart:circle', plot: series(B, `<chart:data-point chart:repeated="${HUGE}"/>`) },
            2000,
        ],
        [
            'points without end, a run at a time',
            { kind: 'chart:circle', plot: series(B, many(1000, `<chart:data-point chart:repeated="${HUGE}"/>`)) },
            2_000_000,
        ],
        [
            'every series over the whole table',
            { plot: many(32, series(values('local-table.$A$1:.$BK$2000'))), table: wide },
            32 * 2001,
        ],
        [
            'every series over all the columns of a few rows',
            {
                plot: many(32, series(values('local-table.$A$1:.$BK$30'))),
                table: chartTable(many(30, row(cell(1, `table:number-columns-repeated="${HUGE}"`)))),
            },
            32 * 30 * 63,
        ],
        ['a hundred thousand series', { plot: many(100_000, series(B)) }, 100_000],
        ['a hundred thousand axes', { plot: many(100_000, axis('x')) + series(B) }, 100_000],
        ['a long value on every series', { plot: many(32, series(`chart:style-name="${'s'.repeat(1000)}"`)) }, 32_000],
        ['a long title', { title: 'a'.repeat(100_000) }, 100_000],
        [
            'a long label',
            { plot: series(), table: chartTable(row(cell('')) + row(cell('a'.repeat(100_000)))) },
            100_000,
        ],
        [
            'a number format of long words',
            { plot: formatted, styles: numberStyle(many(1000, '<number:text>"a" "a" </number:text>')) },
            24_000,
        ],
        ['a number format of many conditions', { plot: formatted, styles: maps }, 20_000],
    ])('%s is charged for it', async (_, parts, least) => {
        const content = chartContent(parts);
        const cost = costOf(content);
        expect(cost).toBeGreaterThanOrEqual(least);
        const scans = await countCalls(60 * cost, countXmlScans, () => {
            for (const data of ['table' as const, sheets]) read(parts, data);
        });
        expect(scans).toBeGreaterThan(0);
    });

    test('its styles.xml is charged too', () => {
        const styles = `<office:document-styles${XMLNS}>${many(1000, '<style:style style:name="a"/>')}</office:document-styles>`;
        expect(costOf(chartContent(), styles) - costOf(chartContent())).toBeGreaterThan(10_000);
    });

    test('a chart past the points or the series one holds names no kind', () => {
        const refused = { unsupported: { title: '', name: '' } };
        expect(read({ plot: many(1000, series(B)) })).toEqual(refused);
        for (const range of ['$B$1:.$B$2001', '$B$2:.$B$5000', '$B$1:.$C$1001', '$B$1:.$XFD$1048576'])
            expect(read({ plot: series(values(`local-table.${range}`)), table: wide })).toEqual(refused);
        const named = 'chart:label-cell-address="local-table.$B$1:.$C$1001"';
        expect(read({ plot: series(`${B} ${named}`), table: wide })).toEqual(refused);
    });

    test.each<[string, ChartParts]>([
        [
            'a table repeated to its end',
            { plot: series(), table: chartTable(row(cell('')) + row(cell(1, columns), rows)) },
        ],
        ['a number format of many conditions', { plot: formatted, styles: maps }],
        ['a hundred thousand axes', { plot: many(100_000, axis('x')) + series(B) }],
    ])('the frames of %s read it once', async (_, parts) => {
        const readBy = (frames: number) => () => {
            const charts = chartPackage(chartContent(parts));
            for (let i = 1; i <= frames; i++) charts.read('Object 1', i);
        };
        const once = await countCalls(10_000_000, countXmlScans, readBy(1));
        expect(await countCalls(2 * once, countXmlScans, readBy(100))).toBeLessThan(1.1 * once);
    });

    test('a long text a cell repeats is read once', async () => {
        const table = chartTable(
            row(cell('') + cell('One')) + row(cell('a'.repeat(100_000)) + cell(1), rows).replace(HUGE, '200'),
        );
        const reads = await countCalls(
            10,
            (count) => count(spyOn(odfText, 'readText')),
            () => {
                const { data } = specOf({ plot: series(), table });
                const { categories = [] } = data.source === 'inline' ? data : {};
                expect(categories).toEqual(Array.from({ length: 200 }, () => categories[0]));
                expect(categories[0].length).toBeLessThan(1000);
            },
        );
        expect(reads).toBe(2);
    });

    test('spaces by their count are charged, and past the budget the chart is left out', () => {
        const content = chartContent({ title: `<text:s text:c="${HUGE}"/>` });
        expect(costOf(content)).toBeGreaterThan(Number(HUGE));
        expect(chartPackage(content).read('Object 1', 1)).toBeUndefined();
    });
});
