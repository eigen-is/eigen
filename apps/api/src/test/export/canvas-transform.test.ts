import { beforeAll, describe, expect, test } from 'bun:test';
import { inflateSync } from 'node:zlib';
import type { SlidePage, VectorScene } from '@workspace/lib/vector';
import * as Y from 'yjs';
import type { DocumentExportFormat } from '../../lib/document/transform/protocol';
import type { CanvasPage } from '../../lib/export/canvas/render';
import { canvasHtmlDocument, renderEigenslidesHtml } from '../../lib/export/canvas/transform';
import { htmlToPdf } from '../../lib/export/weasyprint';
import { embeddedSliceFiles } from '../fixtures/font-slices';
import { buildGoldenDeckScene, seedDeckDoc } from '../fixtures/golden-documents';
import { warmWeasyPrint, weasyPrintPython } from '../pdf-test-helpers';

// The standalone HTML document a canvas export leaves through. The screen document must fit a
// fixed-size page to whatever viewport opens it; the PDF document must not, because WeasyPrint
// gives every page a sheet of its own.
const FRAME_PAGE: CanvasPage = { width: 1920, height: 1080, originX: 0, originY: 0, background: null, layers: [] };

function deckHtml(mode: 'screen' | 'pdf'): string {
    return canvasHtmlDocument(
        mode === 'pdf'
            ? { title: 'Deck', pages: [FRAME_PAGE], mode }
            : { title: 'Deck', pages: [FRAME_PAGE], scale: 0.5, mode },
    );
}

describe('canvasHtmlDocument', () => {
    test('a screen page rides in the shared fit box, sized from its own composed box', () => {
        const html = deckHtml('screen');
        expect(html).toContain('<div class="page-fit" style="--page-w:960px;--page-ar:960/540">');
        expect(html).toContain('transform: scale(calc(100cqw / var(--page-w)));');
    });

    test('a fallback ladder step scales from the NARROW end of its range, so a page never clips', () => {
        // `max-width: 960px` still applies at 769px — one past the next breakpoint down — so the step
        // is sized 769 - 64 (the body's own padding) over 960, rounded down.
        expect(deckHtml('screen')).toContain(
            '@media (max-width: 960px) {\n    .page-fit > .canvas-page { transform: scale(0.734); }',
        );
    });

    test('the last ladder step is sized for the narrowest viewport, not for its own breakpoint', () => {
        // The bottom step has no lower neighbor: it applies at every width below 360, so sizing it
        // for 360 leaves a 320px phone with a page wider than its content box, cropped by .page-fit.
        expect(deckHtml('screen')).toContain(
            '@media (max-width: 360px) {\n    .page-fit > .canvas-page { transform: scale(0.266); }',
        );
    });

    // htmlToPdf's zoom scales the page onto the sheet: WeasyPrint drops a translucent layer whose parent
    // is scaled wherever the scale moves it.
    test('the PDF document has no fit box, and its sheet is the page at 1:1', () => {
        const html = deckHtml('pdf');
        expect(html).not.toContain('page-fit');
        expect(html).not.toContain('transform:scale');
        expect(html).toContain('@page { size: 1920px 1080px; margin: 0; }');
    });
});

// Google's 10 in deck.
const GOOGLE_WIDE: SlidePage = { slideWidth: 720, slideHeight: 405 };

// A rich-text box is a schemaless collaborator string, and a <style> element in it is document-wide
// CSS in whatever embeds the body — the downloaded .html and the sheet WeasyPrint prints.
async function deckExportHtml(
    format: DocumentExportFormat,
    html: string,
    page: SlidePage = GOOGLE_WIDE,
): Promise<string> {
    return new TextDecoder().decode((await deckExport(format, html, page)).data);
}

function deckExport(format: DocumentExportFormat, html: string, page: SlidePage) {
    const scene = buildGoldenDeckScene();
    const doc = new Y.Doc();
    seedDeckDoc(doc, {
        ...scene,
        elements: scene.elements.map((el) => ('html' in el ? { ...el, html } : el)),
        meta: { ...scene.meta, ...page },
    });
    return renderEigenslidesHtml(doc, format, 'Deck', async () => []);
}

