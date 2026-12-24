import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { getFontFamily } from '@workspace/lib/constants/fonts';
import { escapeHtml } from '@workspace/lib/html';
import { SHEET_DEFAULT_COL_WIDTH, SHEET_DEFAULT_FONT_SIZE, SHEET_DEFAULT_ROW_HEIGHT } from '@workspace/lib/sheets';
import type { CellAttrs, ConditionalFormatRecord, ImageRecord, Scalar, SheetContent } from '@workspace/lib/sheets/ops';
import { generateNKeysBetween } from '@workspace/lib/vector';
import { FORMAT_COLORS } from '../../../../../packages/sheet/src/test/format-colors';
import { FONT_STACK_SANS } from '../../lib/document/font-stacks';
import type { ExportMedia, HtmlExportMode } from '../../lib/document/transform/protocol';
import { sanitizeExportHtml } from '../../lib/export/sanitize';
import { renderSheetsHtml, renderSheetsPreviewHtml, sheetsHtmlDocument } from '../../lib/export/sheets/render';
import { renderEigensheetsExport } from '../../lib/export/sheets/transform';
import { embeddedSliceFiles } from '../fixtures/font-slices';
import { buildGoldenSheets } from '../fixtures/heavy-sheets';
import { cellAt, importedSheets, lookAt } from '../fixtures/imported-sheets';
import type { SheetSpec } from '../fixtures/sheets-book';
import { bookOf, sheetsDocOf } from '../fixtures/sheets-book';
import { rowsXml, xlsxFixture } from '../fixtures/xlsx';
import { NO_MEDIA } from '../setup';

type Unordered<R> = R extends unknown ? Omit<R, 'order'> : never;

// A sheet's conditional formats from a list, first to last, each with the next order key.
function rulesOf(...rules: Unordered<ConditionalFormatRecord>[]): SheetContent['records'] {
    const orders = generateNKeysBetween(null, null, rules.length);
    return {
        conditionalFormat: Object.fromEntries(
            rules.map((rule, i): [string, ConditionalFormatRecord] => [`f${i + 1}`, { ...rule, order: orders[i] }]),
        ),
    };
}

// A sheet's images by id, stacked in the order given.
function imagesOf(...images: (Omit<ImageRecord, 'index'> & { id: string })[]): SheetContent['records'] {
    return {
        image: Object.fromEntries(images.map(({ id, ...image }, i) => [id, { ...image, index: `a${i}` }])),
    };
}

// One cell at A1, with a look of its own.
function one(value: Scalar, look: CellAttrs = {}): SheetSpec {
    return { cells: { A1: value }, looks: [['A1', look]] };
}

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

const document = (book: ReturnType<typeof bookOf>, mode: HtmlExportMode = 'screen') =>
    sheetsHtmlDocument({ title: 'T', book, mediaUrls: NO_MEDIA, mode, lost: () => {} });

