import { describe, expect, spyOn, test } from 'bun:test';
import { toA1 } from '@workspace/formula/text';
import { CHART_MAX_SIDE, DEFAULT_CHART_SERIES_STYLE, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import {
    REFERENCE_COLUMN_COUNT,
    REFERENCE_ROW_COUNT,
    SHEET_DEFAULT_COL_WIDTH,
    SHEET_DEFAULT_ROW_HEIGHT,
} from '@workspace/lib/sheets';
import type { CellAttrs, ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import { costRatio } from '@workspace/lib/test/cost-ratio';
import { countCalls } from '@workspace/lib/test/count-calls';
import type { CellRangeRef } from '@workspace/lib/types/chart';
import type { EngineBook } from '@workspace/sheet/engine';
import type * as Y from 'yjs';
import { MAX_DECOMPRESSED_BYTES } from '../../lib/core/zip';
import { sanitizeExportHtml } from '../../lib/export/sanitize';
import type { Axis } from '../../lib/export/sheets/cell-style';
import { trackAt } from '../../lib/export/sheets/cell-style';
import {
    MAX_EXPORT_CELLS,
    MAX_EXPORT_FLOATING,
    MAX_PREVIEW_FLOATING,
    PREVIEW_SHEET_BUDGET,
    renderSheetsHtml,
    renderSheetsPreviewHtml,
    sheetsHtmlDocument,
} from '../../lib/export/sheets/render';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../fixtures/sheets-book';
import { NO_MEDIA } from '../setup';

type RenderOut = { html: string; css: string };

// Class names whose rule body contains the given declaration snippet.
function classesFor(out: RenderOut, snippet: string): string[] {
    const found: string[] = [];
    for (const m of out.css.matchAll(/\.(s\d+)\{([^}]*)\}/g)) {
        if (m[2].includes(snippet)) found.push(m[1]);
    }
    return found;
}

// How many elements reference the class in the rendered html.
function useCount(out: RenderOut, cls: string): number {
    return (out.html.match(new RegExp(`class="(?:sheet )?${cls}"`, 'g')) ?? []).length;
}

type Placed = Omit<ImageRecord, 'index'> & { id: string };

// A sheet's images as the editor stores them: records by id, stacked in the order given.
function imagesOf(...images: Placed[]): Record<string, ImageRecord> {
    return Object.fromEntries(images.map(({ id, ...image }, i) => [id, { ...image, index: `a${i}` }]));
}

const tds = (html: string) => html.match(/<td/g)?.length ?? 0;
const cols = (html: string) => html.match(/<col /g)?.length ?? 0;
const trs = (html: string) => html.match(/<tr /g)?.length ?? 0;
const side = { style: 1, color: '#000' };
const FAR_CORNER = toA1(REFERENCE_ROW_COUNT - 1, REFERENCE_COLUMN_COUNT - 1);
// One cell in from the corner, as a look on the grid's last row or column is that line's formatting, which the window
// leaves out.
const farLook: [string, CellAttrs] = [toA1(REFERENCE_ROW_COUNT - 2, REFERENCE_COLUMN_COUNT - 2), { bdb: side }];

// A side of a cost ratio: the screen export of `read`.
const rendered = (read: EngineBook) => ({ run: () => renderSheetsHtml(read, NO_MEDIA, 'screen') });

describe('Sheets HTML export — floating images', () => {
    const PIXEL =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const MEDIA = new Map([['chart.png', PIXEL]]);

    const withImages = (images: Placed[]) => bookOf({ cells: { A1: 'grid' }, records: { image: imagesOf(...images) } });

    test('renders each image absolutely positioned over the grid at its stored geometry', () => {
        const out = renderSheetsHtml(
            withImages([{ id: 'img_1', mediaName: 'chart.png', x: 120, y: 40, width: 200, height: 150 }]),
            MEDIA,
            'screen',
        );
        // The box reaches the image's far corner, so the next sheet starts below it.
        const [wrapper] = classesFor(out, 'position:relative;width:320px;min-height:190px');
        expect(useCount(out, wrapper)).toBe(1);
        const [image] = classesFor(out, 'left:120px;top:40px;width:200px;height:150px');
        expect(out.html).toContain(`<img class="${image}" src="${PIXEL}" alt="">`);
    });

    test('a rotated image carries the same center-origin rotation the editor paints', () => {
        const out = renderSheetsHtml(
            withImages([{ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 10, height: 10, angle: 30 }]),
            MEDIA,
            'screen',
        );
        expect(classesFor(out, 'transform:rotate(30deg);transform-origin:center center')).toHaveLength(1);
    });

    // As the grid draws it: the picture placed around the frame that clips it, mirrored, then turned.
    test('a cropped image is clipped to its box, and a flip mirrors it before the turn', () => {
        const box = { mediaName: 'chart.png', x: 0, y: 0, width: 100, height: 40 };
        const out = renderSheetsHtml(
            withImages([
                { id: 'img_1', ...box, crop: '0.25 0 0.25 -1', flipH: 1, angle: 30 },
                { id: 'img_2', ...box, flipV: 1 },
            ]),
            MEDIA,
            'screen',
        );
        const [frame] = classesFor(out, 'overflow:hidden;transform:rotate(30deg) scale(-1, 1)');
        const [picture] = classesFor(out, 'position:absolute;left:-50%;top:0%;width:200%;height:50%;max-width:none');
        expect(out.html).toContain(`<div class="${frame}"><img class="${picture}" src="${PIXEL}" alt=""></div>`);
        const [flipped] = classesFor(out, 'height:40px;transform:scale(1, -1)');
        expect(out.html).toContain(`<img class="${flipped}" src="${PIXEL}" alt="">`);
    });

    // Geometry is schemaless at the Yjs boundary: a peer can store a string, which reaches the CSS as its number only.
    test('a stored string draws as its number and an angle that is no number draws unrotated', () => {
        const stored = JSON.parse('{"x":"12","y":"8","width":"40","height":"30","angle":"red;position:fixed"}');
        const out = renderSheetsHtml(withImages([{ id: 'img_1', mediaName: 'chart.png', ...stored }]), MEDIA, 'screen');
        expect(classesFor(out, 'left:12px;top:8px;width:40px;height:30px')).toHaveLength(1);
        expect(out.css).not.toContain('rotate(');
        expect(out.css).not.toContain('position:fixed');
    });

    test('an image whose name resolves to nothing renders nothing', () => {
        const out = renderSheetsHtml(
            withImages([{ id: 'img_1', mediaName: 'pending:abc', x: 0, y: 0, width: 10, height: 10 }]),
            MEDIA,
            'screen',
        );
        expect(out.html).not.toContain('<img');
        expect(classesFor(out, 'position:relative;width:')).toHaveLength(0);
    });

    test('an image on an otherwise blank sheet still renders', () => {
        const read = bookOf({
            name: 'Blank',
            records: { image: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 5, y: 5, width: 10, height: 10 }) },
        });
        expect(renderSheetsHtml(read, MEDIA, 'screen').html).toContain('<img');
    });

    test('the overlay is offset by the rows and columns before the used range', () => {
        const read = bookOf({
            cells: { B3: 'grid' },
            records: { image: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 100, y: 60, width: 10, height: 10 }) },
        });
        // Two default rows and one default column sit above/left of the table.
        const out = renderSheetsHtml(read, MEDIA, 'screen');
        const left = 100 - SHEET_DEFAULT_COL_WIDTH;
        const top = 60 - 2 * SHEET_DEFAULT_ROW_HEIGHT;
        expect(classesFor(out, `left:${left}px;top:${top}px`)).toHaveLength(1);
    });

    test('an image anchored above the used range pulls the window up instead of going negative', () => {
        const read = bookOf({
            cells: { C5: 'C5' },
            records: { image: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 160, height: 60 }) },
        });
        const out = renderSheetsHtml(read, MEDIA, 'screen');
        // The window starts at A1 now, so the overlay draws at the stored geometry...
        expect(classesFor(out, 'left:0px;top:0px;width:160px;height:60px')).toHaveLength(1);
        // ...and the page spans the empty rows and columns the image sits over.
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({
            width: 3 * SHEET_DEFAULT_COL_WIDTH,
            height: 5 * SHEET_DEFAULT_ROW_HEIGHT,
        });
    });

    // A box turned past A1 moves back onto the page, and its bounds can come out a few ulps below 0.
    test('an image turned past A1 opens no row or column before A1', () => {
        for (const angle of [30, 45, 60, 135]) {
            const read = bookOf({
                cells: { C3: 'C3' },
                records: {
                    image: imagesOf({
                        id: 'img_1',
                        mediaName: 'chart.png',
                        x: 0,
                        y: 0,
                        width: 200,
                        height: 100,
                        angle,
                    }),
                },
            });
            const out = renderSheetsHtml(read, MEDIA, 'screen');
            expect(out.html.match(/<col /g)).toHaveLength(3);
            expect(out.html.match(/<tr /g)).toHaveLength(3);
        }
    });

    // The editor and the import write whole pixels, so a length under one is no size a sheet has.
    test('a track size under a pixel draws as the default, so a turned image at A1 still finds its cells', () => {
        for (const tiny of [0.5, 1e-20, 1e-300]) {
            const read = bookOf({
                cells: { C3: 'C3' },
                fields: { defaultColWidth: tiny, defaultRowHeight: tiny },
                records: {
                    image: imagesOf({
                        id: 'img_1',
                        mediaName: 'chart.png',
                        x: 0,
                        y: 0,
                        width: 200,
                        height: 100,
                        angle: 45,
                    }),
                },
            });
            const out = renderSheetsHtml(read, MEDIA, 'screen');
            expect(out.html).toContain('>C3<');
            expect(out.html.match(/<col /g)).toHaveLength(3);
            expect(classesFor(out, `width:${SHEET_DEFAULT_COL_WIDTH}px`)).toHaveLength(1);
            expect(classesFor(out, `height:${SHEET_DEFAULT_ROW_HEIGHT}px`)).toHaveLength(1);
        }
    });

    test('a workbook without floating images emits the bare table it always did', () => {
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'grid' } }), MEDIA, 'screen');
        expect(out.html).not.toContain('position:relative;width:');
        expect(out.html).toMatch(/<div class="sheet">\n<table /);
    });

    test('the embedded data: URI survives the document sanitizer', () => {
        const doc = sheetsHtmlDocument({
            title: 'T',
            book: withImages([{ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 10, height: 10 }]),
            mediaUrls: MEDIA,
            mode: 'screen',
            lost: () => {},
        });
        expect(doc).toContain(`src="${PIXEL}"`);
    });

    test('the preview drops an image parked outside the window it renders', () => {
        const read = withImages([{ id: 'img_1', mediaName: 'chart.png', x: 5000, y: 0, width: 100, height: 100 }]);
        // The preview box is the clipped grid; an image far right of it would stretch the
        // fragment's scroll width and collapse the thumbnail that scales by it.
        expect(renderSheetsPreviewHtml(read, MEDIA).html).not.toContain('<img');
        // The full export still draws it, as the page is sized to reach it.
        expect(renderSheetsHtml(read, MEDIA, 'screen').html).toContain('<img');
    });

    test('the preview keeps an image that only overhangs its window', () => {
        const read = withImages([{ id: 'img_1', mediaName: 'chart.png', x: 50, y: 0, width: 400, height: 10 }]);
        expect(renderSheetsPreviewHtml(read, MEDIA).html).toContain('<img');
    });

    test('a preview URL survives only while it is the resolved one', () => {
        // The preview arm embeds http(s) URLs, which the sanitizer strips unless the caller
        // allow-lists them — renderEigensheetsPreviewBody passes exactly the prepared map.
        const url = 'http://api.test/drive/o/m/file/f1/preview';
        const { html } = renderSheetsPreviewHtml(
            withImages([{ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 10, height: 10 }]),
            new Map([['chart.png', url]]),
        );
        expect(html).toContain(`src="${url}"`);
        expect(sanitizeExportHtml(html, { allowedRefs: new Set([url]) })).toContain(url);
        expect(sanitizeExportHtml(html)).not.toContain(url);
    });

    // Every tag repeats the whole data: URI, and the finished document crosses the API's heap.
    test('the bytes image tags write are held to the media cap, and a tag past it is counted', () => {
        const picture = `data:image/png;base64,${'A'.repeat(MAX_DECOMPRESSED_BYTES / 2 + 1)}`;
        const images = Array.from({ length: 3 }, (_, i) => ({
            id: `img_${i}`,
            mediaName: 'photo.png',
            x: i,
            y: 0,
            width: 10,
            height: 10,
        }));
        const out = renderSheetsHtml(withImages(images), new Map([['photo.png', picture]]), 'pdf');
        expect(out.html.match(/<img /g)).toHaveLength(1);
        expect(out.floatingLeftOut).toHaveLength(2);
    });

    test('an export draws at most MAX_EXPORT_FLOATING images and charts across its sheets, and counts the rest', () => {
        const images = (sheet: string) =>
            imagesOf(
                ...Array.from({ length: MAX_EXPORT_FLOATING / 2 + 5 }, (_, i) => ({
                    id: `${sheet}_${i}`,
                    mediaName: 'dot.png',
                    x: i,
                    y: 0,
                    width: 10,
                    height: 10,
                })),
            );
        const lost: string[] = [];
        const html = sheetsHtmlDocument({
            title: 'Dots',
            book: bookOf(
                { cells: { A1: 'grid' }, records: { image: images('a') } },
                { cells: { A1: 'grid' }, records: { image: images('b') } },
            ),
            mediaUrls: new Map([['dot.png', 'data:image/png;base64,AAAA']]),
            mode: 'pdf',
            lost: (code) => lost.push(code),
        });
        expect(html.match(/<img /g)).toHaveLength(MAX_EXPORT_FLOATING);
        expect(lost).toEqual(Array(10).fill('images-dropped'));
    });
});

