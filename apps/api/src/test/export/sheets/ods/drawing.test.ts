import { expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts, readChartSpec } from '@workspace/lib/charts';
import type { ChartRecord } from '@workspace/lib/sheets/ops';
import type { ChartSpec } from '@workspace/lib/types/chart';
import { openZip } from '../../../../lib/core/zip';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { importedBook } from '../../../fixtures/imported-sheets';
import { fileSample } from '../../../fixtures/odf-charts';
import { exportOds } from '../../../fixtures/ods';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';

const spec = fileSample('column');
const OF_CELLS: ChartSpec = {
    ...spec,
    series: { 'x-0': spec.series['x-0'], 'x-1': spec.series['x-1'] },
    data: {
        source: 'range',
        categories: { sheetId: 's1', row: [1, 2], column: [0, 0] },
        series: [
            {
                id: 'x-0',
                name: { sheetId: 's1', row: [0, 0], column: [1, 1] },
                values: { sheetId: 's1', row: [1, 2], column: [1, 1] },
            },
            { id: 'x-1', name: 'Plan', values: { sheetId: 's2', row: [0, 1], column: [0, 0] } },
        ],
    },
};
const { seed: _seed, ...LOOK } = FLAT_CHART_LOOK;
const chart = (index: string, box: Pick<ChartRecord, 'x' | 'y' | 'width' | 'height'>, of = OF_CELLS): ChartRecord => ({
    index,
    ...box,
    ...LOOK,
    ...newChartSpecParts(of),
});
const cells = { A2: 'a', A3: 'b', B1: 'One', B2: 1, B3: 2 };
const BOX = { x: 250, y: 100, width: 400, height: 300 };

function exported(charts: Record<string, ChartRecord>, of: Partial<SheetSpec> = {}) {
    const book = bookOf({ cells, ...of, records: { chart: charts } }, { name: "Bob's", cells: { A1: 3, A2: 4 } });
    const { bytes, warnings } = exportOds(book);
    const zip = openZip(bytes);
    const part = (name: string) => new TextDecoder().decode(zip.read(name));
    const back = importedBook(bytes, readOds);
    return { part, warnings, back, charts: Object.values(back.sheets[0].records.chart ?? {}) };
}

test('a chart reads back at its place, on the cells it names, with no table a program would believe over them', () => {
    const { part, warnings, back, charts } = exported({ c: chart('a0', BOX) });
    expect(part('Object 1/content.xml')).not.toContain('<table:table');
    expect(part('META-INF/manifest.xml')).toContain('manifest:full-path="Object 1/"');
    expect(charts).toMatchObject([{ ...BOX, ...LOOK }]);
    const ids = new Map(back.sheets.map(({ id }, i) => [id, `s${i + 1}`]));
    const read = JSON.parse(JSON.stringify(readChartSpec(charts[0]).spec), (key, value) =>
        key === 'sheetId' ? ids.get(value) : value,
    );
    expect(read).toEqual(OF_CELLS);
    expect([warnings, back.warnings]).toEqual([[], []]);
});

test('one far from any value still has its cell, and those over each other keep their order', () => {
    const far = { ...BOX, x: 5000, y: 9000 };
    const { charts } = exported({ b: chart('a2', BOX), a: chart('a1', { ...BOX, width: 200 }), c: chart('a3', far) });
    const drawn = charts.toSorted((a, b) => (String(a.index) < String(b.index) ? -1 : 1));
    expect(drawn.map(({ x, y, width }) => [x, y, width])).toEqual([
        [250, 100, 200],
        [250, 100, 400],
        [5000, 9000, 400],
    ]);
});

test('one on lines of other sizes and hidden ones stands where it stood', () => {
    const lines = {
        columns: [
            [[0, 1], { size: 40 }],
            [[2, 2], { hidden: 1 }],
        ],
        rows: [[[0, 3], { size: 60 }]],
    } satisfies Partial<SheetSpec>;
    expect(exported({ c: chart('a0', BOX) }, lines).charts).toMatchObject([BOX]);
});

test('its own numbers go with it, and the cells of a deleted sheet are none', () => {
    const [own] = exported({ c: chart('a0', BOX, spec) }).charts;
    expect(readChartSpec(own).spec).toEqual(spec);
    const gone: ChartSpec = {
        ...OF_CELLS,
        data: {
            source: 'range',
            categories: null,
            series: [{ id: 'x-0', name: 'n', values: { sheetId: 'gone', row: [0, 1], column: [0, 0] } }],
        },
    };
    const [chartOfNone] = exported({ c: chart('a0', BOX, { ...gone, series: {} }) }).charts;
    expect(readChartSpec(chartOfNone).spec?.data).toEqual({
        source: 'range',
        categories: null,
        series: [{ id: 'x-0', name: 'n', values: null }],
    });
});
