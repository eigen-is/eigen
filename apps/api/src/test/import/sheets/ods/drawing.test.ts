import { describe, expect, test } from 'bun:test';
import { CHART_MAX_SIDE, readChartSpec } from '@workspace/lib/charts';
import { REFERENCE_COLUMN_COUNT, SHEET_DEFAULT_COL_WIDTH } from '@workspace/lib/sheets';
import type { SheetContent } from '@workspace/lib/sheets/ops';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { ZipWriteEntry } from '../../../../lib/core/zip';
import { MAX_MEDIA_PARTS } from '../../../../lib/import/media';
import { placeDrawings } from '../../../../lib/import/sheets/ods/drawing';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { odfChild, parseOdf } from '../../../../lib/odf/odf';
import { odfStyles } from '../../../../lib/odf/styles';
import { markedJpeg } from '../../../fixtures/marked-jpeg';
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
import { countOdfWork } from '../../../fixtures/odf-work';
import { buildOds, cell, cellStyle, contentXml, float, readParts, row, table } from '../../../fixtures/ods';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import { present } from '../../../wait-test-helpers';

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

// Columns of 100 px and rows of 40.
const LINE_STYLES =
    '<style:style style:name="wide" style:family="table-column"><style:table-column-properties style:column-width="75pt"/></style:style><style:style style:name="tall" style:family="table-row"><style:table-row-properties style:row-height="30pt"/></style:style>';

function read(body: string, content = OF_CELLS) {
    const files = [
        { name: 'META-INF/manifest.xml', data: manifestPart(chartEntry()) },
        chartFile(content),
        chartFile(content, 'Object 2'),
    ];
    const { sheets, warnings } = readParts({ body, automatic: `${LINE_STYLES}${cellStyle('x', '')}`, files });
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
});

const image = (href: string) => `<draw:image xlink:href="${href}"/>`;
const picture = (attributes = SIZE, images = image('Pictures/a.png')) =>
    `<draw:frame ${attributes}>${images}<svg:title>A title</svg:title></draw:frame>`;
const graphic = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;
const PNG = { name: 'Pictures/a.png', data: PIXEL_PNG };

function readPictures(
    body: string,
    {
        automatic = '',
        files = [PNG],
        maxMediaBytes = 1024 * 1024,
    }: {
        automatic?: string;
        files?: ZipWriteEntry[];
        maxMediaBytes?: number;
    } = {},
) {
    const bytes = buildOds({
        body,
        automatic: LINE_STYLES + automatic,
        files: [{ name: 'META-INF/manifest.xml', data: manifestPart(chartEntry()) }, chartFile(OF_CELLS), ...files],
    });
    const { sheets, media, warnings } = readOds(bytes, { maxMediaBytes, reserved: [], sheetId: (i) => `sheet-${i}` });
    const losses = warnings.map((loss) => ('count' in loss ? `${loss.code} ${loss.count}` : loss.code));
    const images = sheets.map(({ records }) => Object.values(records.image ?? {}));
    return { sheets, images, media, losses };
}
const boxesOf = (images: { x: number; y: number; width: number; height: number }[]) =>
    images.map(({ x, y, width, height }) => [x, y, width, height]);

