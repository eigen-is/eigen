import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { writeBookSnapshot } from '@workspace/lib/sheets';
import { encodeBook } from '@workspace/lib/sheets/book-codec';
import { DEFAULT_SCENE_META, generateNKeysBetween } from '@workspace/lib/vector';
import { MATHML_NAMESPACE, readLatex, writeMathml } from '@workspace/math';
import * as Y from 'yjs';
import { extractCollabText } from '../../lib/search/extract-render';
import { CONTENT_INDEX_MAX_BYTES } from '../../lib/search/limits';
import { sampleChartParts } from '../fixtures/chart-parts';
import {
    buildGoldenDeckScene,
    buildGoldenDocJson,
    buildGoldenVectorScene,
    GOLDEN_VECTOR_LABEL,
    GOLDEN_VECTOR_TEXT,
    seedDeckDoc,
    seedEigendoc,
    seedVectorDoc,
} from '../fixtures/golden-documents';
import {
    buildGoldenOps,
    buildGoldenSheets,
    GOLDEN_OPS_EDIT,
    GOLDEN_ROW1_TOTAL,
    seedSheetsDoc,
} from '../fixtures/heavy-sheets';
import { contentOf } from '../fixtures/sheets-book';

// The Worker-pure search extractor: per-type body text off a materialized Y.Doc.
// Behavior lives here (no Worker spawns) — search-content.test.ts pins the plumbing.

// Never produced by the fixtures' formulas, so it can only come from the raw value.
const VALUE_ONLY_CELL = 424_242;

