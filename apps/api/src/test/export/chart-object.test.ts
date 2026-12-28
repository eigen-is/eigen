import { expect, test } from 'bun:test';
import { FLAT_CHART_LOOK } from '@workspace/lib/charts';
import type { ChartSpec } from '@workspace/lib/types/chart';
import { lossCounter } from '../../lib/document/transform/protocol';
import { addChartObject } from '../../lib/export/chart-object';
import type { OdfPackageFile } from '../../lib/odf/package';
import { fileSample } from '../fixtures/odf-charts';

const spec = fileSample('column');
const cells = { sheetId: 's1', row: [0, 1], column: [0, 0] } as const;
const ofCells: ChartSpec = {
    ...spec,
    data: {
        source: 'range',
        categories: null,
        series: [{ id: 'x-0', name: 'a', values: { ...cells, row: [0, 1], column: [0, 0] } }],
    },
};

function added(
    chart: ChartSpec | null,
    { roughness = 0, ranges = false } = {},
    layer?: { angle: number; opacity: number },
) {
    const files: OdfPackageFile[] = [];
    const { lost, warnings } = lossCounter();
    const options = {
        look: { ...FLAT_CHART_LOOK, roughness },
        frame: { width: 600, height: 400, ptPerPx: 0.75 },
        ranges: ranges ? () => 'Data' : undefined,
    };
    const object = addChartObject(files, chart, options, lost, layer);
    const losses: string[] = warnings().map(({ code }) => code);
    return { object, files, losses };
}

test('each chart is a numbered object, which its frame links', () => {
    const files: OdfPackageFile[] = [];
    const options = { look: FLAT_CHART_LOOK, frame: { width: 600, height: 400, ptPerPx: 0.75 } };
    const objects = [1, 2].map(() => addChartObject(files, spec, options, lossCounter().lost));
    expect(objects.map((object) => object?.match(/xlink:href="([^"]*)"/)?.[1])).toEqual(['./Object 1', './Object 2']);
    expect(files.map(({ name }) => name)).toEqual([
        'Object 1/',
        'Object 1/content.xml',
        'Object 1/styles.xml',
        'Object 2/',
        'Object 2/content.xml',
        'Object 2/styles.xml',
    ]);
});

test('a chart has a styles part, without which Excel and PowerPoint for the web leave it out', () => {
    expect(added(spec).files).toContainEqual({
        name: 'Object 1/styles.xml',
        data: '<?xml version="1.0" encoding="UTF-8"?>\n<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.3"><office:styles/></office:document-styles>',
        type: 'text/xml',
    });
});

test.each<[string, ReturnType<typeof added>, number, string[]]>([
    ['a flat chart loses nothing', added(spec), 1, []],
    ['a sketch is drawn simpler', added(spec, { roughness: 1 }), 1, ['charts-simplified']],
    ['a turned one is drawn upright', added(spec, {}, { angle: 10, opacity: 100 }), 1, ['charts-simplified']],
    ['one that does not parse is left out', added(null), 0, ['charts-dropped']],
    ['one of cells no sheet of the file has is left out', added(ofCells), 0, ['charts-dropped']],
    ["one of the workbook's own cells is written", added(ofCells, { ranges: true }), 1, []],
])('%s', (_name, { object, files, losses }, written, expected) => {
    expect([object !== undefined, files.length]).toEqual([written === 1, 3 * written]);
    expect(losses).toEqual(expected);
});
