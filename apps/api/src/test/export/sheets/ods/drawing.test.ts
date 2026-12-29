import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts, readChartSpec } from '@workspace/lib/charts';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import type { ChartSpec } from '@workspace/lib/types/chart';
import { openZip } from '../../../../lib/core/zip';
import { toTransferableBuffer, toTransferableText } from '../../../../lib/document/transform/protocol';
import type { PackageMedia } from '../../../../lib/export/export-image';
import { renderEigensheetsExport } from '../../../../lib/export/sheets/transform';
import { readOds } from '../../../../lib/import/sheets/ods/from-ods';
import { importedBook } from '../../../fixtures/imported-sheets';
import { fileSample } from '../../../fixtures/odf-charts';
import { exportOds } from '../../../fixtures/ods';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import type { SheetSpec } from '../../../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../../../fixtures/sheets-book';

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

// The first sheet's chart, on the sheets by the ids they had in the book.
function specOf(sheets: ReturnType<typeof importedBook>['sheets']): unknown {
    const ids = new Map(sheets.map(({ id }, i) => [id, `s${i + 1}`]));
    const [first] = Object.values(sheets[0].records.chart ?? {});
    return JSON.parse(JSON.stringify(readChartSpec(first).spec), (key, value) =>
        key === 'sheetId' ? ids.get(value) : value,
    );
}

test('a chart reads back at its place, on the cells it names, with no table a program would believe over them', () => {
    const { part, warnings, back, charts } = exported({ c: chart('a0', BOX) });
    expect(part('Object 1/content.xml')).not.toContain('<table:table');
    expect(part('META-INF/manifest.xml')).toContain('manifest:full-path="Object 1/"');
    expect(charts).toMatchObject([{ ...BOX, ...LOOK }]);
    expect(specOf(back.sheets)).toEqual(OF_CELLS);
    expect([warnings, back.warnings]).toEqual([[], []]);
});