// A chart draws as the painter's inline SVG in the same overlay, its range read from the book.
describe('Sheets HTML export — charts', () => {
    const cells = { A1: 'Team', B1: 'Points', A2: 'Ajax', B2: 42, A3: 'PSV', B3: 65 };
    const ref = (sheetId: string, row: [number, number], column: [number, number]): CellRangeRef => ({
        sheetId,
        row,
        column,
    });

    function chartOn(sheetId: string, box = { x: 120, y: 40, width: 400, height: 300 }, index = 'a0'): ChartRecord {
        const spec = sampleChartSpec('column');
        return {
            index,
            ...box,
            ...newChartSpecParts({
                ...spec,
                title: { text: 'Points scored' },
                series: { 's-1': { ...DEFAULT_CHART_SERIES_STYLE, color: '#2a78d6' } },
                data: {
                    source: 'range',
                    categories: ref(sheetId, [1, 2], [0, 0]),
                    series: [
                        {
                            id: 's-1',
                            name: ref(sheetId, [0, 0], [1, 1]),
                            values: ref(sheetId, [1, 2], [1, 1]),
                        },
                    ],
                },
            }),
        };
    }

    // The table holds the same strings, so labels are looked for inside the svg.
    const svgOf = (html: string) => html.slice(html.indexOf('<svg'), html.indexOf('</svg>'));

    const dataSheet = (charts: Record<string, ChartRecord>, images?: Record<string, ImageRecord>): SheetSpec => ({
        id: 'data',
        cells,
        records: { chart: charts, ...(images && { image: images }) },
    });
    const withChart = (chart = chartOn('data')) => bookOf(dataSheet({ c1: chart }));

    test('draws each chart as inline SVG at its stored box, with the labels its cells hold', () => {
        const out = renderSheetsHtml(withChart(), NO_MEDIA, 'screen');
        const [box] = classesFor(out, 'position:absolute;left:120px;top:40px;width:400px;height:300px;background:#fff');
        expect(out.html).toContain(
            `<div class="${box}"><svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"`,
        );
        for (const label of ['>Points scored<', '>Ajax<', '>PSV<', '>Points<'])
            expect(svgOf(out.html)).toContain(label);
    });

    test('a chart reads its range from another sheet', () => {
        const read = bookOf(
            {
                id: 'charts',
                name: 'Charts',
                records: { chart: { c1: chartOn('data', { x: 0, y: 0, width: 300, height: 200 }) } },
            },
            { id: 'data', name: 'Data', cells },
        );
        expect(svgOf(renderSheetsHtml(read, NO_MEDIA, 'screen').html)).toContain('>Ajax<');
    });

    test('the page reaches a chart parked past the used range', () => {
        const read = withChart(chartOn('data', { x: 600, y: 300, width: 100, height: 50 }));
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({ width: 700, height: 350 });
    });

    // A peer or a file can store any number; at a trillion px the painter overflows its stack.
    test('a stored box past the max side or off the grid draws at the max, its corner on the grid', () => {
        const read = withChart(chartOn('data', { x: 9.4e11, y: 40, width: 9.4e11, height: 9.4e11 }));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.html).toContain(`width="${CHART_MAX_SIDE}" height="${CHART_MAX_SIDE}"`);
        expect(out.size.width).toBe(REFERENCE_COLUMN_COUNT * SHEET_DEFAULT_COL_WIDTH + CHART_MAX_SIDE);
    });

    // One paint order for both kinds, as the editor stacks them.
    test('an image and a chart stack by their shared index', () => {
        const media = new Map([['chart.png', 'data:image/png;base64,']]);
        const drawn = (index: string) => {
            const image = { index, mediaName: 'chart.png', x: 0, y: 0, width: 10, height: 10 };
            const { html } = renderSheetsHtml(
                bookOf(dataSheet({ c1: chartOn('data') }, { img_1: image })),
                media,
                'screen',
            );
            return html.indexOf('<img') > html.indexOf('<svg') ? 'image on top' : 'chart on top';
        };
        expect(drawn('a1')).toBe('image on top');
        expect(drawn('Zz')).toBe('chart on top');
    });

    test('a rotated chart turns about its center as an image does', () => {
        const out = renderSheetsHtml(withChart({ ...chartOn('data'), angle: 90 }), NO_MEDIA, 'screen');
        expect(classesFor(out, 'background:#fff;transform:rotate(90deg);transform-origin:center center')).toHaveLength(
            1,
        );
    });

    test('the chart survives the document sanitizer', () => {
        const doc = sheetsHtmlDocument({
            title: 'T',
            book: withChart(),
            mediaUrls: NO_MEDIA,
            mode: 'pdf',
            lost: () => {},
        });
        expect(svgOf(doc)).toContain('>Ajax<');
        expect(svgOf(doc)).toContain('<path d="M0 0 L');
    });

    test('a chart draws the look it stores, its hatch clipped to each bar, through the sanitizer', () => {
        const doc = sheetsHtmlDocument({
            title: 'T',
            book: withChart({ ...chartOn('data'), seriesFillStyle: 'zigzag', color: '#334455', roughness: 1, seed: 7 }),
            mediaUrls: NO_MEDIA,
            mode: 'pdf',
            lost: () => {},
        });
        expect(svgOf(doc)).toContain('<clipPath id="');
        expect(svgOf(doc)).toContain('<g clip-path="url(#');
        expect(svgOf(doc)).toContain('fill="#334455"');
        expect(svgOf(renderSheetsHtml(withChart(), NO_MEDIA, 'screen').html)).not.toContain('<clipPath');
    });

    test('a chart past MAX_EXPORT_FLOATING is counted, and a preview past MAX_PREVIEW_FLOATING says so', () => {
        const charts: Record<string, ChartRecord> = {};
        for (let i = 0; i < MAX_EXPORT_FLOATING + 1; i++) {
            const box = { x: 0, y: 0, width: 200, height: 100 };
            charts[`c${i}`] = chartOn('data', box, `a${String(i).padStart(4, '0')}`);
        }
        const read = bookOf(dataSheet(charts));
        const lost: string[] = [];
        const html = sheetsHtmlDocument({
            title: 'Charts',
            book: read,
            mediaUrls: NO_MEDIA,
            mode: 'screen',
            lost: (code) => lost.push(code),
        });
        expect(html.match(/<svg /g)).toHaveLength(MAX_EXPORT_FLOATING);
        expect(lost).toEqual(['charts-dropped']);
        const preview = renderSheetsPreviewHtml(read, NO_MEDIA);
        expect(preview.html.match(/<svg /g)).toHaveLength(MAX_PREVIEW_FLOATING);
        expect(preview.truncated).toBe(true);
    });

    test('a preview whose window spends all its cells still draws its first chart', () => {
        const { maxRows, maxCols, maxCells } = PREVIEW_SHEET_BUDGET;
        const full: Record<string, number> = {};
        for (let i = 0; i < maxRows * maxCols; i++) full[toA1(Math.floor(i / maxCols), i % maxCols)] = i;
        expect(Object.keys(full)).toHaveLength(maxCells);
        const read = bookOf({ id: 'data', cells: full, records: { chart: { c1: chartOn('data') } } });
        expect(renderSheetsPreviewHtml(read, NO_MEDIA).html.match(/<svg /g)).toHaveLength(1);
    });

    // A chart below the preview's rows draws nothing there, so it doesn't count against the cap.
    test('only the charts a preview shows count, so charts far below its rows leave the one on top drawn', () => {
        // The chart on top is painted last, after more than the cap holds.
        const charts: Record<string, ChartRecord> = {
            top: chartOn('data', { x: 0, y: 60, width: 200, height: 100 }, 'a999'),
        };
        for (let i = 0; i < MAX_PREVIEW_FLOATING; i++) {
            const box = { x: 0, y: 40_000 + i * 120, width: 200, height: 100 };
            charts[`far${i}`] = chartOn('data', box, `a${String(i).padStart(3, '0')}`);
        }
        const preview = renderSheetsPreviewHtml(bookOf(dataSheet(charts)), NO_MEDIA);
        expect(preview.html.match(/<svg /g)).toHaveLength(1);
        expect(preview.truncated).toBe(true);
    });
});

