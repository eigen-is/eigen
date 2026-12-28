import { describe, expect, test } from 'bun:test';
import {
    DEFAULT_CHART_SERIES_STYLE,
    FLAT_CHART_LOOK,
    MAX_CHART_POINTS,
    newChartSpecParts,
    readChartSpec,
    sampleChartSpec,
} from '@workspace/lib/charts';
import type { SheetChart, SheetImage } from '@workspace/lib/sheets';
import { floatingOf, REFERENCE_ROW_COUNT } from '@workspace/lib/sheets';
import type { ImageRecord, SheetContent } from '@workspace/lib/sheets/ops';
import { serializeFill, solidFill } from '@workspace/lib/vector';
import type { XmlElement } from '../../../../lib/core/xml';
import { hasXmlName, xmlElements, xmlTrimmedText } from '../../../../lib/core/xml';
import { MAX_DECOMPRESSED_BYTES, openZip } from '../../../../lib/core/zip';
import type { CountedWarningCode, TransformWarning } from '../../../../lib/document/transform/protocol';
import { toTransferableBuffer, toTransferableText } from '../../../../lib/document/transform/protocol';
import type { PackageImages, PackageMedia } from '../../../../lib/export/export-image';
import { packageImages } from '../../../../lib/export/export-image';
import { drawingOf } from '../../../../lib/export/sheets/xlsx/drawing';
import { readXlsx } from '../../../../lib/import/sheets/xlsx/from-xlsx';
import { A_NS, EMU_PER_PX, parseOoxml, XDR_NS } from '../../../../lib/ooxml/ooxml';
import { CHART_CONTENT_TYPE } from '../../../../lib/ooxml/ooxml-chart';
import type { PackagePart } from '../../../../lib/ooxml/opc';
import { DRAWING_CONTENT_TYPE, pxToColumnWidth } from '../../../../lib/ooxml/spreadsheetml';
import { seriesIdsByPlace } from '../../../../scripts/office-audit';
import { withDataLabels } from '../../../fixtures/chart-parts';
import { importedSheets } from '../../../fixtures/imported-sheets';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf } from '../../../fixtures/sheets-book';
import { exportXlsx, xlsxFixture } from '../../../fixtures/xlsx';

// A sheet's charts as its drawing part, read back by Eigen's own xlsx reader: each chart over the same pixels of the
// same cells, and its spec the same.

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
// A fixture without styles reads its column widths in Excel's fallback digit.
const DIGIT = 7;

const range = (row: [number, number], column: [number, number]) => ({ sheetId: 'sheet-1', row, column });

// Sales by region in My Data: names down A2:A4, numbers in B2:B4 under B1.
const RANGE_SPEC = newChartSpecParts({
    ...sampleChartSpec('column'),
    title: { text: 'Sales' },
    data: {
        source: 'range',
        categories: range([1, 3], [0, 0]),
        series: [{ id: 's-1', name: range([0, 0], [1, 1]), values: range([1, 3], [1, 1]) }],
    },
});

const RANGED: SheetChart = { id: 'ranged', index: 'a1', x: 50, y: 30, width: 400, height: 300, ...RANGE_SPEC };
const INLINE: SheetChart = {
    id: 'inline',
    index: 'a0',
    x: 0,
    y: 0,
    width: 300,
    height: 200,
    ...newChartSpecParts(sampleChartSpec('line')),
};

const DATA_XML =
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Region</t></is></c><c r="B1" t="inlineStr"><is><t>Sales</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>North</t></is></c><c r="B2"><v>1</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>South</t></is></c><c r="B3"><v>2</v></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>East</t></is></c><c r="B4"><v>3</v></c></row>';

// B is 140 px and C hidden; row 2 is 40 px and row 4 hidden; the rest 100 by 20.
// Each floating object is a record under its id.
const recordsOf = <T extends { id: string }>(objects: readonly T[]) =>
    Object.fromEntries(objects.map(({ id, ...record }) => [id, record]));
