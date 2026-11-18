import { describe, expect, test } from 'bun:test';
import { newChartSpecParts, sampleChartSpec } from '@workspace/lib/charts';
import { encodeSheetsSnapshot, writeSheetsSnapshot } from '@workspace/lib/sheets';
import { DEFAULT_SCENE_META } from '@workspace/lib/vector';
import { MATHML_NAMESPACE, readLatex, writeMathml } from '@workspace/math';
import * as Y from 'yjs';
import { ApiError } from '../../lib/core/errors';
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

    test('eigensheets: replayed ops and stored values are indexed — formulas stay uncomputed', async () => {
        const doc = new Y.Doc();
        const sheets = buildGoldenSheets();
        // A cell with a raw value and no display string, so the extracted body proves
        // the m ?? v fallback.
        sheets[0].data![1][7] = { v: VALUE_ONLY_CELL };
        seedSheetsDoc(doc, sheets, buildGoldenOps());

        const { text, warnings } = await extractCollabText('eigensheets', doc);
        expect(text).toContain('Region 1');
        expect(text).toContain(String(VALUE_ONLY_CELL));
        // The ops batch is replayed before extraction...
        expect(text).toContain(GOLDEN_OPS_EDIT);
        // ...but the index never recalcs: a valueless formula cell contributes
        // nothing rather than a full-workbook recalc inside the extract deadline.
        expect(text).not.toContain(String(GOLDEN_ROW1_TOTAL));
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
        const rich = { ct: { fa: '"pre "@', t: 'inlineStr', s: [{ v: 'Findable', bl: 1 }, { v: ' runs' }] } };
        seedSheetsDoc(
            doc,
            [{ id: 'sheet-1', name: 'Sheet1', order: 0, config: {}, celldata: [{ r: 0, c: 0, v: rich }] }],
            [],
        );
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text).toBe('Findable runs');
        doc.destroy();
    });

    // The index has always read a sheet row by row; a capped extract keeps the top rows of every column.
    test('eigensheets: cells index row by row, past the first block of rows', async () => {
        const doc = new Y.Doc();
        const cell = (r: number, c: number, v: string | number) => ({ r, c, v: { v } });
        const celldata = [
            cell(1500, 1, 'b1501'),
            cell(0, 1, 'b1'),
            cell(1, 0, 2.5),
            cell(0, 0, 'a1'),
            cell(1500, 0, 'a1501'),
        ];
        seedSheetsDoc(doc, [{ id: 'sheet-1', name: 'Sheet1', order: 0, row: 1600, column: 3, celldata }], []);
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text).toBe('a1 b1 2.5 a1501 b1501');
        doc.destroy();
    });

    test("eigensheets: a chart's title and series names index after the cells", async () => {
        const doc = new Y.Doc();
        const chart = {
            id: 'c1',
            index: 'a0',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            ...newChartSpecParts({ ...sampleChartSpec('column'), title: { text: 'Quarterly revenue' } }),
        };
        const sheet = {
            id: 'sheet-1',
            name: 'Sheet1',
            order: 0,
            config: {},
            celldata: [{ r: 0, c: 0, v: { v: 'A1' } }],
        };
        seedSheetsDoc(doc, [{ ...sheet, charts: { c1: chart } }], []);
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text.startsWith('A1 Quarterly revenue')).toBe(true);
        expect(text).toContain('Hot star');
        doc.destroy();
    });

    // A peer can store anything under a chart's id: an entry that is no record is no chart, and the cells still index.
    test('eigensheets: a stored chart entry that is no object leaves the cells indexed', async () => {
        const doc = new Y.Doc();
        const sheet = {
            id: 'sheet-1',
            name: 'Sheet1',
            order: 0,
            config: {},
            celldata: [{ r: 0, c: 0, v: { v: 'A1' } }],
        };
        const snapshot = encodeSheetsSnapshot([sheet], { computed: false });
        writeSheetsSnapshot(doc, snapshot.replace('"name":"Sheet1"', '"name":"Sheet1","charts":{"c1":null}'), null);
        const { text } = await extractCollabText('eigensheets', doc);
        expect(text).toBe('A1');
        doc.destroy();
    });

    // A book refused as too big to hold is too big to index: the 413 indexes it as nothing, where a failure would make
    // the queue extract it again on every drain.
    test('eigensheets: a workbook the book refuses answers as too large to index', async () => {
        const doc = new Y.Doc();
        const sheets = Array.from({ length: 1001 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, order: i, celldata: [] }));
        seedSheetsDoc(doc, sheets, []);
        const refused = await extractCollabText('eigensheets', doc).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(ApiError);
        expect(refused instanceof ApiError && refused.status).toBe(413);
        doc.destroy();
    });

    // Only a refusal is too large: a workbook the book cannot read, such as two tabs whose names differ only in case,
    // still fails.
    test('eigensheets: a workbook the book cannot read for another reason fails, not as too large', async () => {
        const doc = new Y.Doc();
        const sheets = ['Data', 'data'].map((name, order) => ({ id: `s${order}`, name, order, celldata: [] }));
        seedSheetsDoc(doc, sheets, []);
        const failed = await extractCollabText('eigensheets', doc).catch((error: unknown) => error);
        expect(failed).toBeInstanceOf(Error);
        expect(failed instanceof ApiError).toBe(false);
        doc.destroy();
    });

    test('the cap bounds the extracted body', async () => {
        const doc = new Y.Doc();
        const cell = 'z'.repeat(1000);
        const celldata = Array.from({ length: 500 }, (_, i) => ({ r: i, c: 0, v: { m: cell, v: cell } }));
        seedSheetsDoc(doc, [{ id: 'sheet-1', name: 'Sheet1', order: 0, config: {}, celldata }], []);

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
        const celldata = Array.from({ length: 10 }, (_, i) => ({ r: i, c: 0, v: { m: leaf, v: leaf } }));
        seedSheetsDoc(doc, [{ id: 'sheet-1', name: 'Sheet1', order: 0, config: {}, celldata }], []);

        const { text } = await extractCollabText('eigensheets', doc);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(CONTENT_INDEX_MAX_BYTES);
        // A half surrogate pair would encode as U+FFFD and break the round-trip.
        expect(Buffer.from(text, 'utf-8').toString('utf-8')).toBe(text);
        doc.destroy();
    });
});
