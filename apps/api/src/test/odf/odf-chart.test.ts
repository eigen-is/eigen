import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK } from '@workspace/lib/charts';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { CellRangeRef, ChartPlacement, ChartSpec } from '@workspace/lib/types/chart';
import { solidFill } from '@workspace/lib/vector';
import { parseXml } from '../../lib/core/xml';
import { odfCharts, readChart, readChartLook } from '../../lib/odf/odf-chart';
import type { ChartParts } from '../fixtures/odf-charts';
import {
    axis,
    cell,
    chartContent,
    chartEntry,
    chartStyle,
    chartTable,
    manifestPart,
    NUMBERS,
    openChart,
    row,
    series,
    spaces,
} from '../fixtures/odf-charts';
import { countXmlScans } from '../fixtures/xml-scans';

// Charts as other programs write them. What Eigen writes reads back in odf-chart-writer.test.ts.

const HUGE = '2000000000';
const PT_PER_PX = 0.75;
const values = (range: string) => `chart:values-cell-range-address="${range}"`;
const B = values('local-table.$B$2:.$B$3');
const C = values('local-table.$C$2:.$C$3');
const plotStyle = (chart: string) => chartStyle('plot', chart);
const sheets = { ranges: (name: string) => ({ Data: 's1', "Bob's": 's2' })[name] };

type ChartData = Parameters<typeof readChart>[1]['data'];
const read = (parts: ChartParts, data: ChartData = 'table') =>
    readChart(openChart(chartContent(parts)), { data, ptPerPx: PT_PER_PX, spaces: spaces() });

function specOf(parts: ChartParts, data?: ChartData): ChartSpec {
    const found = read(parts, data);
    if (!('spec' in found)) throw new Error(`refused as ${found.unsupported.name}`);
    return found.spec;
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
            'rows of columns behind each other',
            { styles: plotStyle('chart:three-dimensional="true" chart:deep="true"') },
            '3-D Column',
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
    ])('%s', (_, parts, name) => {
        const title = 'Sales';
        expect(read({ ...parts, title })).toEqual({ unsupported: { title, name } });
        expect(read({ ...parts, title }, sheets)).toEqual({ unsupported: { title, name } });
    });

    test('one series with depth is a flat one', () => {
        const styles = plotStyle('chart:three-dimensional="true" chart:deep="true"');
        expect(specOf({ plot: series(B), styles }).data.series).toHaveLength(1);
    });
});