function summary({ charts = [RANGED, INLINE], images = [] }: { charts?: SheetChart[]; images?: SheetImage[] } = {}) {
    return {
        id: 'sheet-0',
        name: 'Summary',
        fields: { defaultColWidth: 100, defaultRowHeight: 20 },
        columns: [
            [[1, 1], { size: 140 }],
            [[2, 2], { hidden: 1 }],
        ],
        rows: [
            [[1, 1], { size: 40 }],
            [[3, 3], { hidden: 1 }],
        ],
        records: { chart: recordsOf(charts), image: recordsOf(images) },
    } satisfies SheetSpec;
}
const MY_DATA_SPEC: SheetSpec = {
    id: 'sheet-1',
    name: 'My Data',
    cells: { A1: 'Region', B1: 'Sales', A2: 'North', B2: 1, A3: 'South', B3: 2, A4: 'East', B4: 3 },
};
const pictured = (images: SheetImage[]): SheetSpec => ({
    id: 'pictures',
    name: 'Pictures',
    records: { image: recordsOf(images) },
});

// The first sheet's drawing, the workbook's charts reading the book's cells.
function drawingIn(
    specs: SheetSpec[],
    number: number,
    pictures: PackageImages,
    lost: (code: CountedWarningCode) => void,
) {
    const book = bookOf(...specs);
    return drawingOf(book.sheets()[0], number, {
        book,
        sheetName: (id) => book.sheet(id)?.fields.name,
        pictures,
        lost,
    });
}

// The geometry above as SpreadsheetML, which X1's worksheet writes.
const GEOMETRY = `<sheetFormatPr defaultColWidth="${pxToColumnWidth(100, DIGIT)}" defaultRowHeight="15"/><cols><col min="2" max="2" width="${pxToColumnWidth(140, DIGIT)}" customWidth="1"/><col min="3" max="3" width="${pxToColumnWidth(100, DIGIT)}" hidden="1"/></cols>`;
const ROWS = '<row r="2" ht="30" customHeight="1"/><row r="4" hidden="1"/>';

function xml([, body]: PackagePart): string {
    return typeof body === 'string' ? body : [...body()].join('');
}

// The workbook with Summary's drawing, read back.
function roundTrip(specs: SheetSpec[]): {
    sheets: SheetContent[];
    warnings: TransformWarning[];
    lost: CountedWarningCode[];
} {
    const lost: CountedWarningCode[] = [];
    const drawing = drawingIn(specs, 1, noPictures(), (code) => lost.push(code));
    if (!drawing) throw new Error('no drawing');
    const bytes = xlsxFixture({
        sheets: [
            { name: 'Summary', before: GEOMETRY, data: ROWS, after: '<drawing r:id="rIdD"/>' },
            { name: 'My Data', data: DATA_XML },
        ],
        types: drawing.parts
            .map(([path, , type]) => (type ? `<Override PartName="/${path}" ContentType="${type}"/>` : ''))
            .join(''),
        parts: [
            {
                name: 'xl/worksheets/_rels/sheet1.xml.rels',
                data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdD" Type="${R}/drawing" Target="/${drawing.path}"/></Relationships>`,
            },
            ...drawing.parts.map((part) => ({ name: part[0], data: xml(part) })),
        ],
    });
    const read = readXlsx(bytes, {
        maxMediaBytes: MAX_DECOMPRESSED_BYTES,
        reserved: [],
        sheetId: (index) => `sheet-${index}`,
    });
    return { sheets: read.sheets, warnings: read.warnings, lost };
}

const boxOf = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({
    x,
    y,
    width,
    height,
});

function noPictures(): PackageImages {
    return packageImages([], 'xl/media');
}

