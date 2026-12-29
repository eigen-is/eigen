import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHART_MAX_SIDE, readChartSpec } from '@workspace/lib/charts';
import { REFERENCE_COLUMN_COUNT, REFERENCE_ROW_COUNT, SHEET_DEFAULT_COL_WIDTH } from '@workspace/lib/sheets';
import type { ChartRecord, SheetContent } from '@workspace/lib/sheets/ops';
import { countCalls } from '@workspace/lib/test/count-calls';
import { CHART_SPEC_PART_KEYS } from '@workspace/lib/types/chart';
import { solidFill } from '@workspace/lib/vector';
import { IMAGE_EXTENSION_BY_MIME } from '../../../../lib/core/image-types';
import { optional } from '../../../../lib/core/xml-package';
import { MAX_DECOMPRESSED_BYTES, openZip, writeZip } from '../../../../lib/core/zip';
import { MAX_MEDIA_PARTS } from '../../../../lib/import/media';
import { IMPORT_MESSAGES } from '../../../../lib/import/messages';
import { MAX_ELEMENTS } from '../../../../lib/import/sheets/batches';
import { CHART_SHEET_SIZE, drawingPath, placeDrawings } from '../../../../lib/import/sheets/xlsx/drawing';
import { readXlsx } from '../../../../lib/import/sheets/xlsx/from-xlsx';
import { drawingTheme } from '../../../../lib/ooxml/drawingml';
import { CHART_CONTENT_TYPE } from '../../../../lib/ooxml/ooxml-chart';
import { openPackage } from '../../../../lib/ooxml/opc';
import { markedJpeg } from '../../../fixtures/marked-jpeg';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import type { FixtureSheet } from '../../../fixtures/xlsx';
import { OFFICE_COLORS, xlsxFixture } from '../../../fixtures/xlsx';
import { countXmlScans } from '../../../fixtures/xml-scans';
import { present } from '../../../wait-test-helpers';

// A sheet's drawing: each chart anchored on a worksheet a SheetChart over the cells Excel draws it over, its refs by
// sheet id or its caches inline, and a chart sheet a tab of its own holding its chart.

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const PX = 9525;

const rels = (...items: [id: string, type: string, target: string][]) =>
    `<Relationships xmlns="${PACKAGE_RELS}">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

const pts = (values: readonly (string | number)[]) =>
    `<c:ptCount val="${values.length}"/>${values.map((value, i) => `<c:pt idx="${i}"><c:v>${value}</c:v></c:pt>`).join('')}`;

// A series over `sheet`'s A2:A4 and B1:B4, its caches beside them; `values` replaces the values formula.
function ser(sheet: string, values = `${sheet}!$B$2:$B$4`): string {
    return `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>${sheet}!$B$1</c:f><c:strCache>${pts(['Sales'])}</c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>${sheet}!$A$2:$A$4</c:f><c:strCache>${pts(['North', 'South', 'East'])}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>${values}</c:f><c:numCache><c:formatCode>General</c:formatCode>${pts([1, 2, 3])}</c:numCache></c:numRef></c:val></c:ser>`;
}

const AXES =
    '<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:crossAx val="1"/></c:valAx>';

function chartSpace(plot: string): string {
    return `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${R}"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`;
}

const column = (sheet: string, values?: string) =>
    chartSpace(
        `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${ser(sheet, values)}<c:axId val="1"/><c:axId val="2"/></c:barChart>${AXES}`,
    );
const scatter = (sheet: string) => chartSpace(`<c:scatterChart>${ser(sheet)}</c:scatterChart>${AXES}`);

const graphicFrame = (id: string) =>
    `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${C}"><c:chart xmlns:c="${C}" r:id="${id}"/></a:graphicData></a:graphic></xdr:graphicFrame>`;

const marker = (name: string, col: number, colOff: number, row: number, rowOff: number) =>
    `<xdr:${name}><xdr:col>${col}</xdr:col><xdr:colOff>${colOff}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${rowOff}</xdr:rowOff></xdr:${name}>`;

const twoCell = (from: number[], to: number[], body: string) =>
    `<xdr:twoCellAnchor editAs="oneCell">${marker('from', from[0], from[1], from[2], from[3])}${marker('to', to[0], to[1], to[2], to[3])}${body}<xdr:clientData/></xdr:twoCellAnchor>`;
const oneCell = (from: number[], cx: number, cy: number, body: string) =>
    `<xdr:oneCellAnchor>${marker('from', from[0], from[1], from[2], from[3])}<xdr:ext cx="${cx}" cy="${cy}"/>${body}<xdr:clientData/></xdr:oneCellAnchor>`;
const absolute = (x: number, y: number, cx: number, cy: number, body: string) =>
    `<xdr:absoluteAnchor><xdr:pos x="${x}" y="${y}"/><xdr:ext cx="${cx}" cy="${cy}"/>${body}<xdr:clientData/></xdr:absoluteAnchor>`;

const wsDr = (anchors: string) =>
    `<xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="${A}" xmlns:r="${R}" xmlns:mc="${MC}">${anchors}</xdr:wsDr>`;

