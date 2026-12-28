import { expect, test } from 'bun:test';
import { readChartSpec } from '@workspace/lib/charts';
import { cell, chartContent, chartEntry, chartFile, chartTable, row, series } from '../../../fixtures/odf-charts';
import type { OdpParts } from '../../../fixtures/odp';
import { at, masterPage, page, readParts } from '../../../fixtures/odp';

const PLACE = { x: 20, y: 40, width: 200, height: 100 };
const frame = `<draw:frame ${at(10, 20, 100, 50)}><draw:object xlink:href="./Object 1"/><draw:image xlink:href="./ObjectReplacements/Object 1"/></draw:frame>`;
const chartParts = (content = chartContent()): OdpParts => ({ manifest: chartEntry(), files: [chartFile(content)] });

test('a chart stands in its frame with the numbers it keeps, one on the master on each slide', () => {
    const { slides, warnings } = readParts({
        ...chartParts(),
        masters: masterPage(frame),
        pages: page(frame) + page(''),
    });
    expect(slides.map(({ elements }) => elements.map(({ type }) => type))).toEqual([['chart', 'chart'], ['chart']]);
    const [chart] = slides[0].elements;
    expect(chart).toMatchObject(PLACE);
    expect(readChartSpec(chart).spec?.data).toMatchObject({
        categories: ['a', 'b'],
        series: [{ name: 'One' }, { name: 'Two' }],
    });
    expect(warnings).toEqual([]);
});

test.each([
    [
        'a kind Eigen has none of',
        chartContent({ kind: 'chart:radar', title: 'Skills &amp; more' }),
        '<p>Radar chart not imported</p><p>Skills &amp; more</p>',
    ],
    ['a damaged one', '<office:document-content', '<p>Chart not imported</p>'],
])('%s leaves a box that says so', (_name, content, html) => {
    const { slides, warnings } = readParts({ ...chartParts(content), shapes: frame });
    expect(slides[0].elements).toMatchObject([{ ...PLACE, type: 'rectangle', html }]);
    expect(warnings).toEqual([{ code: 'charts-dropped', count: 1 }]);
});

test('columns on two axes over each other are counted as drawn simpler', () => {
    const plot = series() + series('chart:attached-axis="secondary-y"');
    const { warnings } = readParts({ ...chartParts(chartContent({ plot })), shapes: frame });
    expect(warnings).toEqual([{ code: 'charts-simplified', count: 1 }]);
});

test('one large object in many frames is charged for each, and those past the budget are left out', () => {
    const wide = chartTable(
        row(cell('')) + row(cell(1, 'table:number-columns-repeated="60"'), 'table:number-rows-repeated="2000"'),
    );
    const { slides, warnings } = readParts({
        ...chartParts(chartContent({ plot: series(), table: wide })),
        shapes: frame.repeat(150),
    });
    const charts = slides[0].elements.filter(({ type }) => type === 'chart').length;
    expect(charts).toBeGreaterThan(20);
    expect(warnings).toEqual([{ code: 'charts-dropped', count: 150 - charts }]);
});