const PNG: PackageMedia = {
    name: 'photo.png',
    contentType: 'image/png',
    data: toTransferableBuffer(PIXEL_PNG),
    width: 1,
    height: 1,
};
const SVG: PackageMedia = {
    name: 'drawing.svg',
    contentType: 'image/svg+xml',
    data: toTransferableText('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    png: toTransferableBuffer(PIXEL_PNG),
    width: 10,
    height: 10,
};

// Below the line, between the two charts, and above them turned a third of the way to upright.
const BELOW: SheetImage = { id: 'below', index: 'a0V', x: 20, y: 10, width: 60, height: 30, mediaName: 'photo.png' };
const ABOVE: SheetImage = { ...BELOW, id: 'above', index: 'a2', x: 120, angle: 30 };

describe('drawingOf', () => {
    test('each chart reads back over the same pixels with the same spec, in paint order', () => {
        const { sheets, warnings, lost } = roundTrip([summary(), MY_DATA_SPEC]);
        expect(warnings).toEqual([]);
        expect(lost).toEqual([]);
        expect(sheets[0].fields.defaultColWidth).toBe(100);
        const charts = Object.values(sheets[0].records.chart ?? {}).sort((a, b) => a.index.localeCompare(b.index));
        const written = [INLINE, RANGED];
        expect(charts.map(boxOf)).toEqual(written.map(boxOf));
        expect(charts.map((chart) => readChartSpec(chart).spec).map((spec) => spec && seriesIdsByPlace(spec))).toEqual(
            written.map((chart) => readChartSpec(chart).spec),
        );
    });

    test('a stacked area chart reads back as itself, its fill opacity and its points on the ticks', () => {
        const spec = readChartSpec(RANGED).spec;
        if (!spec) throw new Error('the fixture reads');
        const area = {
            ...spec,
            chart: { ...spec.chart, type: 'area', blanks: 'zero' },
            plots: { ...spec.plots, area: { stacking: 'stacked', fillOpacity: 45 } },
        } as const;
        const { sheets, lost } = roundTrip([
            summary({ charts: [{ ...RANGED, ...newChartSpecParts(area) }] }),
            MY_DATA_SPEC,
        ]);
        expect(lost).toEqual([]);
        const [back] = Object.values(sheets[0].records.chart ?? {});
        const read = readChartSpec(back).spec;
        expect(read && seriesIdsByPlace(read)).toEqual(area);
    });

    test('a bar and a column chart, stacked or not, either way round, read back as themselves', () => {
        const spec = readChartSpec(RANGED).spec;
        if (!spec) throw new Error('the fixture reads');
        const { x } = spec.axes;
        // A bar chart's own direction is maxMin, top down, and a column chart's minMax; the other reads back as stored.
        for (const [orientation, against] of [
            ['vertical', true],
            ['horizontal', false],
        ] as const) {
            for (const [stacking, reversed] of [
                ['none', null],
                ['stacked', against],
            ] as const) {
                const turned = {
                    ...spec,
                    chart: { ...spec.chart, orientation },
                    axes: { ...spec.axes, x: { ...x, scale: { ...x.scale, reversed } } },
                    plots: { ...spec.plots, column: { stacking } },
                };
                const { sheets, lost } = roundTrip([
                    summary({ charts: [{ ...RANGED, ...newChartSpecParts(turned) }] }),
                    MY_DATA_SPEC,
                ]);
                expect(lost).toEqual([]);
                const [back] = Object.values(sheets[0].records.chart ?? {});
                const read = readChartSpec(back).spec;
                expect(read && seriesIdsByPlace(read)).toEqual(turned);
            }
        }
    });

    test('a 100% stacked chart with data labels reads back with its labels, its axis a share', () => {
        const spec = readChartSpec(RANGED).spec;
        if (!spec) throw new Error('the fixture reads');
        const labelled = withDataLabels({ ...spec, plots: { ...spec.plots, column: { stacking: 'percent' } } }, [
            's-1',
        ]);
        const { sheets, lost } = roundTrip([
            summary({ charts: [{ ...RANGED, ...newChartSpecParts(labelled) }] }),
            MY_DATA_SPEC,
        ]);
        expect(lost).toEqual([]);
        const [back] = Object.values(sheets[0].records.chart ?? {});
        const read = readChartSpec(back).spec;
        expect(read && seriesIdsByPlace(read)).toEqual(labelled);
    });

    test("a chart's look reads back as it was, but for its seed; one without a look reads flat", () => {
        const look = {
            fill: solidFill('#fafaf0'),
            strokeColor: '#99887780',
            strokeWidth: 4,
            corners: 'curved' as const,
            color: '#112233',
            axisColor: '#44556680',
            axisWidth: 3,
            seriesFillStyle: 'none' as const,
            seriesStrokeWidth: 1.5,
        };
        const { sheets } = roundTrip([summary({ charts: [INLINE, { ...RANGED, ...look }] }), MY_DATA_SPEC]);
        const [inline, ranged] = Object.values(sheets[0].records.chart ?? {}).sort((a, b) =>
            a.index.localeCompare(b.index),
        );
        expect(ranged).toMatchObject(look);
        const { seed: _, ...flat } = FLAT_CHART_LOOK;
        expect(inline).toMatchObject(flat);
    });

    test("a line series' own width reads back as it was, the axes keeping theirs", () => {
        const look = { axisWidth: 1, seriesStrokeWidth: 3 };
        const { sheets } = roundTrip([summary({ charts: [{ ...INLINE, ...look }] }), MY_DATA_SPEC]);
        expect(Object.values(sheets[0].records.chart ?? {})).toEqual([expect.objectContaining(look)]);
    });

    test('a two-cell anchor names the cells its corners land in, past hidden tracks', () => {
        const drawing = drawingIn([summary(), MY_DATA_SPEC], 1, noPictures(), () => {});
        const root = drawing && parseOoxml(xml(drawing.parts[0]));
        if (!root) throw new Error('no drawing');
        const corners = xmlElements(root).map(cellsOf);
        // A1 to D11 for the line; x 450 is past A, B and the hidden C, 10 px into F, and y 330 past the hidden row 4.
        expect(corners).toEqual([
            [
                [0, 0, 0, 0],
                [3, 60, 10, 0],
            ],
            [
                [0, 50, 1, 10],
                [5, 10, 16, 10],
            ],
        ]);
    });

    test("a corner past the grid's last column lands in it, the rest its offset", () => {
        // Columns A to XFC take 240 + 16,380 * 100 px, so XFD starts at 1,638,240.
        const far = { ...INLINE, x: 1_638_270 };
        const drawing = drawingIn([summary({ charts: [far] }), MY_DATA_SPEC], 1, noPictures(), () => {});
        const root = drawing && parseOoxml(xml(drawing.parts[0]));
        if (!root) throw new Error('no drawing');
        expect(xmlElements(root).map(cellsOf)).toEqual([
            [
                [16383, 30, 0, 0],
                [16383, 330, 10, 0],
            ],
        ]);
    });

    test('names its parts after the sheet, with their content types, the same bytes every time', () => {
        const write = () => drawingIn([summary(), MY_DATA_SPEC], 3, noPictures(), () => {});
        const drawing = write();
        expect(drawing?.path).toBe('xl/drawings/drawing3.xml');
        expect(drawing?.parts.map(([path, , type]) => [path, type])).toEqual([
            ['xl/drawings/drawing3.xml', DRAWING_CONTENT_TYPE],
            ['xl/drawings/_rels/drawing3.xml.rels', undefined],
            ['xl/charts/chart3_1.xml', CHART_CONTENT_TYPE],
            ['xl/charts/chart3_2.xml', CHART_CONTENT_TYPE],
        ]);
        expect(drawing?.parts.map(xml)).toEqual(write()?.parts.map(xml));
        expect(drawing && xml(drawing.parts[1])).toContain('Target="../charts/chart3_1.xml"');
    });

    test("a chart whose spec doesn't parse is left out and counted, and a sheet without charts has no drawing", () => {
        const lost: CountedWarningCode[] = [];
        const bad: SheetChart = { ...INLINE, id: 'bad', specChart: '{' };
        expect(drawingIn([summary({ charts: [bad] })], 1, noPictures(), (code) => lost.push(code))).toBeUndefined();
        expect(lost).toEqual(['charts-dropped']);
        expect(drawingIn([MY_DATA_SPEC], 2, noPictures(), () => {})).toBeUndefined();
        const mixed = summary({ charts: [RANGED, INLINE, bad] });
        expect(drawingIn([mixed, MY_DATA_SPEC], 1, noPictures(), (code) => lost.push(code))?.parts).toHaveLength(4);
        expect(lost).toEqual(['charts-dropped', 'charts-dropped']);
    });

    test('a chart whose look no chart part paints, or that Sheets turns, is counted once, a flat one not', () => {
        const hatched = solidFill('#ff0000', 'hachure');
        const lostFor = (look: Partial<SheetChart>) => {
            const lost: CountedWarningCode[] = [];
            drawingIn([summary({ charts: [{ ...INLINE, ...look }] })], 1, noPictures(), (code) => lost.push(code));
            return lost;
        };
        expect(lostFor({})).toEqual([]);
        const gradient = serializeFill({ type: 'gradient', from: '#000000', to: '#ffffff', angle: 0, style: 'solid' });
        for (const look of [
            { roughness: 1 },
            { fill: hatched },
            { fill: gradient },
            { strokeStyle: 'dashed' as const, strokeColor: '#000000' },
            { axisStyle: 'dotted' as const },
            { seriesFillStyle: 'zigzag' as const },
            { angle: 30 },
        ]) {
            expect(lostFor(look)).toEqual(['charts-simplified']);
        }
        // An unfilled series is written as it draws, and a dashed border that is off draws nothing.
        expect(lostFor({ seriesFillStyle: 'none', strokeStyle: 'dashed' })).toEqual([]);
        expect(lostFor({ roughness: 2, axisStyle: 'dotted', fill: hatched, angle: 90 })).toEqual(['charts-simplified']);
    });

    // B2:B4 resolves to three slices; a whole column, an area and one point too many resolve to none.
    test.each([
        ['B2:B4', range([1, 3], [1, 1]), 3],
        ['a whole column', range([0, REFERENCE_ROW_COUNT - 1], [1, 1]), 0],
        ['an area', range([1, 3], [0, 1]), 0],
        ['one point too many', range([0, MAX_CHART_POINTS], [1, 1]), 0],
    ])('a pie over %s writes a slice per point its cells resolve to', (_, values, slices) => {
        const spec = newChartSpecParts({
            ...sampleChartSpec('pie'),
            data: {
                source: 'range',
                categories: null,
                series: [{ id: 's-1', name: 'Sales', values }],
            },
        });
        const drawing = drawingIn(
            [summary({ charts: [{ ...RANGED, ...spec }] }), MY_DATA_SPEC],
            1,
            noPictures(),
            () => {},
        );
        const part = drawing ? xml(drawing.parts[2]) : '';
        expect(part.match(/<c:dPt>/g)?.length ?? 0).toBe(slices);
        expect(part.length).toBeLessThan(10_000);
    });

    test("a chart naming a sheet the workbook doesn't hold keeps its other refs", () => {
        const { sheets } = roundTrip([summary()]);
        const ranged = Object.values(sheets[0].records.chart ?? {}).find((chart) => chart.y === 30);
        expect((ranged && readChartSpec(ranged).spec)?.data).toMatchObject({ source: 'range', categories: null });
    });
});

describe('a picture', () => {
    test('is an xdr:pic over its cells in paint order among the charts, turned as it turns, related once', () => {
        const lost: CountedWarningCode[] = [];
        const gone: SheetImage = { ...BELOW, id: 'gone', index: 'a3', mediaName: 'gone.png' };
        const pictures = packageImages([PNG], 'xl/media');
        const sheet = summary({ images: [BELOW, ABOVE, gone] });
        const drawing = drawingIn([sheet, MY_DATA_SPEC], 1, pictures, (code) => lost.push(code));
        const root = drawing && parseOoxml(xml(drawing.parts[0]));
        if (!root) throw new Error('no drawing');
        expect(lost).toEqual(['images-dropped']);
        const shapes = xmlElements(root).map((anchor) => xmlElements(anchor)[2]);
        expect(shapes.map((shape) => shape.local)).toEqual(['graphicFrame', 'pic', 'graphicFrame', 'pic']);
        const ids = shapes.map((shape) => descendant(shape, XDR_NS, 'cNvPr')?.attributes['id']);
        expect(ids).toEqual(['2', '3', '4', '5']);
        const xfrms = [shapes[1], shapes[3]].map((shape) => descendant(shape, A_NS, 'xfrm')?.attributes);
        expect(xfrms.map((attributes) => attributes?.['rot'])).toEqual([undefined, String(30 * 60_000)]);
        const embeds = [shapes[1], shapes[3]].map((shape) => descendant(shape, A_NS, 'blip')?.attributes['r:embed']);
        expect(embeds).toEqual(['rId2', 'rId2']);
        // The picture's corners, as a chart's: from 20 px into A and 10 into row 1 to 80 into A and 20 into the 40 px row 2.
        expect(cellsOf(xmlElements(root)[1])).toEqual([
            [0, 20, 0, 10],
            [0, 80, 1, 20],
        ]);
        expect(pictures.files.map(({ name }) => name)).toEqual(['xl/media/image1.png']);
        const rels = xml(drawing.parts[1]);
        expect(rels).toContain(`Id="rId2" Type="${R}/image" Target="../media/image1.png"`);
    });

    test('its crop is an a:srcRect after both its blips, and its flips are on its a:xfrm beside its turn', () => {
        const drawn: SheetImage = {
            ...BELOW,
            mediaName: 'drawing.svg',
            crop: '0.21189 0 0 -0.5',
            flipH: 1,
            flipV: 1,
            angle: 30,
        };
        const drawing = drawingIn([pictured([drawn])], 1, packageImages([SVG], 'xl/media'), () => {});
        const part = drawing ? xml(drawing.parts[0]) : '';
        expect(part).toContain('</a:extLst></a:blip><a:srcRect l="21189" b="-50000"/><a:stretch>');
        expect(part).toContain('<a:xfrm rot="1800000" flipH="1" flipV="1">');
    });

    // DrawingML writes a turn within one turn, so an angle that rounds up to a full turn is upright.
    test('a hair short of a full turn is upright, with no rot', () => {
        const drawing = drawingIn(
            [pictured([{ ...BELOW, angle: -0.000_001 }])],
            1,
            packageImages([PNG], 'xl/media'),
            () => {},
        );
        const root = drawing && parseOoxml(xml(drawing.parts[0]));
        if (!root) throw new Error('no drawing');
        expect(descendant(root, A_NS, 'xfrm')?.attributes['rot']).toBeUndefined();
    });

    test("an SVG goes in beside its PNG as the svgBlip, and a type Excel can't embed is left out and counted", () => {
        const lost: CountedWarningCode[] = [];
        const drawn: SheetImage = { ...BELOW, mediaName: 'drawing.svg' };
        const webp: SheetImage = { ...BELOW, id: 'webp', index: 'a1', mediaName: 'still.webp' };
        const pictures = packageImages([SVG, { ...PNG, name: 'still.webp', contentType: 'image/webp' }], 'xl/media');
        const drawing = drawingIn([pictured([drawn, webp])], 2, pictures, (code) => lost.push(code));
        expect(lost).toEqual(['images-dropped']);
        expect(pictures.files.map(({ name }) => name)).toEqual(['xl/media/image1.png', 'xl/media/image1.svg']);
        const part = drawing ? xml(drawing.parts[0]) : '';
        expect(part).toContain('<a:blip r:embed="rId2"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">');
        expect(part).toContain('r:embed="rId1"/>');
    });

    test('turned sideways, is anchored over its box turned a quarter, as Excel and LibreOffice place it', () => {
        const upright: SheetImage = { ...BELOW, x: 100, y: 100, width: 200, height: 50, angle: 0 };
        const placed = (angle: number) => {
            const drawing = drawingIn(
                [pictured([{ ...upright, angle }])],
                1,
                packageImages([PNG], 'xl/media'),
                () => {},
            );
            const root = drawing && parseOoxml(xml(drawing.parts[0]));
            if (!root) throw new Error('no drawing');
            const [anchor] = xmlElements(root);
            const xfrm = descendant(anchor, A_NS, 'xfrm');
            const ext = xfrm && descendant(xfrm, A_NS, 'ext');
            return [cellsOf(anchor), [ext?.attributes['cx'], ext?.attributes['cy']].map(Number)];
        };
        // 200 by 50 about (200, 125): upright from B6 to 10 px into D8; a quarter turn 50 by 200, from 75 px into B and 5
        // into row 2 to 25 px into C and 5 into row 12.
        expect(placed(30)).toEqual(placed(0));
        expect(placed(0)).toEqual([
            [
                [1, 0, 5, 0],
                [3, 0, 7, 10],
            ],
            [200 * EMU_PER_PX, 50 * EMU_PER_PX],
        ]);
        expect(placed(90)).toEqual([
            [
                [1, 75, 1, 5],
                [2, 25, 11, 5],
            ],
            [50 * EMU_PER_PX, 200 * EMU_PER_PX],
        ]);
        expect(placed(250)).toEqual(placed(90));
    });

    test('a chart of columns on both value axes, or of series all on the second, is counted as simplified', () => {
        const sample = sampleChartSpec('column');
        const lostFor = (...onRight: string[]) => {
            const series = Object.fromEntries(
                sample.data.series.map(({ id }) => [
                    id,
                    { ...DEFAULT_CHART_SERIES_STYLE, yAxis: onRight.includes(id) ? 'y2' : 'y' } as const,
                ]),
            );
            const lost: CountedWarningCode[] = [];
            const chart = { ...INLINE, ...newChartSpecParts({ ...sample, series }) };
            drawingIn([summary({ charts: [chart] })], 1, noPictures(), (code) => lost.push(code));
            return lost;
        };
        expect([lostFor(), lostFor('s-1'), lostFor('s-1', 's-2', 's-3')]).toEqual([
            [],
            ['charts-simplified'],
            ['charts-simplified'],
        ]);
    });

    test('a sheet of pictures only has a drawing, and one whose media is all missing none', () => {
        const sheet = pictured([BELOW]);
        expect(drawingIn([sheet], 1, packageImages([PNG], 'xl/media'), () => {})?.parts).toHaveLength(2);
        expect(drawingIn([sheet], 1, noPictures(), () => {})).toBeUndefined();
    });
});

describe('the workbook', () => {
    test("writes each sheet's drawing beside it, and the import lands each chart where it was, a turned one upright", async () => {
        const turned: SheetChart = { ...RANGED, angle: 30, color: '#AA0000', strokeColor: '#00AA00' };
        const warnings: TransformWarning[] = [];
        const bytes = exportXlsx(bookOf(summary({ charts: [INLINE, turned] }), MY_DATA_SPEC), { warnings });
        expect(warnings).toEqual([{ code: 'charts-simplified', count: 1 }]);
        const zip = openZip(bytes);
        const part = (path: string) => new TextDecoder().decode(zip.read(path) ?? new Uint8Array());
        expect(part('xl/worksheets/sheet1.xml')).toContain('<drawing r:id="rId1"/></worksheet>');
        expect(part('xl/worksheets/_rels/sheet1.xml.rels')).toContain('Target="../drawings/drawing1.xml"');
        expect(part('[Content_Types].xml')).toContain(
            `<Override PartName="/xl/drawings/drawing1.xml" ContentType="${DRAWING_CONTENT_TYPE}"/>`,
        );
        expect(zip.names().filter((name) => name.startsWith('xl/drawings/drawing'))).toEqual([
            'xl/drawings/drawing1.xml',
        ]);
        // Its labels and axes in the stored look's colors.
        expect(part('xl/charts/chart1_2.xml')).toContain('<a:srgbClr val="AA0000">');
        expect(part('xl/charts/chart1_2.xml')).toContain('<a:srgbClr val="00AA00">');
        const [read] = importedSheets(bytes);
        const charts = Object.values(read.records.chart ?? {}).sort((a, b) => a.index.localeCompare(b.index));
        expect(charts.map(boxOf)).toEqual([INLINE, turned].map(boxOf));
        expect(charts.map((chart) => chart.angle ?? 0)).toEqual([0, 0]);
        expect(charts.map((chart) => readChartSpec(chart).spec).map((spec) => spec && seriesIdsByPlace(spec))).toEqual(
            [INLINE, turned].map((chart) => readChartSpec(chart).spec),
        );
    });

    test('a chart names its sheet as the workbook writes it, and stacks in paint order among the images', async () => {
        const image: SheetImage = {
            id: 'picture',
            index: 'a0V',
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            mediaName: 'a.png',
        };
        const [read] = importedSheets(
            exportXlsx(bookOf(summary({ images: [image] }), { ...MY_DATA_SPEC, name: 'History' })),
        );
        const charts = Object.values(read.records.chart ?? {}).sort((a, b) => a.index.localeCompare(b.index));
        expect(charts.map(boxOf)).toEqual([INLINE, RANGED].map(boxOf));
        expect(readChartSpec(charts[1]).spec?.data).toMatchObject({
            source: 'range',
            categories: { row: [1, 3], column: [0, 0] },
        });
    });
});

describe('pictures read back by the import', () => {
    test('keep their crop and their flips, a sideways one too', () => {
        const plain = { mediaName: 'photo.png', x: 300, y: 200, width: 120, height: 40 };
        const looks: Pick<SheetImage, 'crop' | 'flipH' | 'flipV' | 'angle'>[] = [
            { crop: '0.21189 0 0 0' },
            { crop: '0.1 -0.2 0.33333 0', flipH: 1, angle: 30 },
            { flipV: 1, angle: 90 },
            {},
        ];
        const images = looks.map((look, i): SheetImage => ({ id: `i${i}`, index: `a${i}`, ...plain, ...look }));
        const warnings: TransformWarning[] = [];
        const bytes = exportXlsx(bookOf(pictured(images)), { media: [PNG], warnings });
        const { image = {} } = importedSheets(bytes)[0].records;
        const read = Object.values(image).sort((a, b) => a.index.localeCompare(b.index));
        expect(read.map(({ index: _index, mediaName: _mediaName, ...rest }) => rest)).toEqual(
            looks.map((look) => ({ x: 300, y: 200, width: 120, height: 40, ...look })),
        );
        expect(warnings).toEqual([]);
    });

    test('keep their box, their turn, their bytes and their place among the charts', async () => {
        const sideways: SheetImage = {
            ...BELOW,
            id: 'sideways',
            index: 'a3',
            x: 300,
            y: 200,
            width: 120,
            height: 40,
            angle: 90,
        };
        const drawn: SheetImage = { ...BELOW, id: 'drawn', index: 'a4', mediaName: 'drawing.svg', angle: 200 };
        const warnings: TransformWarning[] = [];
        const bytes = exportXlsx(bookOf(summary({ images: [BELOW, ABOVE, sideways, drawn] }), MY_DATA_SPEC), {
            media: [PNG, SVG],
            warnings,
        });
        expect(warnings).toEqual([]);
        const { sheets, media } = readXlsx(bytes, {
            maxMediaBytes: 1024 * 1024,
            reserved: [],
            sheetId: (index) => `sheet-${index}`,
        });
        const { image = {}, chart = {} } = sheets[0].records;
        const items = floatingOf(new Map(Object.entries(image)), new Map(Object.entries(chart)));
        expect(items.map(({ kind, object }) => [kind, boxOf(object), object.angle ?? 0])).toEqual([
            ['chart', boxOf(INLINE), 0],
            ['image', boxOf(BELOW), 0],
            ['chart', boxOf(RANGED), 0],
            ['image', boxOf(ABOVE), 30],
            ['image', boxOf(sideways), 90],
            ['image', boxOf(drawn), 200],
        ]);
        const named = new Map(media.map((item) => [item.name, item]));
        const bytesOf = (object: ImageRecord) => [...(named.get(object.mediaName)?.data ?? [])];
        expect(items.flatMap((item) => (item.kind === 'image' ? [bytesOf(item.object)] : []))).toEqual([
            [...PIXEL_PNG],
            [...PIXEL_PNG],
            [...PIXEL_PNG],
            [...new Uint8Array(SVG.data)],
        ]);
        expect(media.map(({ contentType }) => contentType)).toEqual(['image/png', 'image/svg+xml']);
    });
});

// An anchor's corners, each a cellOf.
function cellsOf(anchor: XmlElement): number[][] {
    return xmlElements(anchor)
        .filter((corner) => hasXmlName(corner, XDR_NS, 'from') || hasXmlName(corner, XDR_NS, 'to'))
        .map(cellOf);
}

function descendant(element: XmlElement, ns: string, local: string): XmlElement | undefined {
    for (const child of xmlElements(element)) {
        if (hasXmlName(child, ns, local)) return child;
        const found = descendant(child, ns, local);
        if (found) return found;
    }
    return undefined;
}

// A corner's column, its offset in px, its row and its offset.
function cellOf(corner: XmlElement): number[] {
    const value = (local: string) => {
        const found = xmlElements(corner).find((element) => hasXmlName(element, XDR_NS, local));
        return Number(found && xmlTrimmedText(found));
    };
    return [value('col'), value('colOff') / EMU_PER_PX, value('row'), value('rowOff') / EMU_PER_PX];
}