const DATA =
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Region</t></is></c><c r="B1" t="inlineStr"><is><t>Sales</t></is></c></row><row r="2"><c r="B2"><v>1</v></c></row><row r="3"><c r="B3"><v>2</v></c></row><row r="4"><c r="B4"><v>3</v></c></row>';

// The sheets `drawn` (from 0) show one drawing of `anchors` naming chart`N`.xml by rIdN, for each part given; `more`
// are the drawing's other relationships.
function workbook({
    sheets,
    drawn = [0],
    anchors,
    charts,
    more = [],
}: {
    sheets: FixtureSheet[];
    drawn?: number[];
    anchors: string;
    charts: string[];
    more?: [id: string, type: string, target: string][];
}) {
    const drawing = (sheet: FixtureSheet) => ({ ...sheet, after: `${sheet.after ?? ''}<drawing r:id="rIdD"/>` });
    return xlsxFixture({
        sheets: sheets.map((sheet, index) => (drawn.includes(index) ? drawing(sheet) : sheet)),
        colors: OFFICE_COLORS,
        types: charts
            .map((_, i) => `<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="${CHART_CONTENT_TYPE}"/>`)
            .join(''),
        parts: [
            ...drawn.map((index) => ({
                name: `xl/${sheets[index].chartSheet ? 'chartsheets' : 'worksheets'}/_rels/sheet${index + 1}.xml.rels`,
                data: rels(['rIdD', 'drawing', '../drawings/drawing1.xml']),
            })),
            { name: 'xl/drawings/drawing1.xml', data: wsDr(anchors) },
            {
                name: 'xl/drawings/_rels/drawing1.xml.rels',
                data: rels(
                    ...charts.map((_, i): [string, string, string] => [
                        `rId${i + 1}`,
                        'chart',
                        `../charts/chart${i + 1}.xml`,
                    ]),
                    ...more,
                ),
            },
            ...charts.map((data, i) => ({ name: `xl/charts/chart${i + 1}.xml`, data })),
        ],
    });
}

const read = (bytes: Uint8Array, maxMediaBytes = MAX_DECOMPRESSED_BYTES) =>
    readXlsx(bytes, { maxMediaBytes, reserved: [], sheetId: (index) => `sheet-${index}` });

const chartsOf = (sheet: SheetContent) =>
    Object.entries(sheet.records.chart ?? {}).map(([id, chart]) => ({ id, ...chart }));
const imagesOf = (sheet: SheetContent) =>
    Object.entries(sheet.records.image ?? {}).map(([id, image]) => ({ id, ...image }));

