import { beforeAll, describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import type { CellAttrs } from '@workspace/lib/sheets/ops';
import type { EngineBook } from '@workspace/sheet/engine';
import { sheetsHtmlDocument } from '../../lib/export/sheets/render';
import { htmlToPdf } from '../../lib/export/weasyprint';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf } from '../fixtures/sheets-book';
import type { Raster } from '../pdf-test-helpers';
import { pageCount, pixelAt, rasterize, rasterizer, weasyPrintPython } from '../pdf-test-helpers';
import { NO_MEDIA } from '../setup';

// The page margin the export sets, in CSS px, and the points a CSS px prints at.
const MARGIN = 40;
const PT_PER_PX = 0.75;

// The box, in points, around every pixel that is not white.
function inkBox(page: Raster): { minX: number; minY: number; maxX: number; maxY: number } {
    const box = { minX: page.width, minY: page.height, maxX: -1, maxY: -1 };
    for (let y = 0; y < page.height; y++) {
        for (let x = 0; x < page.width; x++) {
            if (pixelAt(page, x, y).every((channel) => channel > 230)) continue;
            box.minX = Math.min(box.minX, x);
            box.minY = Math.min(box.minY, y);
            box.maxX = Math.max(box.maxX, x);
            box.maxY = Math.max(box.maxY, y);
        }
    }
    return box;
}

// CI installs neither WeasyPrint nor a rasterizer, so these suites run only where they are on the machine.
const weasyPrint = weasyPrintPython !== null;
const suite = weasyPrint && rasterizer ? describe : describe.skip;

(weasyPrint ? describe : describe.skip)('sheets PDF — rows print at their stored height', () => {
    // The first render looks for WeasyPrint, which imports it once more.
    beforeAll(async () => {
        await htmlToPdf('<p>x</p>');
    });

    const pdfOf = async (sheet: SheetSpec) => {
        const html = sheetsHtmlDocument({
            title: 'Rows',
            book: bookOf(sheet),
            mediaUrls: NO_MEDIA,
            mode: 'pdf',
            lost: () => {},
        });
        return pageCount(await htmlToPdf(html));
    };

    // The editor clips a cell to its row, so a row as tall as its text would print pages of its own.
    test('a wrapped cell of 600 lines prints on the one page its row takes', async () => {
        const text = Array.from({ length: 600 }, (_, i) => `line ${i}`).join('\n');
        expect(await pdfOf({ cells: { A1: text }, looks: [['A1', { tb: '2' }]] })).toBe(1);
    });

    test('a font too large for its row prints the row at its stored height', async () => {
        const cells = Object.fromEntries(Array.from({ length: 200 }, (_, r) => [`A${r + 1}`, 'X']));
        expect(await pdfOf({ cells, looks: [['A1:A200', { fs: 409 }]] })).toBe(1);
    });

    // 239 rows of 80 px fill the 19,120 px a page prints, so 500 rows take three pages. As tall as their two lines of 60 pt,
    // more than twice that, they would take more.
    test('500 rows of wrapped text print on the pages their stored heights pack into', async () => {
        const text = 'one\ntwo';
        const cells = Object.fromEntries(Array.from({ length: 500 }, (_, r) => [`A${r + 1}`, text]));
        const rows: SheetSpec['rows'] = [[[0, 499], { size: 80 }]];
        expect(await pdfOf({ cells, looks: [['A1:A500', { tb: '2', fs: 60 }]], rows })).toBe(3);
    });
});

// The rows, in points, that hold ink between two heights of the page.
function inkRows(page: Raster, from: number, to: number): { top: number; bottom: number } {
    const rows = { top: to, bottom: from - 1 };
    for (let y = Math.ceil(from); y < to; y++) {
        for (let x = 0; x < page.width; x++) {
            if (pixelAt(page, x, y).every((channel) => channel > 230)) continue;
            rows.top = Math.min(rows.top, y);
            rows.bottom = Math.max(rows.bottom, y);
            break;
        }
    }
    return rows;
}