// A face is up to 0.6 MB of base64, so a workbook embeds only the families it draws in: Inter, in which the table
// draws, and each bundled family a cell or a chart names. A missing one would print in a system font.
describe('Sheets HTML export — fonts', () => {
    const embedded = (read: ReturnType<typeof bookOf>, mode: HtmlExportMode = 'pdf') => [
        ...new Set([...document(read, mode).matchAll(/font-family: "([^"]+)";\s*src:/g)].map((m) => m[1])),
    ];

    test.each(['screen', 'pdf'] as const)('the golden workbook in %s embeds Inter alone', (mode) => {
        expect(embedded(bookOf(...buildGoldenSheets()), mode)).toEqual(['Inter']);
    });

    test('the golden workbook embeds only the Inter slices its text touches', () => {
        expect(embeddedSliceFiles(document(bookOf(...buildGoldenSheets()), 'pdf'))).toEqual([
            'inter/Inter-Variable.latin.woff2',
            'inter/Inter-Variable-Italic.latin.woff2',
        ]);
    });

    test('a cell in Source Serif 4, by name or by registry index, embeds it', () => {
        for (const ff of ['Source Serif 4', 1])
            expect(embedded(bookOf(one('Serif', { ff })))).toEqual(['Inter', 'Source Serif 4']);
    });

    test("a chart's font embeds its family", () => {
        const chart = {
            index: 'a0',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            ...newChartSpecParts(sampleChartSpec('column', 'Excalifont')),
        };
        expect(embedded(bookOf({ records: { chart: { c1: chart } } }))).toEqual(['Inter', 'Excalifont']);
    });

    // A reader may lack Georgia, so the cell's stack names the bundled font it maps to next.
    test('a cell in a font Eigen does not bundle embeds the bundled font of its category', () => {
        expect(embedded(bookOf(one('Serif', { ff: 'Georgia' })))).toEqual(['Inter', 'Source Serif 4']);
        expect(embedded(bookOf(one('Odd', { ff: 'Bell MT' })))).toEqual(['Inter']);
    });
});

describe('Sheets HTML export — class-based styles', () => {
    test('emits zero inline style attributes; every style is a document class', () => {
        const read = bookOf({
            cells: {
                A1: { v: 'styled', link: { type: 'webpage', address: 'https://example.com' } },
                B1: 'rotated',
                A2: 10,
                B2: 20,
            },
            looks: [
                ['A1', { ff: 'Georgia', fc: '#ff0000', bg: '#0000ff', bl: 1 }],
                ['B1', { rt: 45 }],
            ],
            records: rulesOf({ type: 'dataBar', ranges: [[1, 0, 1, 1]], color: '#638ec6' }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.html).not.toContain('style="');
        // The moved base td style lives in the stylesheet exactly once.
        expect(out.css).toContain('td{overflow:hidden;white-space:nowrap;padding:1px 2px;vertical-align:bottom}');
    });

    test('identical cell styles dedupe into one class referenced by every cell', () => {
        const read = bookOf({
            cells: { A1: 'a', B1: 'b', A2: 'c' },
            looks: [
                ['A1:B1', { fc: '#ff0000' }],
                ['A2', { fc: '#00ff00' }],
            ],
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        const red = classesFor(out, 'color:#ff0000');
        const green = classesFor(out, 'color:#00ff00');
        expect(red.length).toBe(1);
        expect(green.length).toBe(1);
        expect(red[0]).not.toBe(green[0]);
        expect(useCount(out, red[0])).toBe(2);
        expect(useCount(out, green[0])).toBe(1);
    });

    test('a cell with no styling of its own gets no class attribute', () => {
        // B1 is inside the grid bounds but empty; with grid lines off it has no declarations of its own.
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'a', C1: 'b' }, fields: { grid: 0 } }), NO_MEDIA, 'screen');
        expect(out.html).toContain('<td></td>');
    });

    test('grid borders intern as a shared class when the grid shows', () => {
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'a', B1: 'b' } }), NO_MEDIA, 'screen');
        const grid = classesFor(out, 'border:1px solid #d4d4d4');
        expect(grid.length).toBe(1);
        expect(useCount(out, grid[0])).toBe(2);
    });

    test('row heights and column widths intern through the same registry', () => {
        // Two columns (120 + default) so the table's total width can't collide with the col width snippet.
        const read = bookOf({
            cells: { A1: 'a', B2: 'b' },
            rows: [[[0, 1], { size: 30 }]],
            columns: [[[0, 0], { size: 120 }]],
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        const height = classesFor(out, 'height:30px');
        expect(height.length).toBe(1);
        expect(out.html.match(new RegExp(`<tr class="${height[0]}">`, 'g'))?.length).toBe(2);
        const width = classesFor(out, 'width:120px');
        expect(width.length).toBe(1);
        expect(out.html).toContain(`<col class="${width[0]}">`);
    });

    test('hidden rows and columns are left out of the table and its size', () => {
        const read = bookOf({
            cells: { A1: 'shown', B2: 'hidden row', C3: 'hidden column' },
            rows: [[[1, 1], { hidden: 1 }]],
            columns: [[[2, 2], { hidden: 1 }]],
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.html).toContain('>shown<');
        expect(out.html).not.toContain('hidden row');
        expect(out.html).not.toContain('hidden column');
        expect(out.size).toEqual({ width: 2 * SHEET_DEFAULT_COL_WIDTH, height: 2 * SHEET_DEFAULT_ROW_HEIGHT });
    });

    test('the table style interns with real quotes around the body font stack', () => {
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'x' } }), NO_MEDIA, 'screen');
        const table = classesFor(out, 'border-collapse:collapse');
        expect(table.length).toBe(1);
        expect(out.css).toContain(`font-family:${FONT_STACK_SANS};`);
        expect(out.css).not.toContain('&quot;');
    });

    test('the inline table style carries the body font stack, whose quotes fit in the attribute', () => {
        const { html } = renderSheetsPreviewHtml(bookOf({ cells: { A1: 'x' } }), NO_MEDIA);
        expect(html).toContain(`font-family:${FONT_STACK_SANS};`);
    });

    // An unsized cell draws at the grid's default, in pt as the grid draws it.
    test('the table sets the grid default font size', () => {
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'x' } }), NO_MEDIA, 'screen');
        const table = classesFor(out, 'border-collapse:collapse');
        expect(classesFor(out, `font-size:${SHEET_DEFAULT_FONT_SIZE}pt;`)).toEqual(table);
    });

    // The editor and the xlsx export read a size the same way: held to 1 to 409 points.
    test('a font size is read as the editor reads it, and one that is not finite draws at the default', () => {
        const cellSize = (fs: number) => {
            const out = renderSheetsHtml(bookOf(one('x', { fs })), NO_MEDIA, 'screen');
            return out.css.match(/\.s\d+\{font-size:([^;}]+)/)?.[1];
        };
        expect(cellSize(1e9)).toBe('409pt');
        expect(cellSize(-3)).toBe('1pt');
        expect(cellSize(Number.POSITIVE_INFINITY)).toBe(`${SHEET_DEFAULT_FONT_SIZE}pt`);
        expect(cellSize(Number.NaN)).toBe(`${SHEET_DEFAULT_FONT_SIZE}pt`);
        expect(cellSize(14)).toBe('14pt');
    });

    test('non-last sheets carry the page-break class next to .sheet', () => {
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'one' } }, { cells: { A1: 'two' } }), NO_MEDIA, 'screen');
        const brk = classesFor(out, 'page-break-after:always');
        expect(brk.length).toBe(1);
        expect(out.html).toContain(`<div class="sheet ${brk[0]}">`);
        // The last sheet has no break.
        expect(out.html).toContain('<div class="sheet">');
    });

    test('a sheet of only an image ends its page too', () => {
        const read = bookOf(
            { records: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 10, height: 10 }) },
            { cells: { A1: 'two' } },
        );
        const media = new Map([['chart.png', 'data:image/png;base64,AA==']]);
        const out = renderSheetsHtml(read, media, 'screen');
        const brk = classesFor(out, 'page-break-after:always');
        expect(out.html.startsWith(`<div class="sheet ${brk[0]}">`)).toBe(true);
    });

    test('the export document embeds the class rules in a body style element', () => {
        const doc = document(bookOf({ cells: { A1: 'x' } }));
        // The generated rules survive sanitization into the final document.
        expect(doc).toContain('border:1px solid #d4d4d4');
        expect(doc).toMatch(/<style>[^<]*td\{overflow:hidden/);
        expect(doc).toMatch(/class="s\d+"/);
    });

    test('a hostile url() in a cell background is stripped from the document CSS', () => {
        const doc = document(bookOf(one('x', { bg: 'url(http://evil.test/ssrf)' })));
        expect(doc).not.toMatch(/url\(\s*['"]?https?:/i);
    });

    // Firefox fetches the @import of a data: SVG it loads as a mask, from the HTML download and the drive hero.
    test('a data: SVG mask in a cell background is stripped from the document and the preview', () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(http://evil.test/i);</style></svg>';
        const bg = `red;mask:url(data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}#m)`;
        const read = bookOf(one('x', { bg }));
        const preview = sanitizeExportHtml(renderSheetsPreviewHtml(read, NO_MEDIA).html, { allowedRefs: new Set() });
        for (const html of [document(read), preview]) {
            expect(html).not.toContain('mask:');
        }
    });

    // Every value below is a string a collaborator (or a crafted xlsx) can set. In a style attribute they were inert;
    // in stylesheet text `</style>` ends the element and whatever follows is live markup — DOMPurify keeps an
    // <svg><image href>, and a browser opening the HTML download fetches it. Assert on the assembled, sanitized
    // document: the pre-sanitize strings can't show whether the breakout survived.
    const BREAKOUT = '1px}</style><svg><image href=http://169.254.169.254/latest/meta-data/></svg><style>.z{a:b';

    // The document keeps exactly two style elements — the embedded fonts and the class rules. A third means the value
    // closed the element and opened its own.
    function expectNoBreakout(doc: string): void {
        expect(doc).not.toMatch(/<svg/i);
        expect(doc).not.toMatch(/<image/i);
        expect(doc).not.toMatch(/url\(\s*['"]?https?:/i);
        expect(doc).not.toMatch(/@import/i);
        expect(doc.match(/<style>/g)?.length).toBe(2);
    }

    test('a hostile cell look cannot terminate the style element', () => {
        for (const look of [{ bg: BREAKOUT }, { ff: BREAKOUT }, { fc: BREAKOUT }]) {
            expectNoBreakout(document(bookOf(one('x', look))));
        }
    });

    test('a backslash or comment opener cannot swallow the rules that follow', () => {
        // `font-family:"Foo\"` escapes its own closing quote, and `red/*` opens a comment: in one shared stylesheet
        // either would eat every later rule, so one odd cell would strip the styling off the rest of the workbook.
        for (const bad of ['Foo\\', 'Foo/*']) {
            const read = bookOf({
                cells: { A1: 'a', B1: 'b' },
                looks: [
                    ['A1', { ff: bad }],
                    ['B1', { bg: '#654321' }],
                ],
            });
            const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
            expect(out.css).not.toContain('\\');
            expect(out.css).not.toContain('/*');
            // The later cell's rule is still its own reachable rule.
            expect(classesFor(out, 'background:#654321').length).toBe(1);
        }
    });
});

describe('Sheets HTML export — preview stays inline', () => {
    test('preview emits inline styles and no generated classes', () => {
        const { html } = renderSheetsPreviewHtml(bookOf(one('p', { fc: '#ff0000', ff: 'Georgia' })), NO_MEDIA);
        expect(html).toContain('style="');
        expect(html).toContain('color:#ff0000');
        // Attribute context keeps the encoded font-family quotes.
        expect(html).toContain(`font-family:${escapeHtml(getFontFamily('Georgia'))}`);
        expect(html).not.toMatch(/class="s\d/);
    });
});

describe('Sheets HTML export — wrap text', () => {
    test('a wrapped number renders on one line and clips like an unwrapped one', () => {
        const read = bookOf({
            cells: { A1: 28254.75, B1: 45000 },
            looks: [
                ['A1:B1', { tb: '2' }],
                ['B1', { fa: 'yyyy-MM-dd' }],
            ],
        });
        const { html } = renderSheetsPreviewHtml(read, NO_MEDIA);
        expect(html).toContain('>2023-03-15<');
        expect(html).not.toContain('pre-wrap');
    });

    test('wrapped text still wraps', () => {
        const { html } = renderSheetsPreviewHtml(bookOf(one('abc defgh ij', { tb: '2' })), NO_MEDIA);
        expect(html).toContain('white-space:pre-wrap');
    });

    // A table row grows to fit its content, so a cell of 6,000 lines would print 3,000 pages.
    test('a cell whose text can pass its rows is clipped to them, as the editor clips it, so its text grows no row', () => {
        const read = bookOf({
            cells: { A1: 'one\ntwo\nthree', A2: 'merged', A4: 'turned', A5: 'stacked' },
            looks: [
                ['A1', { tb: '2' }],
                ['A2', { fs: 36 }],
                ['A4', { rt: 45 }],
                ['A5', { rt: 'vertical' }],
            ],
            rows: [[[2, 2], { size: 30 }]],
            merges: ['A2:A3'],
        });
        // The clip is as tall as the rows less their gridline, and the text inside it is placed absolutely.
        const { html } = renderSheetsPreviewHtml(read, NO_MEDIA);
        expect(html).toMatch(
            /height:19px;margin:-1px 0"><div style="position:absolute;[^"]*">one\ntwo\nthree<\/div><\/div>/,
        );
        expect(html).toMatch(/height:49px;margin:-1px 0"><div style="position:absolute;[^"]*">merged<\/div><\/div>/);
        expect(html).toMatch(/margin:-1px 0"><div style="position:absolute;[^"]*"><span [^>]*>stacked<\/span><\/div>/);
        // A turned span is placed absolutely and grows no row, and a clip would cut it off.
        expect(html).toMatch(/<td [^>]*><span style="position:absolute;[^"]*rotate\(-45deg\)">turned<\/span><\/td>/);
    });

    // A clip doubles what a cell costs WeasyPrint, so most cells, one short line each, have none.
    test('a line that fits its rows is no clip, and only a clipped cell sets its line-height to 0', () => {
        const read = bookOf({
            cells: { A1: 'plain', A2: 'eleven', A3: 'twelve', A4: 'tall row' },
            looks: [
                ['A2', { fs: 11, vt: 1 }],
                ['A3', { fs: 12 }],
                ['A4', { fs: 24 }],
            ],
            rows: [[[3, 3], { size: 40 }]],
        });
        const { html } = renderSheetsPreviewHtml(read, NO_MEDIA);
        expect(html).toMatch(/<td style="[^"]*">plain<\/td>/);
        expect(html).toMatch(/<td style="[^"]*vertical-align:top[^"]*">eleven<\/td>/);
        expect(html).toMatch(/<td style="[^"]*">tall row<\/td>/);
        expect(html).toMatch(/<td style="[^"]*line-height:0[^"]*"><div style="[^"]*"><div style="[^"]*">twelve<\/div>/);
        expect(html.match(/line-height:0/g)).toHaveLength(1);
        expect(html).not.toContain('vertical-align:middle');
    });

    test('a cell without a vertical alignment sits at the bottom, and one named middle keeps it', () => {
        const read = bookOf({ cells: { A1: 'plain', A2: 'middle' }, looks: [['A2', { vt: 0 }]] });
        const { html } = renderSheetsPreviewHtml(read, NO_MEDIA);
        expect(html).toMatch(/<td style="[^"]*vertical-align:bottom[^"]*">plain<\/td>/);
        expect(html).toMatch(/<td style="[^"]*vertical-align:middle[^"]*">middle<\/td>/);
    });

    // The canvas shows the top of text taller than its cell; a wrapped text's height is unknown here.
    test('one line taller than its rows shows its top, whatever its alignment', () => {
        const read = bookOf({
            cells: { A1: 'tall', A2: 'tall middle', A3: 'wrapped' },
            looks: [
                ['A1', { fs: 24 }],
                ['A2', { fs: 24, vt: 0 }],
                ['A3', { tb: '2' }],
            ],
        });
        const { html } = renderSheetsPreviewHtml(read, NO_MEDIA);
        for (const text of ['tall', 'tall middle']) {
            expect(html).toMatch(new RegExp(`<div style="[^"]*top:2px;margin-top:-0.17em">${text}</div>`));
        }
        expect(html).toMatch(/<div style="[^"]*bottom:2px">wrapped<\/div>/);
    });

    // An empty cell has nothing to clip, however tall its font.
    test('a styled empty cell in a short row is no clip', () => {
        const { html } = renderSheetsPreviewHtml(
            bookOf({ cells: { B1: 'x' }, looks: [['A1', { fs: 36, bg: '#eeeeee' }]] }),
            NO_MEDIA,
        );
        expect(html).toContain('font-size:36pt');
        expect(html).not.toContain('line-height:0');
    });
});

describe('Sheets HTML export — conditional formatting', () => {
    test('sheet with no CF rules renders no position overlays', () => {
        const out = renderSheetsHtml(bookOf({ cells: { A1: 'Hello', B1: 42 } }), NO_MEDIA, 'screen');
        expect(out.html).toContain('Hello');
        expect(out.html).toContain('42');
        // No conditional formatting → no CF-injected dataBar layers.
        expect(out.css).not.toContain('z-index');
    });

    test('greaterThan rule applies cellColor as background on matching cells', () => {
        const read = bookOf({
            cells: { A1: 5, B1: 50 },
            records: rulesOf({
                type: 'default',
                ranges: [[0, 0, 0, 1]],
                look: { fc: '#ffffff', bg: '#ff8888' },
                conditionName: 'greaterThan',
                conditionValue: [10],
            }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        // Second cell (value 50, > 10) gets the CF colors.
        const cls = classesFor(out, 'background:#ff8888');
        expect(cls.length).toBe(1);
        expect(out.css).toContain('color:#ffffff');
        expect(useCount(out, cls[0])).toBe(1);
    });

    test("a rule's bold, italic, underline and strikethrough style its cells over their own look", () => {
        const read = bookOf({
            cells: { A1: 5, B1: 50 },
            looks: [['A1:B1', { it: 1 }]],
            records: rulesOf({
                type: 'default',
                ranges: [[0, 0, 0, 1]],
                look: { bl: 1, un: 1, cl: 1 },
                conditionName: 'greaterThan',
                conditionValue: [10],
            }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        const styled = classesFor(out, 'font-weight:bold;font-style:italic');
        expect(styled.length).toBe(1);
        expect(out.css).toContain('text-decoration:underline line-through');
        expect(useCount(out, styled[0])).toBe(1);
    });

    test('dataBar rule renders an absolutely-positioned bar div', () => {
        const read = bookOf({
            cells: { A1: 10, A2: 20, A3: 30 },
            records: rulesOf({ type: 'dataBar', ranges: [[0, 0, 2, 0]], color: '#638ec6' }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        // Bar divs are positioned absolutely inside position:relative <td>s; each width is proportional to the value,
        // so the three bars produce three distinct classes.
        expect(classesFor(out, 'z-index:0').length).toBe(3);
        expect(classesFor(out, 'position:relative').length).toBeGreaterThan(0);
        expect(out.css).toContain('#638ec6');
        // Display text wrapped in a span with z-index above the bar.
        const zSpan = classesFor(out, 'z-index:1');
        expect(zSpan.length).toBe(1);
        expect(out.html).toContain(`<span class="${zSpan[0]}">10</span>`);
    });

    test('colorGradation 2-color rule paints min/max cells with the configured stops', () => {
        const read = bookOf({
            cells: { A1: 1, A2: 10 },
            records: rulesOf({
                type: 'colorGradation',
                ranges: [[0, 0, 1, 0]],
                stops: [
                    { color: '#ff0000', at: 'min' },
                    { color: '#00ff00', at: 'max' },
                ],
            }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).toContain('background:#ff0000');
        expect(out.css).toContain('background:#00ff00');
    });

    test('colorGradation update on existing computeMap entry keeps the gradient color', () => {
        // Two overlapping rules: greaterThan seeds the entry, then colorGradation must overwrite it with its lowest stop.
        const read = bookOf({
            cells: { A1: 1 },
            records: rulesOf(
                {
                    type: 'default',
                    ranges: [[0, 0, 0, 0]],
                    look: { bg: '#888888' },
                    conditionName: 'greaterThan',
                    conditionValue: [0],
                },
                {
                    type: 'colorGradation',
                    ranges: [[0, 0, 0, 0]],
                    stops: [
                        { color: '#0000ff', at: 'min' },
                        { color: '#00ff00', at: 'max' },
                    ],
                },
            ),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).toContain('background:#0000ff');
        expect(out.css).not.toContain('background:#888888');
    });

    test('dataBar with mixed positive/negative values uses red for the negative bar', () => {
        const read = bookOf({
            cells: { A1: -5, A2: 10 },
            records: rulesOf({ type: 'dataBar', ranges: [[0, 0, 1, 0]], color: '#638ec6' }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        // The negative bar is always red, as the canvas paints it; the positive one keeps the configured color.
        expect(out.css).toContain('#ff0000');
        expect(out.css).toContain('#638ec6');
    });

    test('formula rule with relative refs fires per-cell, each reading from its own cell', () => {
        // 2x2 grid; the key `=RC>10`, typed `A1>10` at A1, reads each target cell itself. Cells (0,1) and (1,0) hold
        // values > 10 so the rule fires; (0,0) and (1,1) do not.
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 5, B1: 50, A2: 25, B2: 3 },
                records: rulesOf({
                    type: 'default',
                    ranges: [[0, 0, 1, 1]],
                    look: { fc: '#ffffff', bg: '#00aa00' },
                    conditionName: 'formula',
                    conditionValue: ['=RC>10'],
                }),
            }),
            NO_MEDIA,
            'screen',
        );
        // Two cells fire — both share one interned class, referenced twice.
        const cls = classesFor(out, 'background:#00aa00');
        expect(cls.length).toBe(1);
        expect(useCount(out, cls[0])).toBe(2);
        expect(out.css).toContain('color:#ffffff');
    });

    test('a color scale reads its limits from the cells they name, and goes undrawn while one holds text', () => {
        const drawn = (high: Scalar) =>
            renderSheetsHtml(
                bookOf(
                    {
                        cells: { A1: 10, A2: 15, A3: 20 },
                        records: rulesOf({
                            type: 'colorGradation',
                            ranges: [[0, 0, 2, 0]],
                            stops: [
                                { color: '#000000', at: { number: '=[s2]!R1C1' } },
                                { color: '#ffffff', at: { number: '=[s2]!R2C1' } },
                            ],
                        }),
                    },
                    { cells: { A1: 10, A2: high } },
                ),
                NO_MEDIA,
                'screen',
            ).css;
        for (const color of ['#000000', 'rgb(128, 128, 128)', '#ffffff'])
            expect(drawn(20)).toContain(`background:${color}`);
        expect(drawn('soon')).not.toContain('background:#000000');
    });

    test('formula rule with absolute refs uses the anchor value for every target cell', () => {
        // `$A$1>10`: A1 is fixed, so all four cells evaluate the same condition (A1=15 > 10).
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 15, B1: 1, A2: 1, B2: 1 },
                records: rulesOf({
                    type: 'default',
                    ranges: [[0, 0, 1, 1]],
                    look: { fc: '#000000', bg: '#ffaa00' },
                    conditionName: 'formula',
                    conditionValue: ['=R1C1>10'],
                }),
            }),
            NO_MEDIA,
            'screen',
        );
        const cls = classesFor(out, 'background:#ffaa00');
        expect(cls.length).toBe(1);
        expect(useCount(out, cls[0])).toBe(4);
    });

    test('formula rule using AND() across two columns shifts both refs together', () => {
        // `=AND(A1>0, B1>0)` on a 2-row range becomes `=AND(A2>0, B2>0)` for row 1. Only row 0 has both > 0.
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 5, B1: 5, A2: 5, B2: -5 },
                records: rulesOf({
                    type: 'default',
                    ranges: [[0, 0, 1, 0]],
                    look: { fc: '#000000', bg: '#88ccff' },
                    conditionName: 'formula',
                    conditionValue: ['=AND(RC>0, RC[1]>0)'],
                }),
            }),
            NO_MEDIA,
            'screen',
        );
        // Only the (0,0) cell satisfies; (1,0) reads A2/B2 where B2=-5 fails.
        const cls = classesFor(out, 'background:#88ccff');
        expect(cls.length).toBe(1);
        expect(useCount(out, cls[0])).toBe(1);
    });
});

describe('Sheets HTML export — cell styling', () => {
    test('ff (font family) uses real quotes in the stylesheet and keeps later declarations', () => {
        const read = bookOf(one('styled', { ff: 'Georgia', fc: '#ff0000', bg: '#0000ff' }));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        const cls = classesFor(out, `font-family:${getFontFamily('Georgia')}`);
        expect(cls.length).toBe(1);
        // Declarations after font-family must survive in the same rule.
        const rule = out.css.match(new RegExp(`\\.${cls[0]}\\{([^}]*)\\}`))?.[1] ?? '';
        expect(rule).toContain('color:#ff0000');
        expect(rule).toContain('background:#0000ff');
    });

    test('a font name containing & survives into the stylesheet intact', () => {
        // CSS text never decodes entities, so HTML-escaping the name here would ask WeasyPrint for a font called
        // "Bell MT &amp; Co".
        const out = renderSheetsHtml(bookOf(one('x', { ff: 'Bell MT & Co' })), NO_MEDIA, 'screen');
        expect(out.css).toContain(`font-family:${getFontFamily('Bell MT & Co')}`);
        expect(out.css).not.toContain('&amp;');
    });

    test('rt as a positive angle produces a CSS rotate anchored at bottom-left', () => {
        const out = renderSheetsHtml(bookOf(one('up', { rt: 45 })), NO_MEDIA, 'screen');
        // rt is CCW-positive (matches Excel/OOXML); CSS rotate is CW-positive — so the emitted angle is the negation.
        // Positive rt anchors at the cell's bottom-left; the td gets `position:relative` so the span absolute-positions
        // to that corner.
        expect(out.css).toContain('position:relative');
        expect(out.css).toContain('position:absolute;left:0;bottom:0');
        expect(out.css).toContain('transform-origin:left bottom');
        // translateX runs after rotate (CSS reads right-to-left), and equals |sin(rt)|em — the same
        // `textHeight * sin(rt)` left offset canvas uses.
        expect(out.css).toContain('transform:translateX(0.707em) rotate(-45deg)');
    });

    test('a turned cell keeps its underline and strikethrough: the unclipped absolute span inherits the td decoration', () => {
        const out = renderSheetsHtml(bookOf(one('up', { rt: 45, un: 1, cl: 1 })), NO_MEDIA, 'screen');
        expect(out.css).toContain('text-decoration:underline line-through');
        expect(out.css).toMatch(/position:absolute;left:0;bottom:0;[^}]*text-decoration:inherit/);
    });

    test('rt as a negative angle anchors the rotation at top-left', () => {
        const out = renderSheetsHtml(bookOf(one('down', { rt: -90 })), NO_MEDIA, 'screen');
        expect(out.css).toContain('position:relative');
        expect(out.css).toContain('position:absolute;left:0;top:0');
        expect(out.css).toContain('transform-origin:left top');
        // |sin(-90°)|em = 1.000em, exactly one line-height of compensation.
        expect(out.css).toContain('transform:translateX(1.000em) rotate(90deg)');
    });

    test('rotated cells skip ht/vt in favor of position:relative', () => {
        // The rotated span is absolutely-positioned in the cell, so text-align or vertical-align on the td has nothing
        // to act on.
        const out = renderSheetsHtml(bookOf(one('centered', { rt: 45, ht: 0, vt: 0 })), NO_MEDIA, 'screen');
        expect(out.css).toContain('position:relative');
        expect(out.css).not.toContain('text-align:center');
        expect(out.css).not.toContain('vertical-align:middle');
        expect(out.css).not.toContain('text-align:left');
    });

    test("a cell without an alignment of its own takes Excel's General, as the editor draws it: a number or date right, a boolean or error centered; text and a picked one keep theirs", () => {
        const css = (spec: SheetSpec) => renderSheetsHtml(bookOf(spec), NO_MEDIA, 'screen').css;
        expect(css({ cells: { A1: 42 } })).toContain('text-align:right');
        expect(css(one(45000, { fa: 'm/d/yyyy' }))).toContain('text-align:right');
        expect(css({ cells: { A1: true } })).toContain('text-align:center');
        expect(css({ cells: { A1: { v: '#N/A', e: 1 } } })).toContain('text-align:center');
        expect(css(one(42, { ht: 1 }))).toContain('text-align:left');
        expect(css({ cells: { A1: 'text' } })).not.toContain('text-align');
    });

    test('an imported number without an alignment, horizontal="general" too, renders right; imported text keeps none', () => {
        const [sheet] = importedSheets(
            xlsxFixture({
                sheets: [
                    {
                        data: rowsXml([
                            ['A1', 42],
                            ['B1', 7, 1],
                            ['C1', 'text'],
                        ]),
                    },
                ],
                styles: '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0"><alignment horizontal="general"/></xf></cellXfs>',
            }),
        );
        // Each cell as the import read it, its value and its look.
        const css = (ref: string) =>
            renderSheetsHtml(
                bookOf({ cells: { A1: cellAt(sheet, ref)?.v ?? '' }, looks: [['A1', lookAt(sheet, ref)]] }),
                NO_MEDIA,
                'screen',
            ).css;
        expect([lookAt(sheet, 'A1').ht, lookAt(sheet, 'B1').ht]).toEqual([undefined, undefined]);
        expect(css('A1')).toContain('text-align:right');
        expect(css('B1')).toContain('text-align:right');
        expect(css('C1')).not.toContain('text-align');
    });

    test('rt = "vertical" produces vertical writing-mode', () => {
        const out = renderSheetsHtml(bookOf(one('stacked', { rt: 'vertical' })), NO_MEDIA, 'screen');
        expect(out.css).toContain('writing-mode:vertical-rl');
        expect(out.css).toContain('text-orientation:upright');
    });

    test('rt = 0 or unset emits no rotation wrapper', () => {
        const read = bookOf({ cells: { A1: 'plain', A2: 'zero' }, looks: [['A2', { rt: 0 }]] });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).not.toContain('rotate(');
        expect(out.css).not.toContain('writing-mode:vertical');
    });
});

// The table's own text color is the one color beside the cell's.
describe('Sheets HTML export — number format colors', () => {
    const colorsIn = (text: string) => [...text.matchAll(/[;{"]color:(#\w+)/g)].map((m) => m[1]);

    test.each(FORMAT_COLORS)('%s', (_, spec, color) => {
        const read = bookOf(spec);
        expect(colorsIn(renderSheetsHtml(read, NO_MEDIA, 'screen').css).sort()).toEqual([color, '#1a1a2e'].sort());
        expect(colorsIn(renderSheetsPreviewHtml(read, NO_MEDIA).html)).toEqual(['#1a1a2e', color]);
    });
});

describe('Sheets HTML export — hyperlinks', () => {
    test('webpage hyperlinks render as anchors with the href attribute-escaped', () => {
        const read = bookOf({
            cells: {
                A1: { v: 'Jira ticket', link: { type: 'webpage', address: 'https://example.com/browse?a=1&b=2' } },
                B1: { v: 'scheme-less', link: { type: 'webpage', address: 'example.com' } },
            },
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.html).toContain(
            '<a href="https://example.com/browse?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">Jira ticket</a>',
        );
        // Scheme-less addresses get the same https:// resolution FE navigation uses.
        expect(out.html).toContain(
            '<a href="https://example.com" target="_blank" rel="noopener noreferrer">scheme-less</a>',
        );
    });

    // A browser's own style for a link is blue and underlined, which the grid shows only when the cell says so.
    test("a link takes its color and its line from the cell's look", () => {
        const book = bookOf({
            cells: { A1: { v: 'site', link: { type: 'webpage', address: 'https://example.com' } } },
            looks: [['A1', { fc: '#ff0000' }]],
        });
        expect(document(book, 'screen')).toContain('a { color: inherit; text-decoration: inherit; }');
    });

    test("a peer's address can't break out of the href", () => {
        const address = 'https://x/"><script>alert(1)</script>';
        const read = bookOf({ cells: { A1: { v: 'x', link: { type: 'webpage', address } } } });
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').html).not.toContain('<script>alert');
    });

    test('blocked schemes and internal links stay plain text', () => {
        const read = bookOf({
            cells: {
                A1: { v: 'click me', link: { type: 'webpage', address: 'javascript:alert(1)' } },
                // Internal links have no meaningful target in standalone HTML.
                B1: { v: 'go to sheet', link: { type: 'sheet', sheet: 's2' } },
                C1: { v: 'go to range', link: { type: 'range', ref: { sheet: 's2', rect: [1, 1, 1, 1] } } },
            },
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.html).not.toContain('<a ');
        expect(out.html).not.toContain('javascript:');
        expect(out.html).toContain('click me');
        expect(out.html).toContain('go to sheet');
    });
});

// A cell's colors are strings a collaborator can set to anything. In class mode they land in CSS text: they must not
// smuggle markup through the stylesheet or break out of their declaration block.
describe('Sheets HTML export — hostile values in CSS', () => {
    test('fc and bg cannot inject markup through the stylesheet', () => {
        const read = bookOf(one('x', { fc: 'red;"><script>alert(1)</script>', bg: 'blue">' }));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).not.toMatch(/script/i);
        expect(out.html).not.toMatch(/<script/i);
    });

    // A value that adds declarations of its own fetches nothing, so the sanitizer keeps it, in the HTML download and
    // the drive hero alike.
    test('a cell, rule, border or data bar color that is not a color is dropped, in the export and the preview', () => {
        const injected = 'red;position:fixed;inset:0';
        const read = bookOf({
            cells: { A1: 'x', A2: 50, A3: 10, A4: 20 },
            looks: [['A1', { fc: injected, bg: injected, bdb: { style: 1, color: injected } }]],
            records: rulesOf(
                {
                    type: 'default',
                    ranges: [[1, 0, 1, 0]],
                    look: { fc: injected, bg: injected },
                    conditionName: 'greaterThan',
                    conditionValue: [10],
                },
                { type: 'dataBar', ranges: [[2, 0, 3, 0]], color: injected },
            ),
        });
        for (const html of [
            renderSheetsHtml(read, NO_MEDIA, 'screen').css,
            renderSheetsPreviewHtml(read, NO_MEDIA).html,
        ]) {
            expect(html).not.toContain('position:fixed');
            expect(html).not.toContain('inset');
        }
    });

    // A newline ends a CSS string, so a font name with one would write declarations of its own in a style attribute.
    test('a font name that could leave its CSS string writes no font, in the export and the preview', () => {
        for (const ff of ['Inter\n;position:fixed;inset:0', "Inter';position:fixed;inset:0;'"]) {
            const read = bookOf(one('x', { ff }));
            for (const html of [
                renderSheetsHtml(read, NO_MEDIA, 'screen').css,
                renderSheetsPreviewHtml(read, NO_MEDIA).html,
            ]) {
                expect(html).toContain('x');
                expect(html).not.toContain('position:fixed');
            }
        }
    });

    test.each(['#ff0000', '#F00', 'rgb(255, 0, 0)', 'rgba(0, 0, 255, 0.5)', 'transparent', 'red'])(
        'a cell keeps the color %s',
        (color) => {
            const out = renderSheetsHtml(bookOf(one('x', { fc: color, bg: color })), NO_MEDIA, 'screen');
            expect(classesFor(out, `color:${color};background:${color}`)).toHaveLength(1);
        },
    );

    // The engine writes a stop between the two as rgb(…).
    test('a colorGradation keeps the rgb() it computes', () => {
        const read = bookOf({
            cells: { A1: 1, A2: 5, A3: 9 },
            records: rulesOf({
                type: 'colorGradation',
                ranges: [[0, 0, 2, 0]],
                stops: [
                    { color: '#ff0000', at: 'min' },
                    { color: '#00ff00', at: 'max' },
                ],
            }),
        });
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').css).toContain('background:rgb(128, 128, 0)');
    });

    test('braces in a hostile value cannot open or close CSS rule blocks', () => {
        const out = renderSheetsHtml(bookOf(one('x', { bg: 'red}td{display:none' })), NO_MEDIA, 'screen');
        expect(out.css).not.toContain('{display:none');
        expect(out.css).not.toContain('td{display');
        // Every rule stays balanced: strip the well-formed rules and nothing may remain.
        expect(out.css.replace(/[^{}]*\{[^{}]*\}\n?/g, '')).toBe('');
    });

    test('escapes conditional-format colors', () => {
        const read = bookOf({
            cells: { A1: 50 },
            records: rulesOf({
                type: 'default',
                ranges: [[0, 0, 0, 0]],
                look: { fc: '#ffffff', bg: 'red;"><script>alert(1)</script>' },
                conditionName: 'greaterThan',
                conditionValue: [10],
            }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).not.toMatch(/<script/i);
        expect(out.html).not.toMatch(/<script/i);
    });

    test('escapes border colors', () => {
        const read = bookOf(one('x', { bdb: { style: 1, color: 'red;"><script>x</script>' } }));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).not.toMatch(/<script/i);
        expect(out.html).not.toMatch(/<script/i);
    });

    test('renders a bordered cell with CSS borders on its own sides', () => {
        const read = bookOf(one('x', { bdl: { style: 8, color: '#1a5fb4' }, bdb: { style: 1, color: '#ff0000' } }));
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        const [cls] = classesFor(out, 'border-left:2px solid #1a5fb4');
        expect(classesFor(out, 'border-bottom:1px solid #ff0000')).toEqual([cls]);
        expect(out.css).not.toContain('border-top:');
        expect(out.css).not.toContain('border-right:');
        expect(useCount(out, cls)).toBe(1);
    });

    test('a merge draws the perimeter its constituents store on the master td', () => {
        const side = { style: 1, color: '#ff0000' };
        // What applyBorder's border-outside stores: each edge on the constituent that owns it.
        const read = bookOf({
            cells: { A1: 'x' },
            merges: ['A1:C3'],
            looks: [
                ['A1:C1', { bdt: side }],
                ['A1:A3', { bdl: side }],
                ['C1:C3', { bdr: side }],
                ['A3:C3', { bdb: side }],
            ],
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        const [cls] = classesFor(out, 'border-top:1px solid #ff0000');
        for (const edge of ['left', 'right', 'bottom']) {
            expect(classesFor(out, `border-${edge}:1px solid #ff0000`)).toEqual([cls]);
        }
        expect(out.html).toMatch(new RegExp(`<td[^>]*colspan="3"[^>]*class="(?:sheet )?${cls}"`));
    });

    test('escapes dataBar colors', () => {
        const read = bookOf({
            cells: { A1: 10, A2: 20 },
            records: rulesOf({ type: 'dataBar', ranges: [[0, 0, 1, 0]], color: 'red;"><script>x</script>' }),
        });
        const out = renderSheetsHtml(read, NO_MEDIA, 'screen');
        expect(out.css).not.toMatch(/<script/i);
        expect(out.html).not.toMatch(/<script/i);
    });
});

describe('Sheets export — content size (@page)', () => {
    test('a column or row length no sheet has falls back to the default', () => {
        const read = bookOf({
            cells: { A1: 'a', B2: 'b' },
            columns: [
                [[0, 0], { size: 1e9 }],
                [[1, 1], { size: 100 }],
            ],
            rows: [
                [[0, 0], { size: 25 }],
                [[1, 1], { size: 0.5 }],
            ],
        });
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({
            width: SHEET_DEFAULT_COL_WIDTH + 100,
            height: 25 + SHEET_DEFAULT_ROW_HEIGHT,
        });
    });

    test("an unsized column or row takes the sheet's own default, in the grid, the page and the overlay", () => {
        const read = bookOf({
            cells: { B3: 'grid' },
            fields: { defaultColWidth: 64, defaultRowHeight: 17 },
            records: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 100, y: 60, width: 10, height: 10 }),
        });
        const out = renderSheetsHtml(read, new Map([['chart.png', 'data:image/png;base64,']]), 'screen');
        expect(out.css).toContain('{width:64px}');
        expect(out.css).toContain('{height:17px}');
        // One column and two rows sit left of and above the table.
        expect(classesFor(out, 'left:36px;top:26px')).toHaveLength(1);
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({ width: 64, height: 36 });
    });

    test('the PDF page of a huge sheet is capped at the PDF page limit', () => {
        // The longest track a sheet can have is one page side, so the margins would take the page past the limit.
        const read = bookOf({
            cells: { A1: 'wide' },
            columns: [[[0, 0], { size: 19_200 }]],
            rows: [[[0, 0], { size: 19_200 }]],
        });
        expect(document(read, 'pdf')).toContain('@page { size: 19200px 19200px; margin: 40px; }');
    });

    test('an image parked past the used range is measured too', () => {
        const read = bookOf({
            cells: { A1: 'grid' },
            records: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 400, y: 200, width: 100, height: 50 }),
        });
        // The overlay draws at the absolute grid coordinate, so the page has to reach the image's far edge.
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({ width: 500, height: 250 });
    });

    // The page covers the box an object turns into: a 400 × 100 chart at 90° stands 100 wide and 400 tall about
    // the same center, (300, 250).
    test('a rotated object is measured by its turned box', () => {
        const read = bookOf({
            cells: { A1: 'grid' },
            records: imagesOf({
                id: 'img_1',
                mediaName: 'chart.png',
                x: 100,
                y: 200,
                width: 400,
                height: 100,
                angle: 90,
            }),
        });
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({ width: 350, height: 450 });
    });

    // A 100 × 500 image at A1 turned 90° covers -200 to 300 across: the page has no headers to tuck the left part
    // under, so the object moves right until it starts on the page, and the page reaches its far side.
    test('an object turned past A1 moves back onto the page', () => {
        const read = bookOf({
            cells: { A1: 'grid' },
            records: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 0, y: 0, width: 100, height: 500, angle: 90 }),
        });
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({ width: 500, height: 300 });
        const out = renderSheetsHtml(read, new Map([['chart.png', 'data:image/png;base64,AA==']]), 'screen');
        expect(classesFor(out, 'left:200px;top:0px;width:100px;height:500px')).toHaveLength(1);
    });

    test('image extents are measured in the same offset space as the grid', () => {
        const read = bookOf({
            cells: { B3: 'grid' },
            records: imagesOf({ id: 'img_1', mediaName: 'chart.png', x: 300, y: 100, width: 10, height: 10 }),
        });
        // Two default rows and one default column sit above/left of the table.
        expect(renderSheetsHtml(read, NO_MEDIA, 'screen').size).toEqual({
            width: 300 + 10 - SHEET_DEFAULT_COL_WIDTH,
            height: 100 + 10 - 2 * SHEET_DEFAULT_ROW_HEIGHT,
        });
    });
});

describe('Sheets HTML export — what the book holds', () => {
    // Hidden rows take no pixels and sized ones their size, so an image keeps its cell however the rows before it are.
    test.each([
        [40, 10],
        [200, 100],
    ])('an image at y %i past hidden and sized rows sits %i px below the window top', (y, top) => {
        const read = bookOf({
            cells: { A10: 'x' },
            rows: [
                [[0, 4], { hidden: 1 }],
                [[5, 6], { size: 30 }],
            ],
            ...{ records: imagesOf({ id: 'img', mediaName: 'p.png', x: 0, y, width: 10, height: 10 }) },
        });
        const { html } = renderSheetsPreviewHtml(read, new Map([['p.png', 'data:image/png;base64,AA==']]));
        expect(html).toContain(`left:0px;top:${top}px;width:10px`);
    });

    test('a look that shows nothing on an empty cell, such as a format, does not grow the window', () => {
        const { html } = renderSheetsHtml(
            bookOf({ cells: { A1: 'x' }, looks: [['J20', { fa: '0.00', ht: 2 }]] }),
            NO_MEDIA,
            'screen',
        );
        expect(html.match(/<tr /g)).toHaveLength(1);
        expect(html.match(/<col /g)).toHaveLength(1);
    });

    test('a cell that wears only a top border grows the window to it', () => {
        const side = { style: 1, color: '#000000' };
        const { html } = renderSheetsHtml(
            bookOf({ cells: { A1: 'x' }, looks: [['C5', { bdt: side }]] }),
            NO_MEDIA,
            'screen',
        );
        expect(html.match(/<tr /g)).toHaveLength(5);
        expect(html.match(/<col /g)).toHaveLength(3);
    });

    // The looks fold in column order, then row order, so the lower cell's left side is the one drawn.
    test('where two cells of a merge write one outer edge, the last one folded wins', () => {
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 'box' },
                merges: ['A1:A2'],
                looks: [
                    ['A1', { bdl: { style: 1, color: '#ff0000' } }],
                    ['A2', { bdl: { style: 1, color: '#0000ff' } }],
                ],
            }),
            NO_MEDIA,
            'screen',
        );
        expect(out.css).toContain('border-left:1px solid #0000ff');
        expect(out.css).not.toContain('#ff0000');
    });

    test('a merge whose every cell wears all four sides draws all four on its one td', () => {
        const side = { style: 1, color: '#123456' };
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 'box' },
                merges: ['A1:C3'],
                looks: [['A1:C3', { bdt: side, bdb: side, bdl: side, bdr: side }]],
            }),
            NO_MEDIA,
            'screen',
        );
        for (const edge of ['top', 'bottom', 'left', 'right']) expect(out.css).toContain(`border-${edge}:`);
    });

    // A rich cell draws its runs as the canvas does, whatever its format would make of the text.
    test("a rich cell under a text format shows its runs' text alone", () => {
        const { html } = renderSheetsHtml(
            bookOf({
                cells: { A1: { s: [{ v: 'Rich', bl: 1 }, { v: ' text' }] } },
                looks: [['A1', { fa: '"pre "@' }]],
            }),
            NO_MEDIA,
            'screen',
        );
        expect(html).toContain('>Rich text<');
        expect(html).not.toContain('pre Rich');
    });

    test("a rule's text color wins over the cell's own", () => {
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 5 },
                looks: [['A1', { fc: '#ff0000' }]],
                records: rulesOf({
                    type: 'default',
                    ranges: [[0, 0, 0, 0]],
                    look: { fc: '#0000ff' },
                    conditionName: 'greaterThan',
                    conditionValue: [1],
                }),
            }),
            NO_MEDIA,
            'screen',
        );
        expect(out.css).toContain('color:#0000ff');
        expect(out.css).not.toContain('color:#ff0000');
    });

    test('two formula rules on one sheet each compile and ask their own key', () => {
        const rule = (key: string, column: number, cellColor: string): Unordered<ConditionalFormatRecord> => ({
            type: 'default',
            ranges: [[0, column, 1, column]],
            look: { bg: cellColor },
            conditionName: 'formula',
            conditionValue: [key],
        });
        const out = renderSheetsHtml(
            bookOf({
                cells: { A1: 50, A2: 1, B1: -1, B2: 1 },
                records: rulesOf(rule('=RC>10', 0, '#00aa00'), rule('=RC<0', 1, '#aa0000')),
            }),
            NO_MEDIA,
            'screen',
        );
        expect(useCount(out, classesFor(out, 'background:#00aa00')[0])).toBe(1);
        expect(useCount(out, classesFor(out, 'background:#aa0000')[0])).toBe(1);
    });

    test('a formula rule on a later sheet reads that sheet', () => {
        const out = renderSheetsHtml(
            bookOf(
                { cells: { A1: 0 } },
                {
                    cells: { A1: 5 },
                    records: rulesOf({
                        type: 'default',
                        ranges: [[0, 0, 0, 0]],
                        look: { bg: '#00aa00' },
                        conditionName: 'formula',
                        conditionValue: ['=RC>1'],
                    }),
                },
            ),
            NO_MEDIA,
            'screen',
        );
        expect(out.css).toContain('background:#00aa00');
    });

    test('the export loads the media its images name, and embeds it', async () => {
        const image = { index: 'a0', mediaName: 'photo.png', x: 0, y: 0, width: 10, height: 10 };
        const doc = sheetsDocOf([{ records: { image: { img: image } } }]);
        const asked: string[] = [];
        const loadMedia = async (names: Set<string>): Promise<ExportMedia[]> => {
            asked.push(...names);
            return [{ name: 'photo.png', contentType: 'image/png', data: new Uint8Array([1, 2]).buffer }];
        };
        const { data } = await renderEigensheetsExport(doc, 'html', 'T', loadMedia);
        expect(asked).toEqual(['photo.png']);
        expect(Buffer.from(data).toString()).toContain('src="data:image/png;base64,');
        doc.destroy();
    });
});
