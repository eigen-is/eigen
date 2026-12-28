import { describe, expect, test } from 'bun:test';
import { readChartSpec } from '@workspace/lib/charts';
import {
    axis,
    cell as chartCell,
    chartContent,
    chartEntry,
    chartFile,
    row as chartRow,
    chartTable,
    manifestPart,
    NUMBERS,
    series,
} from '../../../fixtures/odf-charts';
import { cell, cellStyle, float, readParts, row, table } from '../../../fixtures/ods';

const SIZE = 'svg:width="75pt" svg:height="37.5pt"';
const frame = (attributes = `svg:x="7.5pt" svg:y="15pt" ${SIZE}`, folder = 'Object 1') =>
    `<draw:frame ${attributes}><draw:object xlink:href="./${folder}"/><draw:image xlink:href="./ObjectReplacements/${folder}"/></draw:frame>`;
const shapes = (inside: string) => `<table:shapes>${inside}</table:shapes>`;
const inCell = (inside: string, attributes = '') => `<table:table-cell ${attributes}>${inside}</table:table-cell>`;
const values = (range: string) => series(`chart:values-cell-range-address="${range}"`);
const chart = (plot: string, own = '') => chartContent({ plot, table: own });
const OF_CELLS = chart(
    axis('x', '<chart:categories table:cell-range-address="Data.$A$1:.$A$2"/>') + values("'My data'.$B$1:.$B$2"),
);

function read(body: string, content = OF_CELLS) {
    const files = [
        { name: 'META-INF/manifest.xml', data: manifestPart(chartEntry()) },
        chartFile(content),
        chartFile(content, 'Object 2'),
    ];
    // Columns of 100 px and rows of 40.
    const automatic = `<style:style style:name="wide" style:family="table-column"><style:table-column-properties style:column-width="75pt"/></style:style><style:style style:name="tall" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style>${cellStyle('x', '')}`;
    const { sheets, warnings } = readParts({ body, automatic, files });
    const losses = warnings.map((loss) => ('count' in loss ? `${loss.code} ${loss.count}` : loss.code));
    return { sheets, losses, charts: sheets.map(({ records }) => Object.values(records.chart ?? {})) };
}

const COLUMNS = '<table:table-column table:style-name="wide" table:number-columns-repeated="1024"/>';
const tall = 'table:style-name="tall"';

describe('a chart of an ods', () => {
    test('over the grid stands where the file puts it, on the cells it names', () => {
        const body = table(shapes(frame()) + row(float(1)), 'Data') + table(row(float(1) + float(2)), 'My data');
        const { sheets, charts, losses } = read(body);
        expect(losses).toEqual([]);
        expect(charts.map(({ length }) => length)).toEqual([1, 0]);
        expect(charts[0][0]).toMatchObject({ x: 10, y: 20, width: 100, height: 50 });
        const [data, mine] = sheets.map(({ id }) => id);
        expect(readChartSpec(charts[0][0]).spec?.data).toEqual({
            source: 'range',
            categories: { sheetId: data, row: [0, 1], column: [0, 0] },
            series: [{ id: 'x-0', name: 'Series1', values: { sheetId: mine, row: [0, 1], column: [1, 1] } }],
        });
    });

    test('in a cell stands from that cell on, once however often the cell repeats', () => {
        const repeated = 'table:number-columns-repeated="3"';
        const body = table(
            COLUMNS +
                row(float(1), `${tall} table:number-rows-repeated="2"`) +
                row(cell(repeated) + inCell(frame(), repeated), `${tall} table:number-rows-repeated="5"`),
            'Data',
        );
        const { charts, losses } = read(body, chart(values('Data.$B$1:.$B$2')));
        expect(charts[0]).toHaveLength(1);
        expect(charts[0][0]).toMatchObject({ x: 310, y: 100, width: 100, height: 50 });
        expect(losses).toEqual([]);
    });

    test('in a group is read, and those over each other keep their order', () => {
        const at = (x: number, z: string) => frame(`svg:x="${x}pt" svg:y="0pt" ${SIZE} ${z}`);
        const body = table(
            shapes(`<draw:g>${at(75, 'draw:z-index="2"')}</draw:g>${at(150, 'draw:z-index="1"')}${at(0, '')}`) +
                row(float(1)),
            'Data',
        );
        const [charts] = read(body, chart(values('Data.$B$1:.$B$2'))).charts;
        const drawn = charts.toSorted((a, b) => (String(a.index) < String(b.index) ? -1 : 1));
        expect(drawn.map(({ x }) => x)).toEqual([0, 200, 100]);
    });

    test.each([
        ['with a table of its own for cells the file has none of', chart(values('Gone.$B$1:.$B$2'), NUMBERS), []],
        ['of a kind Eigen has none of', chartContent({ kind: 'chart:radar' }), ['charts-dropped 1']],
        ['that names cells the file has none of', chart(values('Gone.$B$1:.$B$2')), ['charts-dropped 1']],
        ['that is damaged', '<office:document-content', ['charts-dropped 1']],
    ])('%s', (_name, content, losses) => {
        const result = read(table(shapes(frame()) + row(float(1)), 'Data'), content);
        expect(result.losses).toEqual(losses);
        expect(result.charts[0]).toHaveLength(losses.length === 0 ? 1 : 0);
    });

    test('of no size is left out, and an object the manifest calls no chart is another program’s', () => {
        const none = 'svg:x="0in" svg:y="0in" svg:width="0in" svg:height="0in"';
        const body = table(shapes(frame(none) + frame(SIZE, 'Object 2')) + row(float(1)), 'Data');
        expect(read(body).losses.toSorted()).toEqual(['charts-dropped 1', 'objects-dropped 1']);
    });

    test('in the copy of another file’s sheet is not this file’s', () => {
        const other = table(shapes(frame()) + row(float(1)), '&apos;file:///a.ods&apos;#Data');
        const { charts, losses } = read(table(row(float(1)), 'Data') + other);
        expect([charts, losses]).toEqual([[[]], []]);
    });

    test('that many frames show is a chart in each', () => {
        const labels = Array.from({ length: 250 }, () => chartRow(chartCell('a'.repeat(200)))).join('');
        const body = table(shapes(frame().repeat(100)) + row(float(1)), 'Data');
        const { charts, losses } = read(body, chart(series(), chartTable(chartRow(chartCell('')) + labels)));
        expect(charts[0]).toHaveLength(100);
        expect(losses).toEqual([]);
    });

    test('that costs more than the read has left is left out, and the workbook comes in', () => {
        const content = chartContent({ title: '<text:s text:c="2000000000"/>' });
        const { charts, losses } = read(table(shapes(frame().repeat(3)) + row(float(1)), 'Data'), content);
        expect([charts, losses]).toEqual([[[]], ['charts-dropped 3']]);
    });
});