describe('a worksheet chart', () => {
    // B is 140 px and C hidden, the rest Excel's 64 px default; row 2 is 40 px, the rest 20 px.
    test("a two-cell anchor spans the cells Excel draws it over, through the sheet's widths, heights and defaults", () => {
        const { sheets, warnings } = read(
            workbook({
                sheets: [
                    {
                        name: 'Summary',
                        before: '<cols><col min="2" max="2" width="20"/><col min="3" max="3" width="5" hidden="1"/></cols>',
                        data: '<row r="2" ht="30" customHeight="1"><c r="A2"><v>1</v></c></row>',
                    },
                    { name: 'My Data', data: DATA },
                ],
                anchors: twoCell([1, 10 * PX, 1, 0], [4, 20 * PX, 5, 5 * PX], graphicFrame('rId1')),
                charts: [column("'My Data'")],
            }),
        );
        expect(sheets.map((sheet) => sheet.fields.name)).toEqual(['Summary', 'My Data']);
        const [chart] = chartsOf(sheets[0]);
        expect(chart).toMatchObject({ id: 'sheet-0/chart-0', x: 74, y: 20, width: 214, height: 105 });
        expect(typeof chart.index).toBe('string');
        expect(sheets[1].records.chart).toBeUndefined();
        expect(warnings).toEqual([]);
    });

    test('its refs name sheets by id, a quoted name and any case', () => {
        const { sheets } = read(
            workbook({
                sheets: [{ name: 'Summary' }, { name: 'My Data', data: DATA }],
                anchors: twoCell([0, 0, 0, 0], [2, 0, 10, 0], graphicFrame('rId1')),
                charts: [column("'MY DATA'")],
            }),
        );
        const { spec } = readChartSpec(chartsOf(sheets[0])[0]);
        const data = { sheetId: 'sheet-1' };
        expect(spec?.chart.type).toBe('column');
        expect(spec?.data).toMatchObject({
            source: 'range',
            categories: { ...data, row: [1, 3], column: [0, 0] },
            series: [
                { name: { ...data, row: [0, 0], column: [1, 1] }, values: { ...data, row: [1, 3], column: [1, 1] } },
            ],
        });
        // Theme colors: the series takes accent1, as the theme states it.
        expect(spec?.series['x-0']?.color).toBe('#4472c4');
    });

    test('a one-cell anchor takes its size from its ext, an absolute one its place too, each painted in file order', () => {
        const { sheets } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    oneCell([1, 4 * PX, 2, 0], 300 * PX, 200 * PX, graphicFrame('rId1')) +
                    absolute(50 * PX, 60 * PX, 400 * PX, 250 * PX, graphicFrame('rId1')),
                charts: [column('Data')],
            }),
        );
        const [first, second] = chartsOf(sheets[0]).sort((a, b) => a.id.localeCompare(b.id));
        expect(first).toMatchObject({ id: 'sheet-0/chart-0', x: 68, y: 40, width: 300, height: 200 });
        expect(second).toMatchObject({ id: 'sheet-0/chart-1', x: 50, y: 60, width: 400, height: 250 });
        expect(first.index < second.index).toBe(true);
        expect(readChartSpec(first).stored).toEqual(readChartSpec(second).stored);
    });

    // Excel draws a two-cell anchor between its corners whichever comes first.
    test('a two-cell anchor whose to is before its from spans the same cells', () => {
        const { sheets } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors: twoCell([4, 0, 10, 0], [1, 10 * PX, 2, 0], graphicFrame('rId1')),
                charts: [column('Data')],
            }),
        );
        expect(chartsOf(sheets[0])[0]).toMatchObject({ x: 74, y: 40, width: 182, height: 160 });
    });

    // emu() reads up to 2^53 EMU, about 9.4e11 px, which the painter overflows its stack at.
    test("a side past the max is the max, and a place past Excel's grid its edge", () => {
        const FAR = 9e15;
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    oneCell([0, 0, 0, 0], FAR, 200 * PX, graphicFrame('rId1')) +
                    absolute(FAR, 0, 300 * PX, FAR, graphicFrame('rId1')) +
                    twoCell([0, FAR, 0, 0], [2, 0, 3, FAR], graphicFrame('rId1')),
                charts: [column('Data')],
            }),
        );
        const edge = REFERENCE_COLUMN_COUNT * SHEET_DEFAULT_COL_WIDTH;
        expect(
            chartsOf(sheets[0])
                .sort((a, b) => a.id.localeCompare(b.id))
                .map(({ x, y, width, height }) => [x, y, width, height]),
        ).toEqual([
            [0, 0, CHART_MAX_SIDE, 200],
            [edge, 0, 300, CHART_MAX_SIDE],
            [128, 0, CHART_MAX_SIDE, CHART_MAX_SIDE],
        ]);
        expect(warnings).toEqual([]);
    });

    test('a sheet named twice in different case: its refs mean the first', () => {
        const { sheets } = read(
            workbook({
                sheets: [
                    { name: 'Data', data: DATA },
                    { name: 'DATA', data: DATA },
                ],
                anchors: twoCell([0, 0, 0, 0], [2, 0, 10, 0], graphicFrame('rId1')),
                charts: [column('data')],
            }),
        );
        expect(sheets.map((sheet) => sheet.fields.name)).toEqual(['Data', 'DATA (2)']);
        expect(readChartSpec(chartsOf(sheets[0])[0]).spec?.data).toMatchObject({
            source: 'range',
            categories: { sheetId: 'sheet-0' },
        });
    });

    test("a ref ranges can't hold, a defined name, comes in with the caches' numbers inline", () => {
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors: twoCell([0, 0, 0, 0], [3, 0, 10, 0], graphicFrame('rId1')),
                charts: [column('Data', 'Sales')],
            }),
        );
        expect(readChartSpec(chartsOf(sheets[0])[0]).spec?.data).toMatchObject({
            source: 'inline',
            categories: ['North', 'South', 'East'],
            series: [{ name: 'Sales', values: [1, 2, 3] }],
        });
        expect(warnings).toEqual([]);
    });

    test("a chart the reader can't draw, a part that isn't there and an Excel 2016 chart are left out and counted", () => {
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    twoCell([0, 0, 0, 0], [3, 0, 10, 0], graphicFrame('rId1')) +
                    twoCell([0, 0, 12, 0], [3, 0, 20, 0], graphicFrame('rId2')) +
                    twoCell([0, 0, 22, 0], [3, 0, 30, 0], graphicFrame('rId9')),
                charts: [scatter('Data'), column('Data')],
                more: [['rIdX', 'chartEx', '../charts/chartEx1.xml']],
            }),
        );
        expect(chartsOf(sheets[0]).map((chart) => [chart.id, chart.y])).toEqual([['sheet-0/chart-0', 240]]);
        expect(warnings).toEqual([{ code: 'charts-dropped', count: 3 }]);
    });

    // Office draws the columns of two value axes over each other, and Eigen side by side.
    test('a chart of columns on two value axes comes in and counts as simplified, one of columns and a line not', () => {
        const second = (kind: string) =>
            `<c:${kind}>${ser('Data').replaceAll('val="0"', 'val="1"')}<c:axId val="3"/><c:axId val="4"/></c:${kind}>`;
        const combo = (kind: string) =>
            column('Data').replace(
                '<c:catAx>',
                `${second(kind)}<c:catAx><c:axId val="3"/><c:delete val="1"/><c:crossAx val="4"/></c:catAx><c:valAx><c:axId val="4"/><c:crossAx val="3"/><c:crosses val="max"/></c:valAx><c:catAx>`,
            );
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    twoCell([0, 0, 0, 0], [3, 0, 10, 0], graphicFrame('rId1')) +
                    twoCell([0, 0, 12, 0], [3, 0, 20, 0], graphicFrame('rId2')),
                charts: [combo('barChart'), combo('lineChart')],
            }),
        );
        const axes = chartsOf(sheets[0]).map((chart) =>
            Object.values(readChartSpec(chart).spec?.series ?? {}).map(({ type, yAxis }) => [type, yAxis]),
        );
        expect(axes).toEqual([
            [
                [null, 'y'],
                [null, 'y2'],
            ],
            [
                [null, 'y'],
                ['line', 'y2'],
            ],
        ]);
        expect(warnings).toEqual([{ code: 'charts-simplified', count: 1 }]);
    });

    test('a pie over more cells than a pie holds slices for reads its caches, and is left out and counted only when they hold too many too', () => {
        const pie = (cache: string) =>
            chartSpace(
                `<c:pieChart><c:varyColors val="1"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>p</c:v></c:tx><c:val><c:numRef><c:f>Data!$B$1:$B$1048576</c:f>${cache}</c:numRef></c:val></c:ser></c:pieChart>`,
            );
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    twoCell([0, 0, 0, 0], [3, 0, 10, 0], graphicFrame('rId1')) +
                    twoCell([0, 0, 12, 0], [3, 0, 20, 0], graphicFrame('rId2')),
                charts: [
                    pie(
                        `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="2001"/>${pts([1])}</c:numCache>`,
                    ),
                    pie(`<c:numCache><c:formatCode>General</c:formatCode>${pts([1, 2, 3])}</c:numCache>`),
                ],
            }),
        );
        const specs = chartsOf(sheets[0]).map((chart) => readChartSpec(chart).stored);
        expect(specs).toMatchObject([
            { chart: { type: 'pie' }, data: { source: 'inline', series: [{ values: [1, 2, 3] }] } },
        ]);
        expect(warnings).toEqual([{ code: 'charts-dropped', count: 1 }]);
    });

    // A cache declares its points in one tag, and readChart builds them all: each chart placed is charged its part's
    // elements and points, however many anchors name the part.
    test('charts past the element budget are left out, not the workbook', () => {
        const declared = `<c:ser><c:idx val="0"/><c:val><c:numRef><c:f>Data!$B$2:$B$4</c:f><c:numCache><c:ptCount val="2000"/></c:numCache></c:numRef></c:val></c:ser>`;
        const heavy = chartSpace(
            `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${declared.repeat(32)}<c:axId val="1"/><c:axId val="2"/></c:barChart>${AXES}`,
        );
        const count = Math.ceil(MAX_ELEMENTS / (34 * 2000)) + 10;
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors: twoCell([0, 0, 0, 0], [3, 0, 10, 0], graphicFrame('rId1')).repeat(count),
                charts: [heavy],
            }),
        );
        const placed = chartsOf(sheets[0]).length;
        expect(placed).toBeGreaterThan(count - 20);
        expect(warnings).toEqual([{ code: 'charts-dropped', count: count - placed }]);
    });

    // A chart's parts are what the snapshot holds of it, so the output budget counts their text, keys and all.
    test("each chart placed is charged its parts' text", () => {
        const pkg = openPackage(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    twoCell([0, 0, 0, 0], [3, 0, 10, 0], graphicFrame('rId1')) +
                    twoCell([0, 0, 12, 0], [3, 0, 20, 0], graphicFrame('rId1')),
                charts: [column('Data')],
            }),
            IMPORT_MESSAGES.xlsx,
        );
        const path = present(
            drawingPath(pkg.part('xl/worksheets/sheet1.xml'), pkg.relationships('xl/worksheets/sheet1.xml')),
            'the drawing',
        );
        const sheet: SheetContent = {
            id: 'sheet-0',
            fields: { name: 'Data', order: 'a0' },
            cells: [],
            looks: [],
            bands: [],
            rows: [],
            columns: [],
            records: {},
        };
        const charged: number[] = [];
        placeDrawings([{ sheet, chartSheet: false, path }], {
            pkg,
            theme: drawingTheme(optional(() => pkg.part('xl/theme/theme1.xml'))),
            sheetId: (name) => (name.toLowerCase() === 'data' ? 'sheet-0' : undefined),
            spend: () => true,
            charge: (_, text) => charged.push(text),
            mediaName: () => undefined,
            lost: () => {},
        });
        const charts = chartsOf(sheet);
        expect(charts).toHaveLength(2);
        expect(Object.keys(JSON.parse(charts[0].specSeries))).not.toEqual([]);
        const text = (chart: ChartRecord) => CHART_SPEC_PART_KEYS.reduce((sum, key) => sum + chart[key].length, 0);
        expect(charged).toEqual(charts.map(text));
    });

    test("mc:AlternateContent reads the branch in the drawing's vocabulary; shapes are not read", () => {
        const picture = `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="3" name="Picture"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId7"/></xdr:blipFill><xdr:spPr/></xdr:pic>`;
        const shape =
            '<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="4" name="Box"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr/></xdr:sp>';
        const { sheets, warnings } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }],
                anchors:
                    `<mc:AlternateContent><mc:Choice Requires="a14">${twoCell([0, 0, 0, 0], [2, 0, 5, 0], shape)}</mc:Choice><mc:Fallback>${twoCell([0, 0, 1, 0], [2, 0, 5, 0], graphicFrame('rId1'))}</mc:Fallback></mc:AlternateContent>` +
                    twoCell(
                        [0, 0, 10, 0],
                        [2, 0, 15, 0],
                        `<mc:AlternateContent><mc:Choice Requires="xdr">${graphicFrame('rId1')}</mc:Choice><mc:Fallback>${shape}</mc:Fallback></mc:AlternateContent>`,
                    ) +
                    twoCell([0, 0, 20, 0], [2, 0, 25, 0], picture) +
                    twoCell([0, 0, 30, 0], [2, 0, 35, 0], shape),
                charts: [column('Data')],
            }),
        );
        expect(chartsOf(sheets[0]).map((chart) => chart.y)).toEqual([20, 200]);
        // The picture names no part.
        expect(warnings).toEqual([{ code: 'images-dropped', count: 1 }]);
    });
});