test('a chart of a sheet with a dot in its name reads back', () => {
    const { back } = exported({ c: chart('a0', BOX) }, { name: 'Sheet.1' });
    expect(specOf(back.sheets)).toEqual(OF_CELLS);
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

// The pixel, said to be 800 by 600, since a crop is a length of the picture's own size.
const LARGE_PNG = PIXEL_PNG.slice();
new DataView(LARGE_PNG.buffer).setUint32(16, 800);
new DataView(LARGE_PNG.buffer).setUint32(20, 600);
const PNG: PackageMedia = { name: 'photo.png', contentType: 'image/png', data: toTransferableBuffer(LARGE_PNG) };
const SVG: PackageMedia = {
    name: 'drawing.svg',
    contentType: 'image/svg+xml',
    data: toTransferableText('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>'),
    png: toTransferableBuffer(PIXEL_PNG),
};
const PICTURE = { x: 250, y: 100, width: 120, height: 40, mediaName: 'photo.png' };

function pictured(images: Record<string, ImageRecord>, of: Partial<SheetSpec> = {}) {
    const { bytes, warnings } = exportOds(bookOf({ cells, ...of, records: { image: images } }), [PNG, SVG]);
    const {
        sheets,
        media,
        warnings: lost,
    } = readOds(bytes, {
        maxMediaBytes: 1024 * 1024,
        reserved: [],
        sheetId: (index) => `s${index + 1}`,
    });
    const read = Object.values(sheets[0].records.image ?? {}).sort((a, b) => (a.index < b.index ? -1 : 1));
    return { names: openZip(bytes).names(), warnings, lost, media, images: read };
}

describe('a picture', () => {
    test('reads back at its place with its crop, its turn and its mirror, one upside down as half a turn more', () => {
        const looks: [Partial<ImageRecord>, Partial<ImageRecord>?][] = [
            [{}],
            [{ angle: 30 }],
            [{ angle: 90, crop: '0.21189 0 0 0' }],
            [{ angle: 199.5, flipH: 1, crop: '0.1 -0.2 0.33333 0' }],
            [{ flipV: 1 }, { flipH: 1, angle: 180 }],
            [
                { flipV: 1, angle: 200 },
                { flipH: 1, angle: 20 },
            ],
            [{ flipH: 1, flipV: 1 }, { angle: 180 }],
            [{ mediaName: 'drawing.svg', crop: '0.25 0 0 0.1' }],
        ];
        const images = looks.map(([look], i) => [`p${i}`, { index: `a${i}`, ...PICTURE, ...look }]);
        const read = pictured(Object.fromEntries(images));
        expect(read.images.map(({ index, mediaName, ...image }) => image)).toEqual(
            looks.map(([look, back = look]) => {
                const { mediaName, ...image } = { ...PICTURE, ...back };
                return image;
            }),
        );
        expect([read.warnings, read.lost]).toEqual([[], []]);
    });

    test('is one file however many frames show it, an SVG beside its PNG, and the import takes the SVG', () => {
        const { names, media, images } = pictured({
            a: { index: 'a0', ...PICTURE },
            b: { index: 'a1', ...PICTURE, x: 0 },
            c: { index: 'a2', ...PICTURE, mediaName: 'drawing.svg' },
        });
        expect(names.filter((name) => name.startsWith('Pictures/'))).toEqual([
            'Pictures/image1.png',
            'Pictures/image2.png',
            'Pictures/image2.svg',
        ]);
        expect(media.map(({ contentType }) => contentType)).toEqual(['image/png', 'image/svg+xml']);
        expect(images.map(({ mediaName }) => mediaName)).toEqual([media[0].name, media[0].name, media[1].name]);
    });

    test('cropped, whose file states no size to measure the crop on, goes whole and is counted', () => {
        const unsized = { ...SVG, data: toTransferableText('<svg xmlns="http://www.w3.org/2000/svg"/>') };
        const images = { a: { index: 'a0', ...PICTURE, mediaName: 'drawing.svg', crop: '0.25 0 0 0' } };
        const { bytes, warnings } = exportOds(bookOf({ records: { image: images } }), [unsized]);
        expect(warnings).toEqual([{ code: 'crops-dropped', count: 1 }]);
        const [read] = Object.values(importedBook(bytes, readOds).sheets[0].records.image ?? {});
        expect(read.crop).toBeUndefined();
    });

    test('of a stored workbook is loaded by its name for the file', async () => {
        const doc = sheetsDocOf([{ records: { image: { a: { index: 'a0', ...PICTURE } } } }]);
        const asked: string[] = [];
        const { data, warnings } = await renderEigensheetsExport(doc, 'ods', 'Book', async (names) => {
            asked.push(...names);
            return [PNG];
        });
        expect([asked, warnings]).toEqual([[PICTURE.mediaName], []]);
        expect(openZip(new Uint8Array(data)).names()).toContain('Pictures/image1.png');
    });

    test('whose file is missing is left out and counted', () => {
        const { images, warnings } = pictured({ a: { index: 'a0', ...PICTURE, mediaName: 'gone.png' } });
        expect([images, warnings]).toEqual([[], [{ code: 'images-dropped', count: 1 }]]);
    });

    test('over hidden lines and merged cells stands where it stood, in one paint order with the charts', () => {
        const { bytes } = exportOds(
            bookOf({
                cells,
                merges: ['A2:F9'],
                columns: [[[1, 2], { hidden: 1 }]],
                rows: [[[3, 5], { hidden: 1 }]],
                records: {
                    chart: { c: chart('a1', BOX, spec) },
                    image: { under: { index: 'a0', ...PICTURE }, over: { index: 'a2', ...PICTURE, x: 40, y: 50 } },
                },
            }),
            [PNG],
        );
        const { chart: charts = {}, image = {} } = importedBook(bytes, readOds).sheets[0].records;
        const drawn = [...Object.values(charts), ...Object.values(image)].sort((a, b) => (a.index < b.index ? -1 : 1));
        expect(drawn.map(({ x, y, width, height }) => ({ x, y, width, height }))).toEqual([
            { x: 250, y: 100, width: 120, height: 40 },
            BOX,
            { x: 40, y: 50, width: 120, height: 40 },
        ]);
    });
});