describe('renderEigenslidesHtml', () => {
    test.each(['html', 'pdf-html'] as const)('drops a <style> block a rich-text box carries (%s)', async (format) => {
        const html = await deckExportHtml(format, '<style>*{display:none}</style><p>hi</p>');
        expect(html).not.toContain('display:none');
        expect(html).toContain('<p>hi</p>');
    });

    test('the html download opens a text box link in a new tab, as the canvas does', async () => {
        const link = '<p><a href="https://a.example/" target="_blank" rel="noopener noreferrer">a</a></p>';
        expect(await deckExportHtml('html', link)).toContain(link);
    });

    // The PDF document's sheet is the slide at 1:1, which htmlToPdf zooms to 960 px wide: 254 mm at 96 dpi,
    // so a 16:9 sheet is 254 x 142.875 mm and a 4:3 one 254 x 190.5 mm, Google's PDF sizes (canvas-pdf.test.ts
    // measures them). Every page of the download takes the deck's shape too.
    test.each([
        ['16:9', 405, 540],
        ['4:3', 540, 720],
        ['portrait', 1080, 1440],
    ])('a %s deck prints on its own sheet, and the download pages follow', async (_shape, slideHeight, height) => {
        const page = { slideWidth: 720, slideHeight };
        expect(await deckExportHtml('pdf-html', '<p>hi</p>', page)).toContain(
            `@page { size: 1920px ${height * 2}px; margin: 0; }`,
        );
        const screen = await deckExportHtml('html', '<p>hi</p>', page);
        const pages = screen.match(/<div class="page-fit" style="[^"]*">/g) ?? [];
        expect(pages.length).toBe(buildGoldenDeckScene().frames.length);
        for (const box of pages) expect(box).toContain(`--page-ar:960/${height}`);
    });

    // 4 by 56 in: 26,880 px, past the 19,200 a PDF page may take, which the zoom brings back to 4,032 pt.
    test('a deck taller than ten times its width prints whole', async () => {
        const { data, zoom } = await deckExport('pdf-html', '<p>hi</p>', { slideWidth: 288, slideHeight: 4032 });
        expect(new TextDecoder().decode(data)).toContain('@page { size: 1920px 26880px; margin: 0; }');
        expect(zoom).toBe(0.2);
    });

    // A PowerPoint widescreen deck is 960 pt, 1280 px at 96 dpi, wide: the PDF's zoom and the download's pages follow it.
    test.each([
        [720, 0.5, 960],
        [960, 2 / 3, 1280],
    ])('a %s pt wide deck prints and shows at its own width', async (slideWidth, zoom, width) => {
        const page = { slideWidth, slideHeight: 540 };
        expect((await deckExport('pdf-html', '<p>hi</p>', page)).zoom).toBe(zoom);
        const screen = new TextDecoder().decode((await deckExport('html', '<p>hi</p>', page)).data);
        expect(screen).toContain(`--page-w:${width}px`);
    });
});

// A face is up to 0.6 MB of base64, so a deck embeds only the families it draws in: Inter, the page's own, and each
// bundled family an element's text names. A missing one would print in a system font.
describe('renderEigenslidesHtml — fonts', () => {
    async function embedded(scene: VectorScene, format: DocumentExportFormat): Promise<string[]> {
        const doc = new Y.Doc();
        seedDeckDoc(doc, scene);
        const html = new TextDecoder().decode((await renderEigenslidesHtml(doc, format, 'Deck', async () => [])).data);
        return [...new Set([...html.matchAll(/font-family: "([^"]+)";\s*src:/g)].map((m) => m[1]))];
    }

    test.each(['html', 'pdf-html'] as const)('the golden deck in %s embeds Inter alone', async (format) => {
        expect(await embedded(buildGoldenDeckScene(), format)).toEqual(['Inter']);
    });

    test('the golden deck embeds only the Inter slices its text touches', async () => {
        const doc = new Y.Doc();
        seedDeckDoc(doc, buildGoldenDeckScene());
        const { data } = await renderEigenslidesHtml(doc, 'html', 'Deck', async () => []);
        expect(embeddedSliceFiles(new TextDecoder().decode(data))).toEqual([
            'inter/Inter-Variable.latin.woff2',
            'inter/Inter-Variable-Italic.latin.woff2',
        ]);
    });

    test.each(['html', 'pdf-html'] as const)('a text box in JetBrains Mono embeds it in %s', async (format) => {
        const scene = buildGoldenDeckScene();
        const elements = scene.elements.map((el) =>
            el.id === 'el-3' && el.type === 'rectangle' && el.autoFit ? { ...el, fontFamily: 'JetBrains Mono' } : el,
        );
        expect(await embedded({ ...scene, elements }, format)).toEqual(['Inter', 'JetBrains Mono']);
    });

    test('a deck without text still embeds Inter, in which its page draws', async () => {
        const scene = buildGoldenDeckScene();
        const elements = scene.elements.filter((el) => el.type === 'image');
        expect(await embedded({ ...scene, elements }, 'html')).toEqual(['Inter']);
    });
});

// Where WeasyPrint set each text run: the text matrix of every run in the PDF's page streams.
function textOrigins(pdf: Buffer): string[] {
    const text = pdf.toString('latin1');
    return [...text.matchAll(/stream\r?\n/g)].flatMap(({ index, 0: open }) => {
        const stream = pdf.subarray(index + open.length, text.indexOf('endstream', index + open.length));
        let content: string;
        try {
            content = inflateSync(stream).toString('latin1');
        } catch {
            return [];
        }
        return [...content.matchAll(/(?:-?[\d.]+ ){6}Tm/g)].map(([matrix]) => matrix);
    });
}

const weasyprint = weasyPrintPython ? describe : describe.skip;

// The editor shows an empty paragraph one line tall because ProseMirror gives it a trailing <br>; the
// stored html has none, so the print must lay out `<p></p>` as the editor lays out `<p><br></p>`.
weasyprint('renderEigenslidesHtml — an empty paragraph prints a line (WeasyPrint)', () => {
    beforeAll(async () => {
        await warmWeasyPrint();
    });

    const printed = async (html: string) => textOrigins(await htmlToPdf(await deckExportHtml('pdf-html', html)));

    test.each([
        ['a paragraph', '<p>a</p><p></p><p>b</p>', '<p>a</p><p><br></p><p>b</p>'],
        [
            'a list item',
            '<ul><li><p>a</p></li><li><p></p></li><li><p>b</p></li></ul>',
            '<ul><li><p>a</p></li><li><p><br></p></li><li><p>b</p></li></ul>',
        ],
    ])('%s', async (_, stored, editor) => {
        const [origins, expected] = await Promise.all([printed(stored), printed(editor)]);
        expect(expected.length).toBeGreaterThan(0);
        expect(origins).toEqual(expected);
    });
});