suite('sheets PDF — a cell draws its text as the editor does', () => {
    // Each text prints twice: in a default row of 20 px, then wrapped on one line in a row of 60 px that nothing can cut,
    // where it is clipped as a 12 pt line in a default row is. The editor draws all of these whole in the default row, so
    // the PDF must too: the default row's ink is as tall as the tall row's.
    const texts: { v: string; look: CellAttrs }[] = [
        { v: 'gjpqy Ag', look: { fs: 10 } },
        { v: 'gjpqy Ag', look: { fs: 12 } },
        { v: 'gjpqy Ag', look: { fs: 14 } },
        { v: 'under 12', look: { fs: 12, un: 1 } },
        { v: 'top gjpqy Ag', look: { fs: 14, vt: 1 } },
        { v: 'bottom gjpqy Ag', look: { fs: 14, vt: 2 } },
        { v: 'middle gjpqy Ag', look: { fs: 14, vt: 0 } },
    ];
    const DEFAULT_ROW = 20;
    const TALL_ROW = 60;
    const tallFrom = texts.length * DEFAULT_ROW;
    const rowTop = (i: number) => (i < texts.length ? i * DEFAULT_ROW : tallFrom + (i - texts.length) * TALL_ROW);
    const rowHeight = (i: number) => (i < texts.length ? DEFAULT_ROW : TALL_ROW);
    let page: Raster;
    const band = (i: number) => {
        const pt = (px: number) => (MARGIN + px) * PT_PER_PX;
        const ink = inkRows(page, pt(rowTop(i)), pt(rowTop(i) + rowHeight(i)));
        return { ...ink, rowTop: pt(rowTop(i)), rowBottom: pt(rowTop(i) + rowHeight(i)) };
    };

    beforeAll(async () => {
        const wrapped = texts.map(({ v, look }) => ({ v, look: { ...look, tb: '2' } }));
        const all = [...texts, ...wrapped];
        const read: EngineBook = bookOf({
            cells: Object.fromEntries(all.map(({ v }, r) => [`A${r + 1}`, v])),
            looks: all.map(({ look }, r) => [`A${r + 1}`, look]),
            fields: { grid: 0 },
            rows: [[[texts.length, 2 * texts.length - 1], { size: TALL_ROW }]],
            columns: [[[0, 0], { size: 300 }]],
        });
        const html = sheetsHtmlDocument({
            title: 'Look',
            book: read,
            mediaUrls: NO_MEDIA,
            mode: 'pdf',
            lost: () => {},
        });
        page = await rasterize(await htmlToPdf(html));
    });

    test('text the editor draws whole in a default row prints whole, descenders and underline included', () => {
        for (let i = 0; i < texts.length; i++) {
            const inRow = band(i);
            const whole = band(texts.length + i);
            expect(inRow.bottom - inRow.top).toBeGreaterThanOrEqual(whole.bottom - whole.top - 1);
        }
    });

    // The canvas centers the text's ink in the cell, and puts it 2 px from the top or the bottom, the bottom without an
    // alignment. Clipped text sits there too; a plain line sits where CSS puts it, its ink about 0.1em low.
    test('the ink sits where the canvas puts it: in the middle, or 2 px from the top or the bottom', () => {
        const middle = band(texts.length + 6);
        const offCenter = (middle.top + middle.bottom - middle.rowTop - middle.rowBottom) / 2;
        expect(Math.abs(offCenter)).toBeLessThanOrEqual(1);
        const top = band(texts.length + 4);
        expect(Math.abs(top.top - top.rowTop - 2 * PT_PER_PX)).toBeLessThanOrEqual(1);
        for (const i of [2, 5]) {
            const bottom = band(texts.length + i);
            expect(Math.abs(bottom.rowBottom - bottom.bottom - 2 * PT_PER_PX)).toBeLessThanOrEqual(1.5);
        }
    });
});

suite('sheets PDF — a rotated chart', () => {
    // WeasyPrint draws a CSS rotate about the box's center, as the editor does: a 480 × 240 chart at 90° prints 240 wide
    // and 480 tall about the center of the box it stores, (340, 420).
    test('prints turned about the center of its stored box, on a page that holds it', async () => {
        const chart = { index: 'a0', x: 100, y: 300, width: 480, height: 240, angle: 90 };
        const read = bookOf({
            records: {
                chart: {
                    c1: {
                        ...chart,
                        ...newChartSpecParts(sampleChartSpec({ type: 'column', orientation: 'vertical' })),
                    },
                },
            },
        });
        const html = sheetsHtmlDocument({
            title: 'Chart',
            book: read,
            mediaUrls: NO_MEDIA,
            mode: 'pdf',
            lost: () => {},
        });
        const page = await rasterize(await htmlToPdf(html));
        const ink = inkBox(page);
        const pt = (px: number) => (MARGIN + px) * PT_PER_PX;
        const turned = { minX: pt(220), minY: pt(180), maxX: pt(460), maxY: pt(660) };
        expect(ink.maxY - ink.minY).toBeGreaterThan(1.5 * (ink.maxX - ink.minX));
        expect(ink.minX).toBeGreaterThanOrEqual(turned.minX - 2);
        expect(ink.maxX).toBeLessThanOrEqual(turned.maxX + 2);
        expect(ink.minY).toBeGreaterThanOrEqual(turned.minY - 2);
        expect(ink.maxY).toBeLessThanOrEqual(turned.maxY + 2);
        expect(page.height).toBeGreaterThan(turned.maxY);
    });
});
