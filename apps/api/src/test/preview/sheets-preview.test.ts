import { beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { DEFAULT_CHART_SERIES_STYLE, newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { columnIndexToLabel, SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { ChartRecord, ImageRecord } from '@workspace/lib/sheets/ops';
import type { DrivePath } from '@workspace/lib/types/drive';
import { generateNKeysBetween } from '@workspace/lib/vector';
import type { EngineBook } from '@workspace/sheet/engine';
import * as Y from 'yjs';
import {
    MAX_PREVIEW_FLOATING,
    PREVIEW_SHEET_BUDGET,
    renderSheetsHtml,
    renderSheetsPreviewHtml,
} from '../../lib/export/sheets/render';
import { getHome } from '../../lib/home/get-home';
import { renderEigensheetsPreviewBody } from '../../lib/preview/eigensheets-render';
import { renderPreviewTruncatedMarker } from '../../lib/preview/preview-marker';
import {
    buildGoldenOps,
    buildGoldenSheets,
    buildHeavyOps,
    buildHeavySheets,
    GOLDEN_OPS_EDIT,
    GOLDEN_OPS_PARTIAL_EDIT,
    GOLDEN_ROW1_TOTAL,
    GOLDEN_SHEET2_MARKER,
    HEAVY_FAR_CORNER,
    seedSheetsDoc,
} from '../fixtures/heavy-sheets';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../fixtures/sheets-book';
import type { TestContext } from '../setup';
import { authedRequest, driveGet, drivePost, getTestContext, NO_MEDIA } from '../setup';
import { runSlow } from '../test-env';

// Golden output assertions for the eigensheets preview pipeline. The hash at
// the bottom pins the exact sanitized body for the deterministic golden fixture —
// it may only change for an intentional renderer/budget change, never as refactor
// fallout.

type TextPreview = { body: string; mode: string };

describe('eigensheets preview (golden)', () => {
    let ctx: TestContext;
    let mountId: string;
    let rootId: string;
    let body: string;

    beforeAll(async () => {
        ctx = await getTestContext();
        mountId = 'default';
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, mountId, 'root');
        rootId = root.id;

        const sheetsPath = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            mountId,
            `folder/${rootId}/create/sheets`,
            { fileName: 'golden-preview' },
        );
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument(mountId, sheetsPath.id);
        seedSheetsDoc(collab.doc, buildGoldenSheets(), buildGoldenOps());

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/${mountId}/file/${sheetsPath.id}/text-preview`,
        );
        expect(res.status).toBe(200);
        const preview = (await res.json()) as TextPreview;
        expect(preview.mode).toBe('eigensheets');
        body = preview.body;
    });

    test('renders first-sheet content with its formulas computed by the read', () => {
        expect(body).toContain('Region 1');
        // The fixture is stored uncomputed, and the read computes its `=SUM(B2:E2)` and `=IF(F2>1500,…)` cells.
        expect(body).toContain(`>${GOLDEN_ROW1_TOTAL}</td>`);
        expect(body).toContain('>low</td>');
        // Edits from the pending-ops array are replayed on top of the snapshot.
        expect(body).toContain(GOLDEN_OPS_EDIT);
        expect(body).toContain(GOLDEN_OPS_PARTIAL_EDIT);
    });

    test('renders conditional formatting, data bars, merges, borders, rotation', () => {
        expect(body).toContain('background:#ffe08a'); // greaterThan rule fired
        expect(body).toContain('color:#7a1f1f');
        expect(body).toContain('background:#638ec6'); // dataBar fill
        expect(body).toContain('background:#d1f0d1'); // cross-sheet formula rule (=Data!A1>10)
        expect(body).toContain('colspan="2"');
        expect(body).toContain('border-left:2px solid #1a5fb4');
        expect(body).toContain('rotate(-45deg)');
    });

    test('renders only the first sheet and appends the truncated marker', () => {
        expect(body).not.toContain(GOLDEN_SHEET2_MARKER);
        expect(body).toContain('Preview truncated');
    });

    test('sanitizes hostile content and blocks non-web link schemes', () => {
        expect(body).not.toMatch(/<script/i);
        expect(body).not.toContain('javascript:alert');
        expect(body).toContain('href="https://example.com/report"');
    });

    test('body matches the pinned golden hash', () => {
        const hash = new Bun.CryptoHasher('sha256').update(body).digest('hex');
        expect(hash).toBe(GOLDEN_BODY_SHA256);
    });
});

describe('eigensheets preview (read policy)', () => {
    test('formula cells without stored values render computed — the read settles the book', () => {
        const doc = new Y.Doc();
        seedSheetsDoc(doc, buildGoldenSheets(), []);

        const { body: rendered, warnings } = renderEigensheetsPreviewBody(doc, NO_MEDIA);
        expect(rendered).toContain('Region 1');
        expect(rendered).toContain(`>${GOLDEN_ROW1_TOTAL}</td>`);
        expect(warnings).toEqual([]);
        doc.destroy();
    });

    // A cell background is escapeHtml'd into the style attribute, so a CRDT string like
    // `red;background-image:url(http://…)` reaches the preview intact. The body renders as
    // live DOM in the drive hero, so the shared sanitizer must neutralize the url() — else
    // every viewer fires the beacon.
    test('a hostile cell background cannot beacon a viewer', () => {
        const doc = new Y.Doc();
        seedSheetsDoc(
            doc,
            [{ cells: { A1: 'Beacon' }, looks: [['A1', { bg: 'red;background-image:url(http://evil.example/x)' }]] }],
            [],
        );

        const { body } = renderEigensheetsPreviewBody(doc, NO_MEDIA);
        expect(body).toContain('Beacon');
        expect(body).not.toContain('http://evil.example');
        expect(body).not.toMatch(/url\(http/i);
        doc.destroy();
    });
});

// Floating images are a media reference: the main thread resolves the name to a
// /file/<id>/preview URL, and the preview body embeds it. A separate fixture — the golden
// one above pins bytes that must not move for this.
describe('eigensheets preview (floating images)', () => {
    const IMAGE_URL = 'http://api.test/drive/owner/default/file/media-1/preview';

    const imageAt = (x: number, y = 30): { img_1: ImageRecord } => ({
        img_1: { index: 'a0', mediaName: 'chart.png', x, y, width: 160, height: 120 },
    });

    function seedImageSheet(x = 90): Y.Doc {
        const doc = new Y.Doc();
        seedSheetsDoc(doc, [{ cells: { A1: 'Grid' }, records: { image: imageAt(x) } }], []);
        return doc;
    }

    test('the image reaches the body at its stored geometry', () => {
        const doc = seedImageSheet();
        const { body } = renderEigensheetsPreviewBody(doc, new Map([['chart.png', IMAGE_URL]]));
        expect(body).toContain(`src="${IMAGE_URL}"`);
        expect(body).toContain('left:90px;top:30px;width:160px;height:120px');
        doc.destroy();
    });

    // The overlay draws from the used range's origin, so an image anchored deeper in the
    // grid keeps its cell only if the preview subtracts exactly what the export subtracts.
    // The quick look renders this fragment at 1:1 in app CSS, where the grid under the
    // overlay must keep the declared pitch (packages/ui globals.css, .eigensheets-preview).
    test('an image past the used range origin gets the export geometry', () => {
        // Used range starts at C5, the image at E7 — both in default grid pixels.
        const sheet: SheetSpec = {
            cells: { C5: 'C5' },
            records: {
                image: {
                    img_1: {
                        index: 'a0',
                        mediaName: 'chart.png',
                        x: 4 * SHEET_DEFAULT_COL_WIDTH,
                        y: 6 * SHEET_DEFAULT_ROW_HEIGHT,
                        width: 160,
                        height: 120,
                    },
                },
            },
        };
        const media = new Map([['chart.png', IMAGE_URL]]);
        // The C5 origin takes two columns and four rows off the stored geometry.
        const geometry = `position:absolute;left:${2 * SHEET_DEFAULT_COL_WIDTH}px;top:${2 * SHEET_DEFAULT_ROW_HEIGHT}px;width:160px;height:120px`;

        const doc = new Y.Doc();
        seedSheetsDoc(doc, [sheet], []);
        expect(renderEigensheetsPreviewBody(doc, media).body).toContain(`style="${geometry}"`);
        // The full export interns the very same declaration into its stylesheet.
        expect(renderSheetsHtml(bookOf(sheet), media, 'screen').css).toContain(`{${geometry}}`);
        doc.destroy();
    });

    test('an image anchored above the used range reaches the body', () => {
        const doc = new Y.Doc();
        seedSheetsDoc(
            doc,
            [
                {
                    cells: { C5: 'C5' },
                    records: {
                        image: { img_1: { index: 'a0', mediaName: 'chart.png', x: 0, y: 0, width: 160, height: 60 } },
                    },
                },
            ],
            [],
        );
        const { body } = renderEigensheetsPreviewBody(doc, new Map([['chart.png', IMAGE_URL]]));
        expect(body).toContain('left:0px;top:0px;width:160px;height:60px');
        doc.destroy();
    });

    // Past the budget window's own right edge, not merely past the one-cell grid: the
    // overlay would stretch the fragment's scroll width and collapse the thumbnail.
    test('an image parked far outside the budget window stays out of the body', () => {
        const doc = seedImageSheet(20_000);
        const { body } = renderEigensheetsPreviewBody(doc, new Map([['chart.png', IMAGE_URL]]));
        expect(body).toContain('Grid');
        expect(body).not.toContain('<img');
        doc.destroy();
    });

    // A sheet with nothing but an image takes the blank-grid branch, which renders its own overlay.
    function seedImageOnlySheet(x: number): Y.Doc {
        const doc = new Y.Doc();
        seedSheetsDoc(doc, [{ records: { image: imageAt(x) } }], []);
        return doc;
    }

    test('an image-only sheet clips its overlay to the budget window as well', () => {
        const far = seedImageOnlySheet(20_000);
        expect(renderEigensheetsPreviewBody(far, new Map([['chart.png', IMAGE_URL]])).body).not.toContain('<img');
        far.destroy();

        const origin = seedImageOnlySheet(0);
        expect(renderEigensheetsPreviewBody(origin, new Map([['chart.png', IMAGE_URL]])).body).toContain(
            `src="${IMAGE_URL}"`,
        );
        origin.destroy();
    });

    // The budget counts shown columns, so its box spans 50 of them. With B to K hidden, an image 4,500 px from A1 sits over
    // the 46th shown column, beside a one-cell sheet or over one that renders.
    test.each([
        ['beside a one-cell sheet', [0]],
        ['over a rendered column', [0, 59]],
    ])('the budget box skips hidden columns: an image %s is drawn', (_, columns) => {
        const read = bookOf({
            cells: Object.fromEntries(columns.map((c) => [`${columnIndexToLabel(c)}1`, 'Grid'])),
            columns: [[[1, 10], { hidden: 1 }]],
            records: {
                image: { img_1: { index: 'a0', mediaName: 'chart.png', x: 4500, y: 0, width: 50, height: 20 } },
            },
        });
        const { html } = renderSheetsPreviewHtml(read, new Map([['chart.png', IMAGE_URL]]));
        expect(html).toContain(`src="${IMAGE_URL}"`);
    });

    test('a name the main thread could not resolve renders no img at all', () => {
        const doc = seedImageSheet();
        const { body } = renderEigensheetsPreviewBody(doc, NO_MEDIA);
        expect(body).toContain('Grid');
        expect(body).not.toContain('<img');
        doc.destroy();
    });
});

// A chart draws from the values the read computes, a formula cell's included.
describe('eigensheets preview (charts)', () => {
    test("the chart reaches the body as SVG with its cells' labels and values", () => {
        const ref = (row: [number, number], column: [number, number]) => ({ sheetId: 'data', row, column });
        const sheet: SheetSpec = {
            id: 'data',
            name: 'Data',
            cells: { A1: 'Team', B1: 'Points', A2: 'Ajax', B2: 42, A3: 'PSV', B3: '=B2*2' },
            records: {
                chart: {
                    c1: {
                        index: 'a0',
                        x: 200,
                        y: 0,
                        width: 400,
                        height: 300,
                        ...newChartSpecParts({
                            ...sampleChartSpec({ type: 'column', orientation: 'vertical' }),
                            title: { text: 'Scores' },
                            series: { 's-1': { ...DEFAULT_CHART_SERIES_STYLE, color: '#2a78d6' } },
                            data: {
                                source: 'range',
                                categories: ref([1, 2], [0, 0]),
                                series: [
                                    {
                                        id: 's-1',
                                        name: ref([0, 0], [1, 1]),
                                        values: ref([1, 2], [1, 1]),
                                    },
                                ],
                            },
                        }),
                    },
                },
            },
        };
        const doc = new Y.Doc();
        seedSheetsDoc(doc, [sheet], []);
        const { body } = renderEigensheetsPreviewBody(doc, NO_MEDIA);
        const svg = body.slice(body.indexOf('<svg'), body.indexOf('</svg>'));
        expect(body).toContain('left:200px;top:0px;width:400px;height:300px');
        for (const label of ['>Scores<', '>Ajax<', '>PSV<', '>Points<']) expect(svg).toContain(label);
        // PSV's formula is computed by the read, so the axis reaches its 84.
        expect(svg).toContain('>80<');
        doc.destroy();
    });

    // The truncated notice follows the overlay's box in the flow, so the box reaches the lowest chart, cut at
    // the budget window, whose edge clips a chart that crosses it.
    // A record's id names it in the whole book, so each sheet's chart has its own.
    const chartBelow = (y: number, id = 'c1'): SheetSpec => ({
        cells: { A1: 'Grid' },
        records: {
            chart: {
                [id]: {
                    index: 'a0',
                    x: 0,
                    y,
                    width: 400,
                    height: 300,
                    ...newChartSpecParts(sampleChartSpec({ type: 'column', orientation: 'vertical' })),
                },
            },
        },
    });

    test('the overlay box is as tall as the chart below the table, so the truncated notice starts under it', () => {
        const { html, truncated } = renderSheetsPreviewHtml(bookOf(chartBelow(40), chartBelow(40, 'c2')), NO_MEDIA);
        expect(truncated).toBe(true);
        expect(html).toContain('position:relative;width:400px;min-height:340px;overflow:hidden');
    });

    test('a chart crossing the budget window is clipped at its edge', () => {
        const bottom = PREVIEW_SHEET_BUDGET.maxRows * SHEET_DEFAULT_ROW_HEIGHT;
        const { html } = renderSheetsPreviewHtml(bookOf(chartBelow(bottom - 100)), NO_MEDIA);
        expect(html).toContain(`min-height:${bottom}px;overflow:hidden`);
    });

    // The floating cap counts charts, not bytes, so a forged preview of full charts ends at the byte guard's notice.
    test('a preview of as many full charts as the cap holds is the truncated notice, not a failure', () => {
        // 200 line charts of 500 points draw about 10 MB of SVG, past the byte guard's 8 MB.
        const points = 500;
        const charts: Record<string, ChartRecord> = {};
        const orders = generateNKeysBetween(null, null, MAX_PREVIEW_FLOATING);
        for (let i = 0; i < MAX_PREVIEW_FLOATING; i++) {
            const spec = sampleChartSpec({ type: 'line', orientation: 'vertical' });
            charts[`c${i}`] = {
                index: orders[i],
                x: 0,
                y: 0,
                width: 200,
                height: 100,
                ...newChartSpecParts({
                    ...spec,
                    data: {
                        source: 'range',
                        categories: null,
                        series: [
                            {
                                id: 's-1',
                                name: 'n',
                                values: { sheetId: 'full', row: [0, points - 1], column: [0, 0] },
                            },
                        ],
                    },
                }),
            };
        }
        const cells = Object.fromEntries(Array.from({ length: points }, (_, r) => [`A${r + 1}`, r]));
        const doc = sheetsDocOf([{ id: 'full', name: 'Full', cells, records: { chart: charts } }]);
        const { body, warnings } = renderEigensheetsPreviewBody(doc, new Map());
        expect(body).toBe(renderPreviewTruncatedMarker());
        expect(warnings).toEqual([expect.objectContaining({ code: 'byte-guard-truncated' })]);
    });
});

describe('eigensheets preview (heavy fixture)', () => {
    let ctx: TestContext;

    beforeAll(async () => {
        ctx = await getTestContext();
    });

    // Slow: the transform child computes a 13k-cell book with its rules, several seconds on its own.
    test.skipIf(!runSlow)('bounds the first-sheet render to the preview budget with a truncated marker', async () => {
        const root = await driveGet<DrivePath>(ctx.alice.user.sessionToken, ctx.alice.user.id, 'default', 'root');
        const sheetsPath = await drivePost<DrivePath>(
            ctx.alice.user.sessionToken,
            ctx.alice.user.id,
            'default',
            `folder/${root.id}/create/sheets`,
            { fileName: 'heavy-preview' },
        );
        const home = await getHome(ctx.alice.user.id);
        const collab = await home.drive.getCollabDocument('default', sheetsPath.id);
        // 240 rows by 55 columns passes the 200-row and 50-column budget on both axes, and its window holds 10k cells.
        seedSheetsDoc(collab.doc, buildHeavySheets(240, 55), buildHeavyOps(4, 25, 240, 55));

        const res = await authedRequest(
            ctx.alice.user.sessionToken,
            `/drive/${ctx.alice.user.id}/default/file/${sheetsPath.id}/text-preview`,
        );
        expect(res.status).toBe(200);
        const preview = (await res.json()) as TextPreview;
        expect(preview.mode).toBe('eigensheets');

        // Budget contract: at most 200 rows × 50 columns / 10k cells from the top-left,
        // valid HTML, marker appended.
        const { body } = preview;
        expect(body).not.toContain(HEAVY_FAR_CORNER);
        expect(body).toContain('Preview truncated');
        expect(body.match(/<tr/g)?.length ?? 0).toBeLessThanOrEqual(200);
        expect(body.match(/<col /g)?.length ?? 0).toBeLessThanOrEqual(50);
        expect(body.match(/<td/g)?.length ?? 0).toBeLessThanOrEqual(10_000);
        // First-row content still renders from the top-left of the used range.
        expect(body).toContain('>HA</td>');
    });
});

// A document declares merges and conditional-format ranges; the preview renders a
// 200 × 50 window. The work and the emitted markup must follow the window, not the
// declaration — one legal merge or CF range covers millions of cells.
describe('eigensheets preview (declared spans beyond the window)', () => {
    test('a merge reaching past the window clips its emitted span', () => {
        const read = bookOf({ cells: { A1: 'merged' }, merges: [`A1:${columnIndexToLabel(999)}5000`] });

        const { html, truncated } = renderSheetsPreviewHtml(read, NO_MEDIA);
        expect(truncated).toBe(true);
        expect(html).toContain(`colspan="${PREVIEW_SHEET_BUDGET.maxCols}"`);
        expect(html).toContain(`rowspan="${PREVIEW_SHEET_BUDGET.maxRows}"`);
    });

    // A rule's formula is asked once per rendered cell, never once per cell its range declares.
    const asksOf = (book: EngineBook): { asked: () => number; stop: () => void } => {
        const compile = book.ask;
        let asked = 0;
        const spy = spyOn(book, 'ask').mockImplementation((sheet, key) => {
            const ask = compile(sheet, key);
            return (r, c) => {
                asked += 1;
                return ask(r, c);
            };
        });
        return { asked: () => asked, stop: () => spy.mockRestore() };
    };

    const ruleOver = (rect: [number, number, number, number], formula: string): SheetSpec['records'] => ({
        conditionalFormat: {
            f1: {
                type: 'default',
                ranges: [rect],
                order: 'a0',
                format: { cellColor: '#d1f0d1' },
                conditionName: 'formula',
                conditionValue: [formula],
            },
        },
    });

    test('a formula rule reaching past the window is evaluated only in the window', () => {
        const book = bookOf({ cells: { A1: 5 }, records: ruleOver([0, 0, 100_000, 0], '=RC>1') });
        const asks = asksOf(book);
        const { html } = renderSheetsPreviewHtml(book, NO_MEDIA);
        asks.stop();

        expect(asks.asked()).toBe(1); // one rendered cell, one evaluation
        expect(html).toContain('background:#d1f0d1');
    });

    test('a formula rule starting above the window reads the row of each cell it lights', () => {
        // Content starts at row 2, the rule's range at row 0. The key's relative reference reads the cell's own row,
        // so A3 evaluates =A3>1 wherever the window's clip starts.
        const { html } = renderSheetsPreviewHtml(
            bookOf({ cells: { A3: 5 }, records: ruleOver([0, 0, 10, 0], '=RC>1') }),
            NO_MEDIA,
        );
        expect(html).toContain('background:#d1f0d1');
    });

    test('a formula rule anchored far above the window evaluates only the rendered cell', () => {
        const book = bookOf({ cells: { A100001: 5 }, records: ruleOver([0, 0, 10_000_000, 0], '=RC>1') });
        const asks = asksOf(book);
        const { html } = renderSheetsPreviewHtml(book, NO_MEDIA);
        asks.stop();

        expect(asks.asked()).toBe(1);
        expect(html).toContain('background:#d1f0d1');
    });

    test('a formula rule whose first range lies past the window lights the cells of its other range', () => {
        const records: SheetSpec['records'] = {
            conditionalFormat: {
                f1: {
                    type: 'default',
                    ranges: [
                        [299, 0, 310, 0],
                        [0, 0, 2, 0],
                    ],
                    order: 'a0',
                    format: { cellColor: '#d1f0d1' },
                    conditionName: 'formula',
                    conditionValue: ['=RC>1'],
                },
            },
        };
        const { html } = renderSheetsPreviewHtml(bookOf({ cells: { A1: 5 }, records }), NO_MEDIA);
        expect(html).toContain('background:#d1f0d1');
    });
});

describe('eigensheets export and preview (hidden sheets)', () => {
    // The tabs a reader sees are the sheets an export prints, as Excel prints them.
    test('a hidden sheet renders in neither the export nor the preview', () => {
        const sheets = bookOf(
            { cells: { A1: 'secret' }, fields: { hide: 1 } },
            { cells: { A1: 'shown' } },
            { cells: { A1: 'unseen' }, fields: { hide: 1 } },
        );
        const { html } = renderSheetsHtml(sheets, NO_MEDIA, 'screen');
        expect(html).toContain('shown');
        expect(html).not.toContain('secret');
        expect(html).not.toContain('unseen');
        const preview = renderSheetsPreviewHtml(sheets, NO_MEDIA);
        expect(preview.html).toContain('shown');
        expect(preview.html).not.toContain('secret');
        expect(preview.truncated).toBe(false);
    });
});

// Recorded from the deterministic golden fixture. Regenerate (and justify) only on
// an intentional renderer or preview-budget change. Last move: the read computes the formulas the fixture stores
// uncomputed (2026-11-30).
const GOLDEN_BODY_SHA256 = 'c76d628243aa3310f2b463269ecefc9502acbaca47e03ea4daf128e8177a1ff0';