describe('Sheets HTML export — the cell cap', () => {
    test('a wide sheet keeps every row and the columns from the left that fit with them', () => {
        const read = bookOf({ cells: { A1: 'top left', A264: 'last row', [toA1(0, 14_702)]: 'far right' } });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([...read.sheets()]);
        expect(trs(out.html)).toBe(264);
        expect(cols(out.html)).toBe(946);
        expect(tds(out.html)).toBe(264 * 946);
        expect(out.html).toContain('>last row<');
        expect(out.html).not.toContain('>far right<');
        expect(out.size).toEqual({ width: 946 * SHEET_DEFAULT_COL_WIDTH, height: 264 * SHEET_DEFAULT_ROW_HEIGHT });
    });

    test('a PDF keeps the columns one page holds, as the page cuts off the rest', () => {
        const read = bookOf({ cells: { A1: 'top left', A264: 'last row', [toA1(0, 14_702)]: 'far right' } });
        const out = renderSheetsHtml(read, NO_MEDIA, 'pdf');
        expect(out.cut).toEqual([...read.sheets()]);
        expect(trs(out.html)).toBe(264);
        expect(cols(out.html)).toBe(192);
        expect(out.size.width).toBe(192 * SHEET_DEFAULT_COL_WIDTH);
    });

    test('a sheet taller than the cap keeps its one column and the rows that fit', () => {
        const read = bookOf({ cells: { A1: 'top', A300000: 'bottom' } });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([...read.sheets()]);
        expect(cols(out.html)).toBe(1);
        expect(trs(out.html)).toBe(MAX_EXPORT_CELLS);
        expect(out.html).toContain('>top<');
        expect(out.html).not.toContain('>bottom<');
    });

    // The cells written are the walk: the count of them is its cost.
    test('a border at XFC1048575 cuts the walk to the cap, one PDF page of columns', () => {
        const read = bookOf({ cells: { A1: 'top left' }, looks: [farLook] });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([...read.sheets()]);
        expect(out.html).toContain('>top left<');
        expect(cols(out.html)).toBe(192);
        expect(trs(out.html)).toBe(1302);
        expect(tds(out.html)).toBe(192 * 1302);
    });

    test("a merge to XFD1048576 exports cut to the cap, its span with it, and the export's warning says so", async () => {
        const sheet: SheetSpec = { cells: { A1: 'merged' }, merges: [`A1:${FAR_CORNER}`] };
        const docOf = (merged: SheetSpec) => sheetsDocOf([merged]);
        const exported = await renderEigensheetsExport(docOf(sheet), 'html', 'Forged', async () => []);
        expect(exported.warnings).toEqual([{ code: 'sheets-cut', count: 1 }]);
        const html = new TextDecoder().decode(exported.data);
        expect(html).toContain('colspan="192"');
        expect(html).toContain('rowspan="1302"');
        expect(cols(html)).toBe(192);
        expect(tds(html)).toBe(1);
        // About 1 against the merge the cut leaves; past 3 when a merge's stored rows are walked, not the window's.
        const exportOf = (merged: SheetSpec) => ({
            setup: () => docOf(merged),
            run: (doc: Y.Doc) => renderEigensheetsExport(doc, 'html', 'Forged', async () => []),
        });
        const cut: SheetSpec = { ...sheet, merges: [`A1:${toA1(1301, 191)}`] };
        expect(await costRatio(exportOf(sheet), exportOf(cut))).toBeLessThan(3);
    });

    test('a sheet of a million rows keeps its ten columns and the rows that fit', () => {
        const read = bookOf({ cells: { A1: 'top left', J1000000: 'bottom right' } });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([...read.sheets()]);
        expect(cols(out.html)).toBe(10);
        expect(trs(out.html)).toBe(25_000);
    });

    test('a sheet too tall for its columns keeps one PDF page of them and the rows that fit', () => {
        const read = bookOf({ cells: { A1: 'top left', [toA1(1999, 499)]: 'bottom right' } });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([...read.sheets()]);
        expect(cols(out.html)).toBe(192);
        expect(trs(out.html)).toBe(1302);
    });

    test('a sheet left fewer cells than its rows keeps all its columns and the rows that fit', () => {
        const grid = (name: string, rows: number, columns: number): SheetSpec => ({
            name,
            cells: { A1: name, [toA1(rows - 1, columns - 1)]: name },
        });
        // 3,089 rows of 80 columns spend 247,120 cells and leave 2,880.
        const read = bookOf(grid('first', 3089, 80), grid('second', 3925, 20));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([read.sheets()[1]]);
        const [firstHtml, secondHtml] = out.html.split('<div class="sheet').slice(1);
        expect(trs(firstHtml)).toBe(3089);
        expect(cols(secondHtml)).toBe(20);
        expect(trs(secondHtml)).toBe(144);
    });

    test('a sheet of exactly the cap is not cut, and one more row cuts a column', () => {
        const grid = (rows: number) => bookOf({ cells: { A1: 'top left', [toA1(rows - 1, 499)]: 'bottom right' } });
        const exact = renderSheetsHtml(grid(500), NO_MEDIA, 'screen');
        expect(exact.cut).toEqual([]);
        expect(tds(exact.html)).toBe(MAX_EXPORT_CELLS);
        const over = renderSheetsHtml(grid(501), NO_MEDIA, 'screen');
        expect(over.cut).toHaveLength(1);
        expect(trs(over.html)).toBe(501);
        expect(cols(over.html)).toBe(499);
    });

    test('a row whose every column is hidden still counts against the cap, though it prints nothing', () => {
        const read = bookOf(
            { cells: { A1: 'hidden' }, columns: [[[0, 0], { hidden: 1 }]], merges: ['A1:A1048576'] },
            { cells: { A1: 'next' } },
        );
        const [sheet, next] = read.sheets();
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([sheet]);
        expect(out.leftOut).toEqual([next]);
        expect(out.html).toBe('');
    });

    test('the cap is spent across the sheets in tab order, and a sheet with too little left is left out', async () => {
        const read = bookOf(...['s0', 's1', 's2'].map((id) => ({ id, name: id, cells: { A1: id }, looks: [farLook] })));
        const sheets = read.sheets();
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        // The first sheet leaves 16 cells, too few for one row of the next.
        expect(out.cut).toEqual([sheets[0]]);
        expect(out.leftOut).toEqual([sheets[1], sheets[2]]);
        expect(out.html.split('<div class="sheet')).toHaveLength(2);
        expect(classesFor(out, 'page-break-after:always')).toEqual([]);
        expect(tds(out.html)).toBe(192 * 1302);
        expect(out.html).toContain('>s0<');
        expect(out.html).not.toContain('>s1<');
        // Through a stored workbook, a merge over the grid spends the cap as the border does.
        const forged = (id: string): SheetSpec => ({ id, name: id, cells: { A1: id }, merges: [`A1:${FAR_CORNER}`] });
        const doc = sheetsDocOf(['s0', 's1', 's2'].map(forged));
        const exported = await renderEigensheetsExport(doc, 'html', 'Forged', async () => []);
        expect(exported.warnings).toEqual([
            { code: 'sheets-cut', count: 1 },
            { code: 'sheets-left-out', count: 2 },
        ]);
    });

    test('the PDF page fits the sheets the export keeps, not one it left out', () => {
        // A sheet of exactly the cap leaves nothing, so the wide sheet after it is left out.
        const read = bookOf(
            { cells: { A1: 0, [toA1(MAX_EXPORT_CELLS - 1, 0)]: 1 } },
            { cells: { A1: 'wide' }, columns: [[[0, 0], { size: 5000 }]] },
        );
        const out = renderSheetsHtml(read, NO_MEDIA, 'pdf');
        expect(out.leftOut).toEqual([read.sheets()[1]]);
        expect(out.size).toEqual({
            width: SHEET_DEFAULT_COL_WIDTH,
            height: MAX_EXPORT_CELLS * SHEET_DEFAULT_ROW_HEIGHT,
        });
        expect(out.html).not.toContain('>wide<');
        // The document's page is that size with its margins, here of a workbook small enough to sanitize at once.
        const html = sheetsHtmlDocument({
            title: 'One',
            book: bookOf({ cells: { A1: 0 } }),
            mediaUrls: NO_MEDIA,
            mode: 'pdf',
            lost: () => {},
        });
        expect(html).toContain(
            `@page { size: ${SHEET_DEFAULT_COL_WIDTH + 100}px ${SHEET_DEFAULT_ROW_HEIGHT + 100}px; margin: 40px; }`,
        );
    });

    test('a later sheet gets what the earlier ones left, columns first', () => {
        const grid = (name: string, rows: number): SheetSpec => ({
            name,
            cells: { A1: name, [toA1(rows - 1, 499)]: name },
        });
        const read = bookOf(grid('first', 400), grid('second', 200));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([read.sheets()[1]]);
        const [, secondHtml] = out.html.split('<div class="sheet').slice(1);
        expect(trs(secondHtml)).toBe(200);
        expect(cols(secondHtml)).toBe(250);
    });

    // A book holds at most 1,000 sheets, so one tall sheet spends the cap but 500 cells before the tiny ones.
    test('in a PDF each sheet that draws costs a page of cells, so a workbook of tiny sheets is cut', () => {
        const spent = MAX_EXPORT_CELLS - 500;
        const read = bookOf(
            { name: 'Tall', cells: { A1: 'tall', [toA1(spent - 1, 0)]: 'end' } },
            ...Array.from({ length: 5 }, (_, i) => ({ name: `S${i}`, cells: { A1: `tiny ${i}` } })),
            { name: 'Blank' },
        );
        // The PDF prints the first four, and the blank sheet, which takes no page, is not counted.
        const pdf = renderSheetsHtml(read, NO_MEDIA, 'pdf');
        expect(pdf.leftOut).toEqual([read.sheets()[5]]);
        expect(tds(pdf.html)).toBe(spent + 4);
        expect(pdf.html).toContain('>tiny 3<');
        expect(pdf.html).not.toContain('>tiny 4<');
        // The HTML download has no pages, so it keeps every sheet.
        const screen = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(screen.leftOut).toEqual([]);
        expect(tds(screen.html)).toBe(spent + 5);
    });

    // Excel's used range leaves out column and row formatting, which a look that runs to the grid's last row or last
    // column is, as the import stores a column's style under the cells that wear their own.
    test("a column's or row's look leaves the window to the cells, so every sheet is kept whole", () => {
        const blue = { bg: '#0000FF' };
        const formatted = (id: string): SheetSpec => ({
            id,
            name: id,
            cells: { A1: id, C3: 3 },
            looks: [
                ['B1:B1048576', blue],
                ['A4:XFD4', blue],
                ['B1', { bg: '#FF0000' }],
                ['A4', { bl: 1 }],
                ['D2:D6', { fc: '#00FF00' }],
            ],
        });
        const out = renderSheetsHtml(bookOf(...['s0', 's1', 's2'].map(formatted)), NO_MEDIA, 'pdf');
        expect([out.cut.length, out.leftOut.length]).toEqual([0, 0]);
        expect(out.html.split('<div class="sheet')).toHaveLength(4);
        expect(trs(out.html)).toBe(3 * 6);
        expect(cols(out.html)).toBe(3 * 4);
    });

    test('a sheet under the cap is not cut and carries no warning', async () => {
        expect(renderSheetsHtml(bookOf({ cells: { A1: 'x' } }), NO_MEDIA, 'screen').cut).toEqual([]);
        const doc = sheetsDocOf([{ cells: { A1: 'x' } }]);
        expect((await renderEigensheetsExport(doc, 'html', 'Small', async () => [])).warnings).toEqual([]);
    });
});