describe('the numbers a chart keeps', () => {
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
            'with labels in levels keep the innermost',
            {
                plot: series(),
                table: chartTable(
                    row(cell('') + cell('One')) +
                        row(
                            `<table:table-cell><text:list><text:list-item><text:p>2026</text:p></text:list-item><text:list-item><text:p>Q1</text:p></text:list-item></text:list></table:table-cell>${cell(1)}`,
                        ),
                ),
            },
            { categories: ['Q1'], series: [['One', 1]] },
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

describe('what a chart leaves unsaid is as LibreOffice draws it', () => {
    test('its look', () => {
        expect(readChartLook(openChart(chartContent()), PT_PER_PX)).toMatchObject({
            fill: solidFill('#ffffff'),
            strokeWidth: 0,
            color: FLAT_CHART_LOOK.color,
            axisColor: '#000000',
            seriesFillStyle: 'solid',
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
        const all: Record<string, string> = { 'META-INF/manifest.xml': manifestPart(entries), ...parts };
        const charts = odfCharts({
            part: (path) => {
                asked.push(path);
                return parseXml(all[path] ?? '') ?? undefined;
            },
        });
        return { charts, asked };
    };

    test('one that many frames show is parsed once', () => {
        const { charts, asked } = packageOf(chartEntry(), { 'Object 1/content.xml': chartContent() });
        const opened = ['./Object 1', 'Object 1', 'Object 1/'].map((href) => charts.open(href));
        expect(new Set(opened).size).toBe(1);
        expect(opened[0]?.cost).toBeGreaterThan(0);
        expect(asked.filter((path) => path === 'Object 1/content.xml')).toHaveLength(1);
    });

    test('a damaged one is asked for once too', () => {
        const { charts, asked } = packageOf(chartEntry(), {});
        expect([charts.open('Object 1'), charts.open('Object 1')]).toEqual([undefined, undefined]);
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
        expect(charts.open(href)).toBeUndefined();
        expect(asked).toEqual(['META-INF/manifest.xml']);
    });

    test('a chart inside a chart is never opened', () => {
        const inside = '<draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>';
        const { charts, asked } = packageOf(chartEntry(), {
            'Object 1/content.xml': chartContent().replace('<chart:plot-area', `${inside}<chart:plot-area`),
        });
        const chart = charts.open('Object 1');
        if (!chart) throw new Error('the chart opens');
        readChart(chart, { data: 'table', ptPerPx: PT_PER_PX, spaces: spaces() });
        expect(asked.filter((path) => path === 'Object 1/content.xml')).toHaveLength(1);
    });
});

describe('a small chart that asks for much', () => {
    const many = (count: number, one: string) => one.repeat(count);
    const rows = `table:number-rows-repeated="${HUGE}"`;
    const columns = `table:number-columns-repeated="${HUGE}"`;
    const wide = chartTable(row(cell(1, columns), rows));

    // Its cost holds what it spreads, and the read stays within what was charged.
    test.each<[string, ChartParts, number]>([
        ['one cell over the whole grid', { plot: series(), table: wide }, 2001 * 65],
        ['empty rows without end', { plot: series(), table: chartTable(many(50, row('', rows))) }, 2001],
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
    ])('%s is charged for it', async (_, parts, least) => {
        const chart = openChart(chartContent(parts));
        expect(chart.cost).toBeGreaterThanOrEqual(least);
        const scans = await countCalls(60 * chart.cost, countXmlScans, () => {
            for (const data of ['table' as const, sheets])
                readChart(chart, { data, ptPerPx: PT_PER_PX, spaces: spaces() });
            readChartLook(chart, PT_PER_PX);
        });
        expect(scans).toBeGreaterThan(0);
    });

    test('a chart past the points or the series one holds names no kind', () => {
        const refused = { unsupported: { title: '', name: '' } };
        expect(read({ plot: series(values('local-table.$B$1:.$B$2001')), table: wide })).toEqual(refused);
        expect(read({ plot: many(1000, series(B)) })).toEqual(refused);
        expect(read({ plot: series(values('local-table.$B$1:.$XFD$1048576')), table: wide })).toEqual(refused);
    });

    test('a long text a cell repeats is read once', () => {
        const text = 'a'.repeat(100_000);
        const table = chartTable(row(cell('') + cell('One')) + row(cell(text) + cell(1), rows).replace(HUGE, '200'));
        const chart = openChart(chartContent({ plot: series(), table }));
        // Enough for the text once.
        const found = readChart(chart, { data: 'table', ptPerPx: PT_PER_PX, spaces: spaces(150_000) });
        const { categories = [] } = 'spec' in found && found.spec.data.source === 'inline' ? found.spec.data : {};
        expect(new Set(categories).size).toBe(1);
        expect(categories).toHaveLength(200);
        expect(categories[0].length).toBeLessThan(1000);
    });

    test('a number format of many conditions is read once however often the chart is', async () => {
        const styles = `<style:style style:name="y" style:family="chart" style:data-style-name="N"/><number:number-style style:name="N">${many(1000, '<style:map style:condition="value()&gt;0" style:apply-style-name="N"/>')}<number:number number:decimal-places="2" number:min-integer-digits="1"/></number:number-style>`;
        const chart = openChart(chartContent({ plot: axis('y', '', 'chart:style-name="y"') + series(B), styles }));
        const readOnce = () => readChart(chart, { data: 'table', ptPerPx: PT_PER_PX, spaces: spaces() });
        const first = await countCalls(100_000, countXmlScans, readOnce);
        expect(await countCalls(first, countXmlScans, readOnce)).toBeLessThan(first / 2);
    });

    test('spaces by their count are charged', () => {
        const title = `<text:s text:c="${HUGE}"/>`;
        expect(() => read({ title })).toThrow('too many spaces');
    });
});