// A drawing of pictures, each `[id, target]` relationship an image part with these bytes, beside a column chart as rId1.
// Every sheet shows it.
function pictures(
    anchors: string,
    images: [id: string, target: string, data: Uint8Array][],
    sheets: FixtureSheet[] = [{ name: 'Data', data: DATA }],
): Uint8Array {
    const base = workbook({
        sheets,
        drawn: sheets.map((_, index) => index),
        anchors,
        charts: [column('Data')],
        more: images.map(([id, target]): [string, string, string] => [id, 'image', target]),
    });
    const zip = openZip(base);
    const entries = zip.names().map((name) => ({ name, data: zip.read(name) ?? new Uint8Array() }));
    const types = entries.find((entry) => entry.name === '[Content_Types].xml');
    if (types)
        types.data = new TextEncoder().encode(
            new TextDecoder()
                .decode(types.data)
                .replace(
                    '<Default Extension="xml"',
                    `${[...IMAGE_EXTENSION_BY_MIME, ['image/jpeg', 'jpg']]
                        .map(([mime, extension]) => `<Default Extension="${extension}" ContentType="${mime}"/>`)
                        .join('')}<Default Extension="xml"`,
                ),
        );
    const media = images.map(([, target, data]) => ({ name: `xl/${target.replace('../', '')}`, data }));
    return writeZip([...entries, ...media]);
}