// What a sheet can hold far from its cells: each must cost what the window renders, not what it names.
describe('Sheets HTML export — the window over far keys', () => {
    const topLeft = (spec: SheetSpec = {}): SheetSpec => ({ cells: { A1: 'top left' }, ...spec });

    test('a sheet whose every row is hidden still spends a cell for each column it keeps', async () => {
        const sheetsTo = (column: number, rows: SheetSpec['rows']) =>
            bookOf(
                ...Array.from({ length: 20 }, (_, i) =>
                    topLeft({ name: `s${i}`, rows, looks: [[toA1(0, column), { bdb: side }]] }),
                ),
            );
        const read = sheetsTo(REFERENCE_COLUMN_COUNT - 2, [[[0, 0], { hidden: 1 }]]);
        const sheets = read.sheets();
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        // Fifteen sheets keep all 16,383 columns, the sixteenth the 4,255 cells left, and the rest are left out. None
        // of them prints.
        expect(out.html).toBe('');
        expect(out.cut).toEqual([sheets[15]]);
        expect(out.leftOut).toEqual(sheets.slice(16));
        // Against sheets that show the cells the cap holds: about 0.03, and 0.45 when a sheet walks every track of
        // the grid for its budget.
        const shown = sheetsTo(12_499, undefined);
        expect(await costRatio(rendered(read), rendered(shown))).toBeLessThan(0.15);
    });

    test('a merge whose edge row or column is hidden still draws its four outer borders', () => {
        const edge = { style: 1, color: '#000000' };
        const looks: [string, CellAttrs][] = [];
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 2; c++) {
                looks.push([
                    toA1(r, c),
                    {
                        ...(r === 0 && { bdt: edge }),
                        ...(r === 2 && { bdb: edge }),
                        ...(c === 0 && { bdl: edge }),
                        ...(c === 1 && { bdr: edge }),
                    },
                ]);
            }
        }
        const hiddens: SheetSpec[] = [
            {},
            { rows: [[[2, 2], { hidden: 1 }]] },
            { columns: [[[1, 1], { hidden: 1 }]] },
            { rows: [[[0, 0], { hidden: 1 }]] },
        ];
        for (const hidden of hiddens) {
            const read = bookOf({ cells: { A1: 'm', D5: 'z' }, merges: ['A1:B3'], looks, ...hidden });
            const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
            const cls = out.html.match(/<td[^>]*class="(s\d+)"[^>]*>m</)?.[1];
            const declarations = out.css.match(new RegExp(`\\.${cls}\\{([^}]*)\\}`))?.[1].split(';');
            expect(declarations?.filter((d) => d.startsWith('border-')).sort()).toEqual([
                'border-bottom:1px solid #000000',
                'border-left:1px solid #000000',
                'border-right:1px solid #000000',
                'border-top:1px solid #000000',
            ]);
        }
    });

    // All borders put a right side on every cell of the merge, and the editor draws only the last one's.
    test('a merge the window cuts draws no side on the cut, and its edges inside the window', () => {
        const edge = { style: 1, color: '#000000' };
        const last = toA1(0, PREVIEW_SHEET_BUDGET.maxCols + 9);
        const read = bookOf({
            cells: { A1: 'm' },
            merges: [`A1:${last}`],
            looks: [[`A1:${last}`, { bdt: edge, bdb: edge, bdl: edge, bdr: edge }]],
        });
        const { html } = renderSheetsPreviewHtml(read, NO_MEDIA);
        const style = html.match(/<td colspan="50" style="([^"]*)"/)?.[1].split(';');
        expect(style?.filter((d) => d.startsWith('border-')).sort()).toEqual([
            'border-bottom:1px solid #000000',
            'border-left:1px solid #000000',
            'border-top:1px solid #000000',
        ]);
    });

    // The editor stores an empty list for a rule that takes no value, and the evaluator reads the first one.
    test('a date rule with no value draws nothing and fails nothing', () => {
        const read = bookOf({
            cells: { A1: 46_000 },
            looks: [['A1', { fa: 'yyyy-mm-dd' }]],
            records: {
                conditionalFormat: {
                    f1: {
                        type: 'default',
                        ranges: [[0, 0, 0, 0]],
                        order: 'a0',
                        look: { bg: '#ff0000' },
                        conditionName: 'occurrenceDate',
                        conditionValue: [],
                    },
                },
            },
        });
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').html).toContain('>2025-12-09<');
    });

    test('a sheet whose every row or every column is hidden prints no page, as a blank one prints none', () => {
        const out = renderSheetsHtml(
            bookOf(
                topLeft({ name: 'rows', rows: [[[0, 0], { hidden: 1 }]] }),
                topLeft({ name: 'shown' }),
                topLeft({ name: 'columns', columns: [[[0, 0], { hidden: 1 }]] }),
            ),
            NO_MEDIA,
            'pdf',
        );
        expect(out.html).toBe(renderSheetsHtml(bookOf(topLeft({ name: 'shown' })), NO_MEDIA, 'pdf').html);
    });

    test('an empty tab between two others adds no page', () => {
        const a = { name: 'a', cells: { A1: 'a' } };
        const c = { name: 'c', cells: { A1: 'c' } };
        expect(renderSheetsHtml(bookOf(a, { name: 'empty' }, c), NO_MEDIA, 'screen')).toEqual(
            renderSheetsHtml(bookOf(a, c), NO_MEDIA, 'screen'),
        );
    });

    test('merges right of the window cost nothing per rendered cell', async () => {
        const merges = Array.from(
            { length: 10_000 },
            (_, i) => `${toA1(0, 1000 + i)}:${toA1(REFERENCE_ROW_COUNT - 1, 1000 + i)}`,
        );
        const read = bookOf(topLeft({ merges }));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(cols(out.html)).toBe(192);
        expect(trs(out.html)).toBe(1302);
        expect(out.html).not.toContain('colspan');
        // The merges the window hands the render, each of which it reads the looks of.
        const [sheet] = read.sheets();
        const handed = await countCalls(
            0,
            (count) => count(spyOn(sheet, 'mergesIn'), (_args, found) => found.length),
            () => renderSheetsHtml(read, NO_MEDIA, 'screen'),
        );
        expect(handed).toBe(0);
    });

    // The one cell written is the expansion: a hidden row it walked would be a row of the table.
    test('a merge over many hidden rows expands only over the rows that show', () => {
        const read = bookOf(
            topLeft({
                rows: [[[0, 1999], { hidden: 1 }]],
                merges: [`A1:${toA1(2000, REFERENCE_COLUMN_COUNT - 1)}`],
                looks: [['A1', { bdb: side }]],
            }),
        );
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(trs(out.html)).toBe(1);
        expect(tds(out.html)).toBe(1);
        expect(out.html).toContain(`colspan="${REFERENCE_COLUMN_COUNT}"`);
        expect(out.html).toContain('>top left<');
    });

    test('sheets the cap leaves out cost no walk over their rows', async () => {
        const sheetsOf = (count: number) =>
            bookOf(
                ...Array.from({ length: count }, (_, i) =>
                    topLeft({
                        name: `s${i}`,
                        rows: [[[5, 5], { hidden: 1 }]],
                        columns: [[[5, 5], { hidden: 1 }]],
                        looks: [farLook],
                    }),
                ),
            );
        const read = sheetsOf(300);
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.cut).toEqual([read.sheets()[0]]);
        expect(out.leftOut).toHaveLength(299);
        // About 1 against the first sheet alone; past 3 when a sheet left out walks its rows.
        expect(await costRatio(rendered(read), rendered(sheetsOf(1)))).toBeLessThan(3);
    });

    test("a merge's span counts the rows and columns that show, so it matches the colgroup", () => {
        const spans = bookOf({
            cells: { A1: 'merged', D1: 'after' },
            columns: [[[1, 1], { hidden: 1 }]],
            rows: [[[1, 1], { hidden: 1 }]],
            merges: ['A1:C3'],
        });
        const out = renderSheetsHtml(spans, NO_MEDIA, 'screen');
        expect(cols(out.html)).toBe(3);
        expect(out.html).toContain('colspan="2" rowspan="2"');
        expect(out.html).toContain('>after<');

        const cut = bookOf(topLeft({ columns: [[[1, 1], { hidden: 1 }]], merges: [`A1:${FAR_CORNER}`] }));
        const cutOut = renderSheetsHtml(cut, NO_MEDIA, 'screen');
        expect(cutOut.html).toContain(`colspan="${cols(cutOut.html)}"`);

        // A merge whose first row is hidden draws its text on the first row that shows.
        const hiddenFirst = bookOf(topLeft({ rows: [[[0, 0], { hidden: 1 }]], merges: ['A1:B3'] }));
        const hiddenOut = renderSheetsHtml(hiddenFirst, NO_MEDIA, 'screen');
        expect(trs(hiddenOut.html)).toBe(2);
        expect(hiddenOut.html).toContain('<td colspan="2" rowspan="2" class=');
        expect(hiddenOut.html).toContain('>top left<');
    });

    test('a negative or absurd column width or row height draws as the default, and the page fits what is drawn', () => {
        const read = bookOf(
            topLeft({
                columns: [
                    [[0, 0], { size: -1_000_000_000 }],
                    [[1, 1], { size: Number.POSITIVE_INFINITY }],
                ],
                rows: [[[0, 0], { size: -5 }]],
                looks: [farLook],
            }),
        );
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(cols(out.html)).toBe(192);
        expect(out.size).toEqual({ width: 192 * SHEET_DEFAULT_COL_WIDTH, height: 1302 * SHEET_DEFAULT_ROW_HEIGHT });
        expect(classesFor(out, `width:${SHEET_DEFAULT_COL_WIDTH}px`)).toHaveLength(1);
        expect(out.html).not.toContain('-1000000000');
    });
});