describe('extractCollabText', () => {
    test('eigendoc: every text node of the golden document, past the preview cap', async () => {
        const doc = new Y.Doc();
        seedEigendoc(doc, buildGoldenDocJson());

        const { text, warnings } = await extractCollabText('eigendoc', doc);
        expect(text).toContain('Quarterly Report');
        // Table cells, task items and code blocks are indexed like any other text node.
        expect(text).toContain('const total');
        expect(text).toContain('Publish the report');
        // Search indexes the whole document — the preview's 20-block cap does not apply.
        expect(text).toContain('BEYOND-PREVIEW-CAP');
        expect(warnings).toEqual([]);
        doc.destroy();
    });

    test('eigendoc: a title and a subtitle index as text', async () => {
        const doc = new Y.Doc();
        const block = (type: string, text: string) => ({ type, content: [{ type: 'text', text }] });
        seedEigendoc(doc, {
            type: 'doc',
            content: [block('title', 'Roadmap'), block('subtitle', 'For 2027'), block('paragraph', 'Body')],
        });
        expect((await extractCollabText('eigendoc', doc)).text).toBe('Roadmap For 2027 Body');
        doc.destroy();
    });

    // Caps draw capitals over the letters; search finds what was typed.
    // As Google's search finds a note's words: each note's text after its reference's, set apart from it.
    test("eigendoc: a footnote's paragraphs index as text where the note stands", async () => {
        const doc = new Y.Doc();
        const paragraph = (...content: object[]) => ({ type: 'paragraph', content });
        const text = (value: string) => ({ type: 'text', text: value });
        seedEigendoc(doc, {
            type: 'doc',
            content: [
                paragraph(
                    text('Claim'),
                    { type: 'footnote', content: [paragraph(text('See Smith')), paragraph(text('p. 4'))] },
                    text(' holds.'),
                ),
            ],
        });
        expect((await extractCollabText('eigendoc', doc)).text).toBe('Claim See Smith p. 4  holds.');
        doc.destroy();
    });

    test('eigendoc: text in caps indexes as typed', async () => {
        const doc = new Y.Doc();
        const caps = (text: string, value: string) => ({
            type: 'text',
            text,
            marks: [{ type: 'textStyle', attrs: { caps: value } }],
        });
        seedEigendoc(doc, {
            type: 'doc',
            content: [{ type: 'paragraph', content: [caps('Typed Words', 'all'), caps(' Small Caps', 'small')] }],
        });
        expect((await extractCollabText('eigendoc', doc)).text).toBe('Typed Words  Small Caps');
        doc.destroy();
    });

    // A figure's caption and a chart's text are attributes, which no text node holds.
    test("eigendoc: a figure's caption, and a chart's caption, titles, series and categories, index as text", async () => {
        const doc = new Y.Doc();
        seedEigendoc(doc, {
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'Before' },
                        { type: 'figure', attrs: { mediaName: 'a.png', caption: 'Team photo', alt: 'Unindexed' } },
                        {
                            type: 'chart',
                            attrs: { ...sampleChartParts('pie'), caption: 'Scores by team' },
                        },
                        {
                            type: 'chart',
                            attrs: { ...sampleChartParts('pie'), specData: 'not a chart' },
                        },
                    ],
                },
            ],
        });
        expect((await extractCollabText('eigendoc', doc)).text).toBe(
            "Before Team photo Scores by team Where a star's light goes Wavelength (nm) Share of light, 300–1000 nm (%) Sun 300–400 400–500 500–600 600–700 700–800 800–900 900–1000",
        );
        doc.destroy();
    });

    // Its linear form, typed or not, is what search finds.
    test("eigendoc: an equation indexes its linear form, and one the server can't parse nothing", async () => {
        const doc = new Y.Doc();
        const area = readLatex('\\pi r^2');
        const equation = (mathml: string) => ({ type: 'equation', attrs: { mathml } });
        seedEigendoc(doc, {
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'Area' },
                        equation(writeMathml(area, '\\pi r^2')),
                        equation(writeMathml(area)),
                        equation(`<math xmlns="${MATHML_NAMESPACE}"><mi>x</mi>`),
                    ],
                },
            ],
        });
        expect((await extractCollabText('eigendoc', doc)).text).toBe('Area πr^2 πr^2');
        doc.destroy();
    });

    test('eigenslides: rich text in slide order, tag-free, image elements skipped', async () => {
        const doc = new Y.Doc();
        seedDeckDoc(doc, buildGoldenDeckScene());

        const { text, warnings } = await extractCollabText('eigenslides', doc);
        // Reading order is the deck's, and the collector strips tags — the old one indexed raw HTML.
        expect(text.indexOf('Deck title')).toBeLessThan(text.indexOf('Background image'));
        expect(text).not.toContain('<strong>');
        expect(text).toContain('Deck title');
        // The image element carries no words — its media name is not indexable text.
        expect(text).not.toContain('pixel.png');
        expect(warnings).toEqual([]);
        doc.destroy();
    });

    // The reader orders elements by fractional index across the whole scene, so a deck whose
    // z-indices run against its frame order is the only thing that proves the collector reads
    // frame by frame rather than trusting the reader's array.
    test('eigenslides: frame order wins over scene-wide z-order', async () => {
        const scene = buildGoldenDeckScene();
        const reversed = [...scene.elements].reverse();
        const doc = new Y.Doc();
        seedDeckDoc(doc, {
            ...scene,
            elements: scene.elements.map((el, i) => ({ ...el, index: reversed[i].index })),
        });

        const { text } = await extractCollabText('eigenslides', doc);
        expect(text.indexOf('Deck title')).toBeLessThan(text.indexOf('Background image'));
        expect(text.startsWith('Deck title\n')).toBe(true);
    });

    test("eigenslides: a shape's text is indexed where the shape stands", async () => {
        const scene = buildGoldenDeckScene();
        const doc = new Y.Doc();
        seedDeckDoc(doc, {
            ...scene,
            elements: scene.elements.map((el) =>
                el.type === 'rectangle' && el.autoFit && el.id === 'el-3' ? { ...el, autoFit: false } : el,
            ),
        });

        const { text } = await extractCollabText('eigenslides', doc);
        expect(text.indexOf('Deck title')).toBeLessThan(text.indexOf('Background image'));
        expect(text.indexOf('Background image')).toBeLessThan(text.indexOf('Slide 5'));
        doc.destroy();
    });

    test('eigensheets: the batches land and the formulas compute before the text is indexed', async () => {
        const doc = new Y.Doc();
        const [dashboard, ...rest] = buildGoldenSheets();
        seedSheetsDoc(
            doc,
            [{ ...dashboard, cells: { ...dashboard.cells, H2: VALUE_ONLY_CELL } }, ...rest],
            buildGoldenOps(),
        );

        const { text, warnings } = await extractCollabText('eigensheets', doc);
        expect(text).toContain('Region 1');
        expect(text).toContain(String(VALUE_ONLY_CELL));
        expect(text).toContain(GOLDEN_OPS_EDIT);
        expect(text).toContain(String(GOLDEN_ROW1_TOTAL));
        // Every sheet is indexed, not just the first one the preview renders.
        expect(text).toContain('SHEET2-ONLY-CONTENT');
        expect(warnings).toEqual([]);
        doc.destroy();
    });

    test('eigenvector: rich text and arrow labels are indexed, media names are not', async () => {
        const doc = new Y.Doc();
        seedVectorDoc(doc, buildGoldenVectorScene());

        const { text, warnings } = await extractCollabText('eigenvector', doc);
        expect(text).toContain(GOLDEN_VECTOR_TEXT);
        expect(text).toContain(GOLDEN_VECTOR_LABEL);
        // The rich-text element sits before the arrow in z-order, joined by a newline.
        expect(text).toBe(`${GOLDEN_VECTOR_TEXT}\n${GOLDEN_VECTOR_LABEL}`);
        // The image element carries no words — its media name is not indexable text.
        expect(text).not.toContain('pixel.png');
        expect(warnings).toEqual([]);
        doc.destroy();
    });

    test('eigenvector: an empty drawing extracts to the empty string', async () => {
        const doc = new Y.Doc();
        seedVectorDoc(doc, { elements: [], frames: [], meta: DEFAULT_SCENE_META });

        const { text, warnings } = await extractCollabText('eigenvector', doc);
        expect(text).toBe('');
        expect(warnings).toEqual([]);
        doc.destroy();
    });

    // Yjs maps iterate in insertion order, so seeding the scene backwards is the only way to
    // prove the body follows the fractional index rather than however the doc happened to grow.
    test('eigenvector: rich text and arrow labels come out in z-order, tags stripped', async () => {
        const scene = buildGoldenVectorScene();
        const doc = new Y.Doc();
        seedVectorDoc(doc, { ...scene, elements: [...scene.elements].reverse() });

        const { text } = await extractCollabText('eigenvector', doc);
        // v-text (index a2) sits below v-arrow (a5), so its body comes first whatever the map order was.
        expect(text).toBe(`${GOLDEN_VECTOR_TEXT}\n${GOLDEN_VECTOR_LABEL}`);
        // The index carries plain text: the stored `<p>Vector &lt;sketch&gt;</p>` arrives unwrapped
        // and unescaped, so a search for "sketch" matches.
        expect(text).not.toContain('<p>');
        expect(text).not.toContain('&lt;');
        doc.destroy();
    });

    test('eigenvector: a shape with no text contributes nothing at all', async () => {
        const scene = buildGoldenVectorScene();
        const doc = new Y.Doc();
        seedVectorDoc(doc, {
            ...scene,
            elements: scene.elements.filter((el) => el.type === 'rectangle' && !el.autoFit),
        });

        const { text } = await extractCollabText('eigenvector', doc);
        expect(text).toBe('');
        doc.destroy();
    });

    // The cap is a byte budget: the extracted body is cloned to the main thread and
    // inserted into FTS, so it must hold for one huge leaf and for text where a
    // character is not a byte.
    test("eigensheets: a rich-text cell indexes its runs' text", async () => {
        const doc = new Y.Doc();
        // Under a text format too: a rich cell's text is its runs, as the canvas draws them.
        const cells = { A1: { s: [{ v: 'Findable', bl: 1 as const }, { v: ' runs' }] } };
        seedSheetsDoc(doc, [{ cells, looks: [['A1', { fa: '"pre "@' }]] }], []);
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text).toBe('Findable runs');
        doc.destroy();
    });

    // The index has always read a sheet row by row; a capped extract keeps the top rows of every column.
    test('eigensheets: cells index row by row, past the first block of rows', async () => {
        const doc = new Y.Doc();
        seedSheetsDoc(doc, [{ cells: { B1501: 'b1501', B1: 'b1', A2: 2.5, A1: 'a1', A1501: 'a1501' } }], []);
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text).toBe('a1 b1 2.5 a1501 b1501');
        doc.destroy();
    });

    test("eigensheets: a chart's title and series names index after the cells", async () => {
        const doc = new Y.Doc();
        const chart = {
            index: 'a0',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            ...newChartSpecParts({
                ...sampleChartSpec({ type: 'column', orientation: 'vertical' }),
                title: { text: 'Quarterly revenue' },
            }),
        };
        seedSheetsDoc(doc, [{ cells: { A1: 'A1' }, records: { chart: { c1: chart } } }], []);
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text.startsWith('A1 Quarterly revenue')).toBe(true);
        expect(text).toContain('Hot star');
        doc.destroy();
    });

    // A workbook no book loads from, such as one stored in the format before or one past a limit, indexes as nothing,
    // where a failure would make the queue extract it again on every drain.
    test('eigensheets: a workbook no book loads from indexes as nothing', async () => {
        const old = new Y.Doc();
        writeBookSnapshot(old, '{"version":2,"computed":true,"sheets":[]}', undefined, null);
        expect(await extractCollabText('eigensheets', old)).toEqual({ text: '', warnings: [] });
        const one = contentOf([{}]);
        const orders = generateNKeysBetween(null, null, 1001);
        const sheets = orders.map((order, i) => ({ ...one.sheets[0], id: `s${i}`, fields: { name: `S${i}`, order } }));
        const many = new Y.Doc();
        writeBookSnapshot(many, encodeBook({ ...one, sheets }), undefined, null);
        expect(await extractCollabText('eigensheets', many)).toEqual({ text: '', warnings: [] });
        old.destroy();
        many.destroy();
    });

    test('the cap bounds the extracted body', async () => {
        const doc = new Y.Doc();
        const cell = 'z'.repeat(1000);
        const cells = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`A${i + 1}`, cell]));
        seedSheetsDoc(doc, [{ cells }], []);

        const { text } = await extractCollabText('eigensheets', doc);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTENT_INDEX_MAX_BYTES);
        expect(text.startsWith(`${cell} ${cell}`)).toBe(true);
        doc.destroy();
    });

    test('a single leaf larger than the cap is cut to it', async () => {
        const doc = new Y.Doc();
        const huge = 'z'.repeat(CONTENT_INDEX_MAX_BYTES * 3);
        seedEigendoc(doc, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: huge }] }] });

        const { text } = await extractCollabText('eigendoc', doc);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTENT_INDEX_MAX_BYTES);
        doc.destroy();
    });

    test('multi-byte text is capped in bytes without splitting a code point', async () => {
        const doc = new Y.Doc();
        // CJK costs 3 UTF-8 bytes per UTF-16 unit, the clef 4 bytes per surrogate pair —
        // counting units against a byte cap overshoots by 3-4x.
        const leaf = '漢字𝄞'.repeat(5_000);
        const cells = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, leaf]));
        seedSheetsDoc(doc, [{ cells }], []);

        const { text } = await extractCollabText('eigensheets', doc);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTENT_INDEX_MAX_BYTES);
        // A half surrogate pair would encode as U+FFFD and break the round-trip.
        expect(Buffer.from(text, 'utf-8').toString('utf-8')).toBe(text);
        doc.destroy();
    });
});