const pic = (id: string, xfrm = '') =>
    `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="3" name="Picture"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`;
const turned = (degrees: number) =>
    `<a:xfrm rot="${degrees * 60_000}"><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm>`;

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');

function readPictures(bytes: Uint8Array, maxMediaBytes = 1024 * 1024) {
    const { sheets, media, warnings } = read(bytes, maxMediaBytes);
    const images = imagesOf(sheets[0]);
    return { sheet: sheets[0], images, media, warnings };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Placing an anchor walks the tracks before its corners, so a far one costs its columns and rows. One small part may be
// named by any number of anchors.
describe('anchors far down the grid', () => {
    test.each([
        ['chart', graphicFrame('rId1'), chartsOf, 'charts-dropped'],
        ['picture', pic('rIdP'), imagesOf, 'images-dropped'],
    ] as const)('of a %s are charged their tracks, and those past the budget left out', (_, body, placedOn, code) => {
        const far = (REFERENCE_COLUMN_COUNT - 2 + REFERENCE_ROW_COUNT - 2) * 2;
        const count = Math.floor(MAX_ELEMENTS / far) + 3;
        const anchor = twoCell(
            [REFERENCE_COLUMN_COUNT - 2, 0, REFERENCE_ROW_COUNT - 2, 0],
            [REFERENCE_COLUMN_COUNT - 1, 0, REFERENCE_ROW_COUNT - 1, 0],
            body,
        );
        const { sheets, warnings } = read(pictures(anchor.repeat(count), [['rIdP', '../media/image1.png', PIXEL_PNG]]));
        const placed = placedOn(sheets[0]).length;
        expect(placed).toBeGreaterThan(0);
        expect(placed).toBeLessThan(count - 2);
        expect(warnings).toEqual([{ code, count: count - placed }]);
    });
});

describe('a worksheet picture', () => {
    // As the docx reader reads one, the branch the reader understands, here the fallback.
    test('a blipFill in mc:AlternateContent is the branch the reader understands', () => {
        const wrapped = pic('rIdP').replace(
            /<xdr:blipFill>.*<\/xdr:blipFill>/,
            (blipFill) =>
                `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${blipFill.replace('rIdP', 'rIdX')}</mc:Choice><mc:Fallback>${blipFill}</mc:Fallback></mc:AlternateContent>`,
        );
        const { images, media, warnings } = readPictures(
            pictures(twoCell([0, 0, 1, 0], [2, 0, 5, 0], wrapped), [['rIdP', '../media/image1.png', PIXEL_PNG]]),
        );
        expect([images.length, media.length]).toEqual([1, 1]);
        expect(warnings).toEqual([]);
    });

    test('a photo Excel turns loses the mark that would turn it again', () => {
        const { images, media } = readPictures(
            pictures(absolute(0, 0, 40 * PX, 20 * PX, pic('rIdP', turned(90))), [
                ['rIdP', '../media/image1.jpg', new Uint8Array(markedJpeg(6))],
            ]),
        );
        expect(images.map((image) => image.angle)).toEqual([90]);
        expect(media.map(({ data }) => data)).toEqual([markedJpeg(1)]);
    });

    test('a two-cell, a one-cell and an absolute anchor each place it, painted in file order among the charts', () => {
        const { sheet, images, media, warnings } = readPictures(
            pictures(
                twoCell([0, 10 * PX, 1, 0], [2, 0, 5, 0], pic('rIdP')) +
                    twoCell([0, 0, 10, 0], [3, 0, 20, 0], graphicFrame('rId1')) +
                    oneCell([1, 4 * PX, 2, 0], 30 * PX, 20 * PX, pic('rIdP')) +
                    absolute(50 * PX, 60 * PX, 40 * PX, 25 * PX, pic('rIdJ')),
                [
                    ['rIdP', '../media/image1.png', PIXEL_PNG],
                    ['rIdJ', '../media/image2.jpg', JPEG],
                ],
            ),
        );
        expect(warnings).toEqual([]);
        // Excel's default column is 64 px.
        expect(images.map(({ x, y, width, height }) => [x, y, width, height])).toEqual([
            [10, 20, 118, 80],
            [68, 40, 30, 20],
            [50, 60, 40, 25],
        ]);
        expect(images.every((image) => UUID.test(image.id) && image.angle === undefined)).toBe(true);
        const [chart] = chartsOf(sheet);
        expect([
            images[0].index < chart.index,
            chart.index < images[1].index,
            images[1].index < images[2].index,
        ]).toEqual([true, true, true]);
        // One media file a part, however many pictures show it, named by the import's prefix.
        const [png, jpeg] = media;
        expect(png.name).toMatch(/^xlsx-[0-9a-f-]{36}-image-1\.png$/);
        expect(jpeg.name).toBe(png.name.replace('image-1.png', 'image-2.jpeg'));
        expect(images.map((image) => image.mediaName)).toEqual([png.name, png.name, jpeg.name]);
        expect(media.map(({ contentType, data }) => [contentType, [...data]])).toEqual([
            ['image/png', [...PIXEL_PNG]],
            ['image/jpeg', [...JPEG]],
        ]);
        expect(
            readPictures(
                pictures(twoCell([0, 0, 0, 0], [1, 0, 1, 0], pic('rIdP')), [['rIdP', '../media/a.png', PIXEL_PNG]]),
            ).media[0].name,
        ).not.toBe(png.name);
    });

    test('its turn is its a:xfrm rot, and sideways its anchor is its box turned a quarter', () => {
        const { images } = readPictures(
            pictures(
                // 50 by 200 about (200, 125) in px, B2 and on at Excel's 64 px columns.
                twoCell([2, 47 * PX, 1, 5 * PX], [3, 33 * PX, 11, 5 * PX], pic('rIdP', turned(90))) +
                    twoCell([1, 0, 5, 0], [3, 0, 7, 10 * PX], pic('rIdP', turned(30))) +
                    twoCell([1, 0, 5, 0], [3, 0, 7, 10 * PX], pic('rIdP', turned(-90))),
                [['rIdP', '../media/image1.png', PIXEL_PNG]],
            ),
        );
        expect(images.map(({ x, y, width, height, angle }) => [x, y, width, height, angle])).toEqual([
            [100, 100, 200, 50, 90],
            [64, 100, 128, 50, 30],
            [103, 61, 50, 128, 270],
        ]);
    });

    // The a:srcRect is the one Excel on the web wrote for a photo cropped on its left.
    test('its a:srcRect is its crop and its a:xfrm flips it; a crop that leaves nothing is counted, the picture whole', () => {
        const cropped = (srcRect: string, flips = '') =>
            pic('rIdP', `<a:xfrm${flips}><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm>`).replace(
                '<a:stretch>',
                `${srcRect}<a:stretch>`,
            );
        const { images, warnings } = readPictures(
            pictures(
                [
                    cropped('<a:srcRect l="21189"/>'),
                    cropped('<a:srcRect t="-10%" b="25000"/>', ' rot="1800000" flipH="1" flipV="true"'),
                    cropped('<a:srcRect/>', ' flipH="0"'),
                    cropped('<a:srcRect l="60000" r="40000"/>', ' flipV="1"'),
                ]
                    .map((picture, i) => twoCell([0, 0, i, 0], [1, 0, i + 1, 0], picture))
                    .join(''),
                [['rIdP', '../media/image1.png', PIXEL_PNG]],
            ),
        );
        expect(images.map(({ id, index, x, y, width, height, mediaName, ...rest }) => rest)).toEqual([
            { crop: '0.21189 0 0 0' },
            { angle: 30, crop: '0 -0.1 0 0.25', flipH: 1, flipV: 1 },
            {},
            { flipV: 1 },
        ]);
        expect(warnings).toEqual([{ code: 'crops-dropped', count: 1 }]);
    });

    // 10,000 junk elements at every level a picture is read from: once a sheet, 50 sheets scan millions of them.
    test('sheets that share a drawing read it once, each placing and counting its pictures by itself', async () => {
        const junk = '<a:x/>'.repeat(10_000);
        const picture = pic('rIdP', `${junk}<a:xfrm rot="1800000" flipH="1"/>`)
            .replace('<xdr:blipFill>', `${junk}<xdr:blipFill>${junk}`)
            .replace('<a:stretch>', `<a:srcRect l="60000" r="40000"/>${junk}<a:stretch>`);
        const anchors = `${junk}${'<xdr:oneCellAnchor/>'.repeat(10_000)}${twoCell([0, 0, 0, 0], [1, 0, 1, 0], `${junk}${picture}`)}`;
        const sheets = Array.from({ length: 50 }, (_, i) => ({
            name: `S${i}`,
            before: `<sheetFormatPr defaultColWidth="${10 + i}" defaultRowHeight="15"/>`,
        }));
        const bytes = pictures(anchors, [['rIdP', '../media/image1.png', PIXEL_PNG]], sheets);
        const scanned = await countCalls(2_000_000, countXmlScans, () => {
            const book = read(bytes);
            const images = book.sheets.map(imagesOf);
            expect(images.map((held) => held.length)).toEqual(sheets.map(() => 1));
            expect(new Set(images.map(([image]) => image.width)).size).toBe(50);
            expect(images.every(([image]) => image.angle === 30 && image.flipH === 1)).toBe(true);
            expect(book.media).toHaveLength(1);
            expect(book.warnings).toEqual([{ code: 'crops-dropped', count: 50 }]);
        });
        expect(scanned).toBeLessThan(2_000_000);
    });

    test("an SVG comes in as its svgBlip; EMF, WMF and TIFF, and a part that isn't there, are left out and counted", () => {
        const svgBlip = `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="3" name="Picture"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rIdP"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rIdS"/></a:ext></a:extLst></a:blip></xdr:blipFill><xdr:spPr/></xdr:pic>`;
        const { images, media, warnings } = readPictures(
            pictures(
                twoCell([0, 0, 0, 0], [1, 0, 1, 0], svgBlip) +
                    twoCell([0, 0, 2, 0], [1, 0, 3, 0], pic('rIdE')) +
                    twoCell([0, 0, 4, 0], [1, 0, 5, 0], pic('rIdW')) +
                    twoCell([0, 0, 6, 0], [1, 0, 7, 0], pic('rIdT')) +
                    twoCell([0, 0, 8, 0], [1, 0, 9, 0], pic('rIdGone')),
                [
                    ['rIdP', '../media/image1.png', PIXEL_PNG],
                    ['rIdS', '../media/image2.svg', SVG_BYTES],
                    ['rIdE', '../media/image3.emf', JPEG],
                    ['rIdW', '../media/image4.wmf', JPEG],
                    ['rIdT', '../media/image5.tiff', JPEG],
                ],
            ),
        );
        expect(media.map(({ name, contentType }) => [name.slice(-11), contentType])).toEqual([
            ['image-1.svg', 'image/svg+xml'],
        ]);
        expect(images.map((image) => image.mediaName)).toEqual([media[0].name]);
        expect(warnings).toEqual([{ code: 'images-dropped', count: 4 }]);
    });

    test('a WebP comes in, as a browser and sharp both draw one', () => {
        const { media, warnings } = readPictures(
            pictures(twoCell([0, 0, 0, 0], [1, 0, 1, 0], pic('rIdP')), [['rIdP', '../media/image1.webp', JPEG]]),
        );
        expect(media.map(({ contentType }) => contentType)).toEqual(['image/webp']);
        expect(warnings).toEqual([]);
    });

    // markitdown's sample, written by openpyxl: four PNGs over three sheets, each a one-cell anchor at 300 by 80 px.
    test("a real workbook's pictures come in, each sheet's in file order", () => {
        const bytes = readFileSync(
            join(import.meta.dir, '../../../fixtures/workbooks/markitdown-xlsx_multiple_images.xlsx'),
        );
        const { sheets, media, warnings } = read(bytes, 1024 * 1024);
        expect(warnings).toEqual([]);
        const placed = sheets.map((sheet) =>
            [...imagesOf(sheet), ...chartsOf(sheet)]
                .sort((a, b) => (a.index < b.index ? -1 : 1))
                .map(({ x, y, width, height }) => [x, y, width, height]),
        );
        expect(placed).toEqual([
            [
                [0, 60, 300, 80],
                [0, 160, 300, 80],
            ],
            [[0, 60, 300, 80]],
            [[0, 60, 300, 80]],
        ]);
        const names = sheets.flatMap((sheet) => imagesOf(sheet).map((image) => image.mediaName));
        expect(media.map((item) => item.name)).toEqual(names);
        expect(media.map((item) => item.data.subarray(1, 4).toString())).toEqual(['PNG', 'PNG', 'PNG', 'PNG']);
    });

    test('pictures past the media budget are left out and counted, not the workbook', () => {
        const anchors = (count: number) =>
            Array.from({ length: count }, (_, i) => twoCell([0, 0, i, 0], [1, 0, i + 1, 0], pic(`rIdP${i}`))).join('');
        const parts = (count: number) =>
            Array.from({ length: count }, (_, i): [string, string, Uint8Array] => [
                `rIdP${i}`,
                `../media/image${i + 1}.png`,
                PIXEL_PNG,
            ]);
        const bytes = readPictures(pictures(anchors(3), parts(3)), PIXEL_PNG.length * 2);
        expect([bytes.images.length, bytes.media.length]).toEqual([2, 2]);
        expect(bytes.warnings).toEqual([{ code: 'images-dropped', count: 1 }]);
        const count = MAX_MEDIA_PARTS + 2;
        const many = readPictures(pictures(anchors(count), parts(count)));
        expect([many.images.length, many.media.length]).toEqual([MAX_MEDIA_PARTS, MAX_MEDIA_PARTS]);
        expect(many.warnings).toEqual([{ code: 'images-dropped', count: 2 }]);
    });

    test("mc:AlternateContent around a picture reads the branch in the drawing's vocabulary", () => {
        const { images } = readPictures(
            pictures(
                twoCell(
                    [0, 0, 1, 0],
                    [1, 0, 2, 0],
                    `<mc:AlternateContent><mc:Choice Requires="a14">${pic('rIdX')}</mc:Choice><mc:Fallback>${pic('rIdP')}</mc:Fallback></mc:AlternateContent>`,
                ),
                [['rIdP', '../media/image1.png', PIXEL_PNG]],
            ),
        );
        expect(images.map(({ y, height }) => [y, height])).toEqual([[20, 20]]);
    });
});

describe('a chart sheet', () => {
    const chartSheet = (name: string, after = ''): FixtureSheet => ({ name, chartSheet: true, after });

    test('is a tab of its own in workbook order, holding its chart at the top left at its size', () => {
        const { sheets } = read(
            workbook({
                sheets: [{ name: 'Data', data: DATA }, chartSheet('Chart1'), { name: 'Notes' }],
                drawn: [1],
                anchors: absolute(10 * PX, 10 * PX, 977 * PX, 638 * PX, graphicFrame('rId1')),
                charts: [column('Data')],
            }),
        );
        expect(sheets.map((sheet) => [sheet.fields.name, sheet.id, sheet.cells])).toEqual([
            ['Data', 'sheet-0', expect.any(Array)],
            ['Chart1', 'sheet-1', []],
            ['Notes', 'sheet-2', []],
        ]);
        expect(chartsOf(sheets[1])).toEqual([
            {
                id: 'sheet-1/chart-0',
                index: expect.any(String),
                x: 0,
                y: 0,
                width: 977,
                height: 638,
                angle: 0,
                // Excel's automatic look where the part states none: the theme's bg1, a 0.75 pt light gray border,
                // curved corners, its tx1 for the labels, axes 0.75 pt of tx1 at a 75% tint, and bars as wide.
                fill: solidFill('#ffffff'),
                strokeColor: '#d9d9d9',
                strokeWidth: 1,
                strokeStyle: 'solid',
                corners: 'curved',
                roughness: 0,
                color: '#000000',
                axisColor: '#8c8c8c',
                axisWidth: 1,
                axisStyle: 'solid',
                seriesFillStyle: 'solid',
                seriesStrokeWidth: 1,
                specChart: expect.any(String),
                specTitle: expect.any(String),
                specLegend: expect.any(String),
                specAxes: expect.any(String),
                specPlots: expect.any(String),
                specSeries: expect.any(String),
                specPoints: expect.any(String),
                specData: expect.any(String),
            },
        ]);
        expect(readChartSpec(chartsOf(sheets[1])[0]).spec?.data).toMatchObject({
            source: 'range',
            categories: { sheetId: 'sheet-0' },
        });
    });

    test("one whose anchor names no size takes Excel's page; one the reader can't draw is an empty tab", () => {
        const sized = read(
            workbook({
                sheets: [chartSheet('Chart1')],
                anchors: twoCell([0, 0, 0, 0], [3, 0, 3, 0], graphicFrame('rId1')),
                charts: [column('Data')],
            }),
        );
        expect(chartsOf(sized.sheets[0])[0]).toMatchObject({ x: 0, y: 0, ...CHART_SHEET_SIZE });
        const unsupported = read(
            workbook({
                sheets: [chartSheet('Chart1'), { name: 'Data', data: DATA }],
                anchors: absolute(0, 0, 600 * PX, 400 * PX, graphicFrame('rId1')),
                charts: [scatter('Data')],
            }),
        );
        expect(unsupported.sheets.map((sheet) => [sheet.fields.name, sheet.records.chart])).toEqual([
            ['Chart1', undefined],
            ['Data', undefined],
        ]);
        expect(unsupported.warnings).toEqual([{ code: 'charts-dropped', count: 1 }]);
    });

    // LibreOffice's tdf107586 was refused as "only chart sheets".
    test('a workbook of chart sheets only imports, a chart of cached numbers on each', () => {
        const { sheets } = read(
            workbook({
                sheets: [chartSheet('Chart1', '<sheetPr><tabColor rgb="FFFF0000"/></sheetPr>')],
                anchors: absolute(0, 0, 600 * PX, 400 * PX, graphicFrame('rId1')),
                charts: [column('Gone')],
            }),
        );
        expect(sheets).toHaveLength(1);
        expect(sheets[0].fields).toMatchObject({ name: 'Chart1', color: '#FF0000' });
        // The sheet its refs name is none of the workbook's, as an external ref's isn't: its caches come in inline.
        expect(readChartSpec(chartsOf(sheets[0])[0]).spec?.data).toMatchObject({
            source: 'inline',
            series: [{ values: [1, 2, 3] }],
        });
    });
});