// One walk finds the track a pixel lands in for the window and for the xlsx drawing's anchors.
describe('trackAt', () => {
    const length: Axis['length'] = ({ hidden, size }) => (hidden ? 0 : (size ?? 100));
    const columns: Axis = {
        runs: [
            [[0, 0], { size: 50 }],
            [[1, 1], { hidden: 1 }],
            [[2, 2], { size: 80 }],
        ],
        length,
        fallback: 100,
    };
    const rows: Axis = {
        runs: [
            [[0, 0], { hidden: 1 }],
            [[1, 1], { size: 40 }],
            [[3, 3], { hidden: 1 }],
        ],
        length,
        fallback: 25,
    };
    const at = (axis: Axis, px: number, last = 16383) => {
        const { index, start } = trackAt(axis, px, last);
        return [index, px - start];
    };

    test('finds the track a pixel lands in and the pixels into it', () => {
        expect([at(columns, 0), at(columns, 49.5), at(columns, 70), at(columns, 130 + 100 + 7)]).toEqual([
            [0, 0],
            [0, 49.5],
            [2, 20],
            [4, 7],
        ]);
        expect([at(rows, 30), at(rows, 52)]).toEqual([
            [1, 30],
            [2, 12],
        ]);
    });

    test('a track boundary starts the next shown track, past the hidden ones', () => {
        expect([at(columns, 50), at(rows, 0), at(rows, 65)]).toEqual([
            [2, 0],
            [1, 0],
            [4, 0],
        ]);
    });

    test('the last track takes the rest, and a pixel before the grid is in its first track', () => {
        expect(at(columns, 1_638_130 + 500)).toEqual([16383, 500]);
        expect(at(columns, 1e9, 2)).toEqual([2, 1e9 - 50]);
        expect(trackAt(rows, -0.001, 9)).toEqual({ index: 0, start: 0 });
    });

    test('a default of no pixels passes every default line, and a run past the last line ends there', () => {
        const flat: Axis = { runs: [[[3, 9], { size: 10 }]], length, fallback: 0 };
        expect([trackAt(flat, 0, 99), trackAt(flat, 15, 99), trackAt(flat, 1000, 99)]).toEqual([
            { index: 3, start: 0 },
            { index: 4, start: 10 },
            { index: 99, start: 70 },
        ]);
        expect(trackAt(flat, 1000, 5)).toEqual({ index: 5, start: 20 });
        expect(trackAt({ ...flat, runs: [[[200, 300], { size: 10 }]] }, 1000, 99)).toEqual({ index: 99, start: 0 });
    });
});