describe('a picture of an ods', () => {
    test('stands over the grid or from its cell on, in one paint order with the charts, a media file per part', () => {
        const at = (z: number) => `svg:x="7.5pt" svg:y="15pt" ${SIZE} draw:z-index="${z}"`;
        const body =
            table(
                `${shapes(picture(at(3)) + frame(at(2)))}${COLUMNS}${row(float(1), tall)}${row(cell() + inCell(picture(at(1))), tall)}`,
                'Data',
            ) + table(shapes(picture(at(1), image('./Pictures/b.jpg'))) + row(float(1)), 'My data');
        const files = [PNG, { name: 'Pictures/b.jpg', data: new Uint8Array(markedJpeg(1)) }];
        const { sheets, images, media, losses } = readPictures(body, { files });
        expect(losses).toEqual([]);
        expect(images.map(boxesOf)).toEqual([
            [
                [110, 60, 100, 50],
                [10, 20, 100, 50],
            ],
            [[10, 20, 100, 50]],
        ]);
        const [chart] = Object.values(sheets[0].records.chart ?? {});
        expect(images[0][0].index < chart.index && chart.index < images[0][1].index).toBe(true);
        expect(media.map(({ contentType, data }) => [contentType, data.length])).toEqual([
            ['image/png', PIXEL_PNG.length],
            ['image/jpeg', markedJpeg(1).length],
        ]);
        const names = images.flat().map(({ mediaName }) => mediaName);
        expect(names).toEqual([media[0].name, media[0].name, media[1].name]);
        expect(names[0]).toMatch(/^ods-[0-9a-f-]{36}-image-1\.png$/);
    });

    test('in a cell or a row that repeats is one, and in a merge or past hidden lines stands where its cell does', () => {
        const repeated = 'table:number-columns-repeated="3"';
        const covered = `<table:covered-table-cell>${picture()}</table:covered-table-cell>`;
        const merge = 'table:number-columns-spanned="2" table:number-rows-spanned="1"';
        const body = table(
            [
                '<table:table-column table:style-name="wide"/><table:table-column table:style-name="wide" table:visibility="collapse"/><table:table-column table:style-name="wide" table:number-columns-repeated="1022"/>',
                row(float(1), `${tall} table:visibility="collapse"`),
                row(cell() + cell() + inCell(picture(), repeated), `${tall} table:number-rows-repeated="5"`),
                row(inCell(picture(), merge) + covered + inCell(picture()), tall),
            ].join(''),
        );
        const { images, losses } = readPictures(body);
        expect(losses).toEqual([]);
        expect(boxesOf(images[0])).toEqual([
            [100, 0, 100, 50],
            [0, 200, 100, 50],
            [100, 200, 100, 50],
            [100, 200, 100, 50],
        ]);
    });

    // As LibreOffice writes one of 200 by 40 px turned a quarter about its middle.
    test('turned has the box it has upright, and its angle', () => {
        const turned =
            'svg:width="150pt" svg:height="30pt" draw:transform="rotate (-1.5707963267949) translate (90pt 0pt)"';
        const { images } = readPictures(table(shapes(picture(turned)) + row(float(1))));
        expect(images[0]).toMatchObject([{ x: 0, y: 80, width: 200, height: 40, angle: 90 }]);
    });

    // The picture is one pixel, 0.75 pt a side.
    test('keeps its crop and its mirrors, one upside down as half a turn of one mirrored across', () => {
        const automatic = [
            graphic('none', 'fo:clip="rect(0in, 0in, 0in, 0in)" style:mirror="none"'),
            graphic('cut', 'fo:clip="rect(0pt, 0.1875pt, -0.075pt, 0.375pt)"'),
            graphic('across', 'style:mirror="horizontal"'),
            graphic('down', 'style:mirror="vertical"'),
            graphic('both', 'style:mirror="vertical horizontal"'),
        ].join('');
        const frames = ['none', 'cut', 'across', 'down', 'both'].map((style) =>
            picture(`${SIZE} draw:style-name="${style}"`),
        );
        const { images, losses } = readPictures(table(shapes(frames.join('')) + row(float(1))), { automatic });
        expect(images[0].map(({ index, x, y, width, height, mediaName, ...look }) => look)).toEqual([
            {},
            { crop: '0.5 0 0.25 -0.1' },
            { flipH: 1 },
            { angle: 180, flipH: 1 },
            { angle: 180 },
        ]);
        expect(losses).toEqual([]);
    });

    test('whose crop leaves nothing, or whose bytes tell no size to measure it on, comes in whole and is counted', () => {
        const automatic = graphic('cut', 'fo:clip="rect(0pt, 0.375pt, 0pt, 0.375pt)"');
        const cut = (href: string) => picture(`${SIZE} draw:style-name="cut"`, image(href));
        const files: ZipWriteEntry[] = [PNG, { name: 'Pictures/b.gif', data: new Uint8Array(8) }];
        const body = table(shapes(cut('Pictures/a.png') + cut('Pictures/b.gif')) + row(float(1)));
        const { images, losses } = readPictures(body, { automatic, files });
        expect(images[0].map(({ crop }) => crop)).toEqual([undefined, undefined]);
        expect(losses).toEqual(['crops-dropped 2']);
    });

    test('held in several formats is the first of them that comes in', () => {
        const files: ZipWriteEntry[] = [
            PNG,
            { name: 'Pictures/a.svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
        ];
        const two = (first: string) => picture(SIZE, image(first) + image('Pictures/a.png'));
        const body = table(shapes(two('Pictures/a.svg') + two('Pictures/a.svm')) + row(float(1)));
        const { media, losses } = readPictures(body, { files });
        expect(media.map(({ contentType }) => contentType)).toEqual(['image/svg+xml', 'image/png']);
        expect(losses).toEqual([]);
    });

    test.each([
        ['on the web', picture(SIZE, image('https://example.com/a.png'))],
        ['outside the package', picture(SIZE, image('../Pictures/a.png'))],
        ['that names no file', picture(SIZE, image(''))],
        ['that the package lacks', picture(SIZE, image('Pictures/b.png'))],
        ['of a kind no browser draws', picture(SIZE, image('Pictures/a.emf'))],
        ['without a size', picture('svg:x="0in" svg:y="0in"')],
        ['of no size', picture('svg:width="0in" svg:height="0in"')],
        // As in an xlsx, whose reader looks into no group.
        ['in a group', `<draw:g>${picture()}</draw:g>`],
    ])('%s is left out and counted', (_name, drawn) => {
        const files = [PNG, { name: 'Pictures/a.emf', data: PIXEL_PNG }];
        const { images, media, losses } = readPictures(table(shapes(drawn) + row(float(1))), { files });
        expect([images, media, losses]).toEqual([[[]], [], ['images-dropped 1']]);
    });

    test('past the media budget is left out before its bytes are inflated, not the workbook', () => {
        const bomb = { name: 'Pictures/bomb.png', data: new Uint8Array(4 * 1024 * 1024) };
        const body = table(shapes(picture(SIZE, image(bomb.name)) + picture()) + row(float(1)));
        const bombed = readPictures(body, { files: [bomb, PNG] });
        expect([bombed.images[0].length, bombed.media.length, bombed.losses]).toEqual([1, 1, ['images-dropped 1']]);
        const files = Array.from({ length: MAX_MEDIA_PARTS + 2 }, (_, i) => ({ ...PNG, name: `Pictures/${i}.png` }));
        const frames = files.map(({ name }) => picture(SIZE, image(name))).join('');
        const many = readPictures(table(shapes(frames) + row(float(1))), { files });
        expect([many.images[0].length, many.media.length]).toEqual([MAX_MEDIA_PARTS, MAX_MEDIA_PARTS]);
        expect(many.losses).toEqual(['images-dropped 2']);
    });

    test('of a size or a place past the grid is held on it', () => {
        const far = picture('svg:x="9000000in" svg:y="-1in" svg:width="9000000in" svg:height="9000000in"');
        const { images, losses } = readPictures(table(shapes(far) + row(float(1))));
        const edge = REFERENCE_COLUMN_COUNT * SHEET_DEFAULT_COL_WIDTH;
        expect(boxesOf(images[0])).toEqual([[edge, 0, CHART_MAX_SIDE, CHART_MAX_SIDE]]);
        expect(losses).toEqual([]);
    });

    test('that thousands of frames show is one media file, read in work that grows with the frames', async () => {
        const body = (frames: number) => table(shapes(picture().repeat(frames)) + row(float(1)));
        const spent = (frames: number) =>
            countCalls(Number.POSITIVE_INFINITY, countOdfWork, () => {
                const { images, media } = readPictures(body(frames));
                expect([images[0].length, media.length]).toEqual([frames, 1]);
            });
        expect((await spent(8000)) / (await spent(4000))).toBeLessThan(2.3);
    });

    test('pays for the lines it is placed over, each time it is shown', async () => {
        const lines = 1000;
        const rows = Array.from({ length: lines }, (_, r) => row(float(1), r % 2 ? tall : '')).join('');
        const spent = (frames: number) =>
            countCalls(Number.POSITIVE_INFINITY, countOdfWork, () => {
                expect(readPictures(table(shapes(picture().repeat(frames)) + rows)).images[0]).toHaveLength(frames);
            });
        expect((await spent(20)) - (await spent(10))).toBeGreaterThan(10 * (lines / 2));
    });

    test('is charged to the workbook it makes, each time it is shown', () => {
        const root = present(parseOdf(Buffer.from(contentXml(picture()))), 'the part');
        const body = present(odfChild(root, 'office:body'), 'the body');
        const frame = present(
            odfChild(present(odfChild(body, 'office:spreadsheet'), 'the sheets'), 'draw:frame'),
            'it',
        );
        const placed = { frame, row: 0, column: 0 };
        const charged: [number, number][] = [];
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
        placeDrawings([{ sheet, fields: { defaultColWidth: 100, defaultRowHeight: 20 }, frames: [placed, placed] }], {
            styles: odfStyles(root, undefined),
            object: () => undefined,
            picture: () => ({ name: 'a.png', natural: undefined }),
            data: 'table',
            charge: (cells, text) => charged.push([cells, text]),
            lost: () => {},
        });
        expect(charged).toEqual([
            [1, 5],
            [1, 5],
        ]);
    });
});

describe('what a sheet of Eigen has none of', () => {
    const graphic = (name: string, properties: string) =>
        `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;
    const LOOKS = graphic('bare', 'draw:fill="none" draw:stroke="none"') + graphic('blue', 'draw:fill="solid"');
    const box = (inside: string, style = '') =>
        `<draw:frame ${style}><draw:text-box>${inside}</draw:text-box></draw:frame>`;
    const lossesOf = (body: string) =>
        readParts({ body, automatic: LOOKS }).warnings.map((loss) =>
            'count' in loss ? [loss.code, loss.count] : loss,
        );

    test.each([
        ['another program’s object', '<draw:frame><draw:object-ole/></draw:frame>', 'objects-dropped', 1],
        [
            'a text box, and one with a fill alone',
            box('<text:p>a</text:p>') + box('', 'draw:style-name="blue"'),
            'shapes-dropped',
            2,
        ],
        [
            'a shape, a line and a form’s button, in a group too',
            '<draw:custom-shape/><draw:g><draw:line/><draw:control/></draw:g>',
            'shapes-dropped',
            3,
        ],
        [
            'a text without paint',
            '<draw:rect draw:style-name="bare"><text:p>a</text:p></draw:rect>',
            'shapes-dropped',
            1,
        ],
    ])('%s is counted, over the rows and in a cell', (_name, drawn, code, count) => {
        expect<unknown>(lossesOf(table(shapes(drawn) + row(float(1))))).toEqual([[code, count]]);
        expect<unknown>(lossesOf(table(row(inCell(drawn))))).toEqual([[code, count]]);
    });

    test('a shape that shows nothing and a comment are not counted', () => {
        const comment = '<office:annotation><text:p>Why?</text:p></office:annotation>';
        const empty = `<draw:rect draw:style-name="bare"/>${box('<text:p/>')}`;
        expect<unknown>(lossesOf(table(row(inCell(empty + comment))))).toEqual([]);
    });
});
