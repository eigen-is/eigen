import * as fs from 'node:fs';
import type { JSONContent } from '@tiptap/core';
import { getSchema } from '@tiptap/core';
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap';
import type { BandRoot, FigureAttrs } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_NORMAL_STYLE, DEFAULT_PAGE_SETUP } from '@workspace/lib/docs/eigendoc';
import { escapeHtml } from '@workspace/lib/html';
import type { BackgroundFill } from '@workspace/lib/types/background';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { VectorElement, VectorFrame, VectorRectangleElement, VectorScene } from '@workspace/lib/vector';
import {
    DEFAULT_ELEMENT_PROPS,
    DEFAULT_SCENE_META,
    DEFAULT_SHAPE_TEXT_PROPS,
    DEFAULT_TEXT_BOX_PROPS,
    FRAME_FIELDS,
    generateNKeysBetween,
    serializeBackgroundFill,
    serializeFill,
    slideExtent,
    solidFill,
    TRANSPARENT_FILL,
    textualDefaults,
    VECTOR_STYLE_DEFAULTS,
} from '@workspace/lib/vector';
import type { MathRow } from '@workspace/math';
import { readOmml, writeMathml } from '@workspace/math';
import * as Y from 'yjs';
import { commitEigendocImport } from '../../lib/document/doc';
import { docExtensions } from '../../lib/document/doc-schema';
import { toTransferableText } from '../../lib/document/transform/protocol';
import type { PackageMedia } from '../../lib/export/export-image';
import type { Mount } from '../../lib/mount';
import { parseOoxml } from '../../lib/ooxml/ooxml';
import { seedFile } from '../mount-test-helpers';
import { sampleChartParts } from './chart-parts';

// Deterministic eigendoc + eigenslides fixtures for the document-transform work
// (preview/export golden tests and the responsiveness benchmark). Everything is
// literal — no randomness, no clock — so rendered output is byte-stable across runs
// and the golden hashes in document-transform.test.ts stay valid.
//
// Two sizes, mirroring heavy-sheets.ts:
//   - buildGoldenDocJson() / buildGoldenDeckScene(): small. Deliberately over the preview
//     cap (24 blocks / 10 slides), carrying one media reference, hostile strings the
//     sanitizer must defang, and the node/element variants each renderer special-cases.
//   - buildHeavyDocJson(sections) / buildHeavyDeckScene(frames, elementsPerFrame): far
//     beyond any preview budget, size-tunable, no media — the render cost the
//     benchmark measures, not the feature coverage.

export const GOLDEN_MEDIA_NAME = 'pixel.png';
export const GOLDEN_BEYOND_CAP = 'BEYOND-PREVIEW-CAP';
const GOLDEN_DOC_XSS = '<script>alert("doc-xss")</script>';
const GOLDEN_DECK_XSS = '<p>legit body</p><script>alert("deck-xss")</script>';
const GOLDEN_DOC_LINK = 'https://example.com/report';

// The node shapes both builders lay out — a plain text block, and the list/table
// walks the renderers pay most for.
function paragraph(text: string): JSONContent {
    return { type: 'paragraph', content: [{ type: 'text', text }] };
}

function bulletList(items: string[]): JSONContent {
    return { type: 'bulletList', content: items.map((item) => ({ type: 'listItem', content: [paragraph(item)] })) };
}

function table(headers: string[], rows: string[][]): JSONContent {
    return {
        type: 'table',
        content: [
            {
                type: 'tableRow',
                content: headers.map((label) => ({ type: 'tableHeader', content: [paragraph(label)] })),
            },
            ...rows.map((cells) => ({
                type: 'tableRow',
                content: cells.map((cell) => ({ type: 'tableCell', content: [paragraph(cell)] })),
            })),
        ],
    };
}

export function buildGoldenDocJson(): JSONContent {
    const content: JSONContent[] = [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Quarterly Report' }] },
        {
            type: 'paragraph',
            content: [
                { type: 'text', text: 'Prepared by the ' },
                { type: 'text', marks: [{ type: 'bold' }], text: 'growth' },
                { type: 'text', text: ' team, with ' },
                { type: 'text', marks: [{ type: 'italic' }], text: 'notes' },
                { type: 'text', text: ' and a ' },
                { type: 'text', marks: [{ type: 'link', attrs: { href: GOLDEN_DOC_LINK } }], text: 'reference' },
                { type: 'text', text: '.' },
            ],
        },
        {
            // Figures are inline atoms, so they live inside a paragraph.
            type: 'paragraph',
            content: [
                {
                    type: 'figure',
                    attrs: {
                        mediaName: GOLDEN_MEDIA_NAME,
                        alt: 'A pixel',
                        caption: 'Figure 1 — pixel',
                        width: 320,
                        alignment: 'center',
                        layout: 'block',
                    },
                },
            ],
        },
        {
            type: 'codeBlock',
            attrs: { language: 'javascript' },
            content: [{ type: 'text', text: 'const total = items.reduce((sum, item) => sum + item.value, 0);' }],
        },
        {
            type: 'taskList',
            content: [
                { type: 'taskItem', attrs: { checked: true }, content: [paragraph('Collect the numbers')] },
                { type: 'taskItem', attrs: { checked: false }, content: [paragraph('Publish the report')] },
            ],
        },
        { type: 'blockquote', content: [paragraph('Growth is compounding.')] },
        bulletList(['North', 'South', 'East']),
        table(
            ['Region', 'Total'],
            [
                ['North', '48'],
                ['South', '65'],
            ],
        ),
        {
            // Hostile content: a literal script string plus a blocked link scheme.
            type: 'paragraph',
            content: [
                { type: 'text', text: GOLDEN_DOC_XSS },
                {
                    type: 'text',
                    marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                    text: 'click me',
                },
            ],
        },
    ];

    for (let i = 1; i <= 11; i++) {
        content.push(paragraph(`Section ${i} — recurring text.`));
    }
    // Past the 20-block preview cap: present in exports, absent from previews.
    for (let i = 1; i <= 4; i++) {
        content.push(paragraph(`${GOLDEN_BEYOND_CAP} ${i}`));
    }

    return { type: 'doc', content };
}

const HEAVY_SENTENCE = 'Revenue held across every region while costs stayed flat, so the margin picture is unchanged.';

// Each section is a heading + a marked-up paragraph, with a code block, a list and a
// table folded in on a fixed cadence — the node mix the renderers pay most for
// (lowlight highlighting, nested list/table walks), repeated `sections` times.
export function buildHeavyDocJson(sections = 300): JSONContent {
    const content: JSONContent[] = [];
    for (let i = 1; i <= sections; i++) {
        content.push({
            type: 'heading',
            attrs: { level: (i % 3) + 1 },
            content: [{ type: 'text', text: `Section ${i}` }],
        });
        content.push({
            type: 'paragraph',
            content: [
                { type: 'text', text: `${HEAVY_SENTENCE} Entry ${i} is ` },
                { type: 'text', marks: [{ type: 'bold' }], text: 'material' },
                { type: 'text', text: ' and ' },
                { type: 'text', marks: [{ type: 'italic' }], text: 'reviewed' },
                { type: 'text', text: ', see the ' },
                {
                    type: 'text',
                    marks: [{ type: 'link', attrs: { href: `${GOLDEN_DOC_LINK}/${i}` } }],
                    text: 'appendix',
                },
                { type: 'text', text: `. ${HEAVY_SENTENCE}` },
            ],
        });
        if (i % 4 === 0) {
            content.push({
                type: 'codeBlock',
                attrs: { language: 'javascript' },
                content: [
                    {
                        type: 'text',
                        text: `const total${i} = rows.filter((row) => row.region === 'North').reduce((sum, row) => sum + row.value, 0);`,
                    },
                ],
            });
        }
        if (i % 5 === 0) {
            content.push(bulletList(['North', 'South', 'East', 'West'].map((region) => `${region} ${i}`)));
        }
        if (i % 10 === 0) {
            content.push(
                table(
                    ['Region', 'Total'],
                    ['North', 'South', 'East'].map((region, row) => [region, String(i * 10 + row)]),
                ),
            );
        }
    }
    return { type: 'doc', content };
}

function marked(text: string, ...marks: NonNullable<JSONContent['marks']>): JSONContent {
    return { type: 'text', text, marks };
}

// (a+b)/2 with a red a, and the sum of i² from i = 1 to n.
export const GOLDEN_FRACTION: MathRow = [
    {
        kind: 'fraction',
        numerator: [
            { kind: 'identifier', text: 'a', color: '#C00000' },
            { kind: 'operator', text: '+' },
            { kind: 'identifier', text: 'b' },
        ],
        denominator: [{ kind: 'number', text: '2' }],
        line: 'bar',
    },
];

export const GOLDEN_SUM: MathRow = [
    {
        kind: 'nary',
        operator: '∑',
        limits: 'under',
        sub: [
            { kind: 'identifier', text: 'i' },
            { kind: 'operator', text: '=' },
            { kind: 'number', text: '1' },
        ],
        sup: [{ kind: 'identifier', text: 'n' }],
        body: [{ kind: 'scripts', base: [{ kind: 'identifier', text: 'i' }], sup: [{ kind: 'number', text: '2' }] }],
    },
];

export function equation(mathml: string, display = false): JSONContent {
    return { type: 'equation', attrs: { mathml, display, commentCardId: null } };
}

// The 108 Word equations of the math package's corpus, as the docx import reads them.
export function corpusEquations(): { row: MathRow; display: boolean }[] {
    const corpus: { omml: string; display: boolean }[] = JSON.parse(
        fs.readFileSync(
            new URL('../../../../../packages/math/src/test/fixtures/omml-corpus.json', import.meta.url),
            'utf8',
        ),
    );
    return corpus.map(({ omml, display }) => {
        const oMath = parseOoxml(omml);
        if (!oMath) throw new Error('a corpus equation does not parse');
        return { row: readOmml(oMath), display };
    });
}

// Every node and mark the docx writer maps, with each variant it special-cases. doc/docx/to-docx.test.ts holds its type
// set to the schema's, so a new node fails there until it is added here.
export function buildAllFeaturesDocJson(): JSONContent {
    const link = { type: 'link', attrs: { href: 'https://example.com/a b', title: 'Example' } };
    const cell = (type: string, attrs: Record<string, unknown>, ...content: JSONContent[]): JSONContent => ({
        type,
        attrs,
        content,
    });
    const row = (...cells: JSONContent[]): JSONContent => ({ type: 'tableRow', content: cells });
    const small = (label: string): JSONContent => ({
        type: 'table',
        content: [row(cell('tableCell', { colwidth: [150] }, paragraph(label)))],
    });
    const headings = [1, 2, 3, 4, 5, 6].map((level) => ({
        type: 'heading',
        attrs: { level, textAlign: level === 3 ? 'center' : null },
        content: [
            { type: 'text', text: `Heading ${level}` },
            ...(level === 2 ? [{ type: 'text', text: ' with ' }, marked('code()', { type: 'code' })] : []),
        ],
    }));
    const aligned = ['left', 'center', 'right', 'justify'].map((textAlign) => ({
        type: 'paragraph',
        attrs: { textAlign },
        content: [{ type: 'text', text: `Aligned ${textAlign}.` }],
    }));
    return {
        type: 'doc',
        content: [
            { type: 'title', content: [{ type: 'text', text: 'All features' }] },
            {
                type: 'subtitle',
                attrs: { textAlign: 'center' },
                content: [{ type: 'text', text: 'Every node and mark' }, marked(' in bold', { type: 'bold' })],
            },
            { type: 'tableOfContents', attrs: { levels: 3 } },
            ...headings,
            ...aligned,
            {
                type: 'paragraph',
                content: [
                    marked('bold', { type: 'bold' }),
                    marked(' italic', { type: 'italic' }),
                    marked(' underline', { type: 'underline' }),
                    marked(' strike', { type: 'strike' }),
                    { type: 'text', text: ' H' },
                    marked('2', { type: 'subscript' }),
                    { type: 'text', text: 'O, E = mc' },
                    marked('2', { type: 'superscript' }),
                    marked(' small', { type: 'small' }),
                    marked(' code()', { type: 'code' }),
                    marked(' red serif', {
                        type: 'textStyle',
                        attrs: { color: '#c00000', fontFamily: 'Source Serif 4' },
                    }),
                    marked(' hand-drawn', { type: 'textStyle', attrs: { fontFamily: 'Excalifont', caps: 'small' } }),
                    marked(' highlighted', { type: 'highlight', attrs: { color: '#fef08a' } }),
                    marked(' marked', { type: 'highlight', attrs: { color: null } }),
                    marked(' commented', { type: 'comment', attrs: { cardId: 'card-1' } }),
                    marked(
                        ' all at once',
                        { type: 'textStyle', attrs: { color: '#2563eb', fontFamily: 'JetBrains Mono', caps: 'all' } },
                        { type: 'bold' },
                        { type: 'italic' },
                        { type: 'strike' },
                        { type: 'underline' },
                        { type: 'superscript' },
                        { type: 'small' },
                        { type: 'highlight', attrs: { color: '#bbf7d0' } },
                    ),
                    { type: 'text', text: ' and ' },
                    marked('a link', link),
                    marked(' in bold', link, { type: 'bold' }),
                    { type: 'text', text: ', ' },
                    marked('a link into Eigen', { type: 'link', attrs: { href: '/contacts/team/x?contactId=a%40b' } }),
                    { type: 'text', text: '.' },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'First line\tafter a tab' },
                    { type: 'hardBreak' },
                    { type: 'text', text: 'second line' },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'A claim with a note' },
                    {
                        type: 'footnote',
                        content: [
                            {
                                type: 'paragraph',
                                content: [
                                    { type: 'text', text: 'See ' },
                                    marked('the source', link),
                                    { type: 'text', text: ', in ' },
                                    marked('bold', { type: 'bold' }),
                                    { type: 'text', text: '.' },
                                ],
                            },
                            paragraph('A second paragraph of the note.'),
                        ],
                    },
                    { type: 'text', text: '.' },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    {
                        type: 'textBox',
                        attrs: {
                            id: 'golden-box',
                            layout: 'front',
                            offsetX: 320,
                            offsetY: 0,
                            width: 200,
                            height: 80,
                            fill: '#fff2cc',
                            outline: '1.5px dashed #c00000',
                            verticalAlign: 'middle',
                            rounded: true,
                        },
                        content: [
                            {
                                type: 'paragraph',
                                attrs: { textAlign: 'center' },
                                content: [marked('A text box', { type: 'bold' })],
                            },
                            paragraph('in front of the text.'),
                        ],
                    },
                    { type: 'text', text: 'A paragraph that anchors a text box.' },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'Half the sum is ' },
                    equation(writeMathml(GOLDEN_FRACTION, '\\frac{\\textcolor{#C00000}{a}+b}{2}')),
                    { type: 'text', text: ', and the squares add up to' },
                    equation(writeMathml(GOLDEN_SUM, '\\sum_{i=1}^{n}{i^{2}}'), true),
                    { type: 'text', text: 'for every n.' },
                ],
            },
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'Page ' },
                    { type: 'pageNumber', attrs: { kind: 'page' } },
                    { type: 'text', text: ' of ' },
                    { type: 'pageNumber', attrs: { kind: 'pages' } },
                ],
            },
            { type: 'paragraph', attrs: { textAlign: 'center' } },
            { type: 'paragraph' },
            { type: 'pageBreak' },
            paragraph('After the page break.'),
            {
                type: 'bulletList',
                content: [
                    {
                        type: 'listItem',
                        content: [
                            paragraph('Bullet one, holding a list lettered from c'),
                            {
                                type: 'orderedList',
                                attrs: { start: 3, type: 'a' },
                                content: [paragraph('Nested c'), paragraph('Nested d')].map((item) => ({
                                    type: 'listItem',
                                    content: [item],
                                })),
                            },
                        ],
                    },
                    {
                        type: 'listItem',
                        content: [
                            paragraph('Bullet two'),
                            paragraph('Its second paragraph'),
                            { type: 'pageBreak' },
                            paragraph('After a break in the item'),
                        ],
                    },
                    { type: 'listItem', content: [{ type: 'paragraph' }] },
                ],
            },
            ...['Counts from one', 'Counts from one again'].map((item) => ({
                type: 'orderedList',
                attrs: { start: 1, type: null },
                content: [{ type: 'listItem', content: [paragraph(item)] }],
            })),
            {
                type: 'taskList',
                content: [
                    {
                        type: 'taskItem',
                        attrs: { checked: true },
                        content: [
                            paragraph('Done task'),
                            {
                                type: 'taskList',
                                content: [
                                    {
                                        type: 'taskItem',
                                        attrs: { checked: false },
                                        content: [paragraph('Nested open')],
                                    },
                                ],
                            },
                        ],
                    },
                    {
                        type: 'taskItem',
                        attrs: { checked: false },
                        content: [
                            paragraph('Open task'),
                            { type: 'pageBreak' },
                            paragraph('After a break in the task'),
                        ],
                    },
                ],
            },
            {
                type: 'blockquote',
                content: [
                    {
                        type: 'heading',
                        attrs: { level: 3, textAlign: null },
                        content: [{ type: 'text', text: 'Quoted' }],
                    },
                    paragraph('Quoted paragraph'),
                    { type: 'blockquote', content: [paragraph('Nested quote')] },
                    { type: 'pageBreak' },
                    paragraph('After a break in the quote'),
                ],
            },
            {
                type: 'codeBlock',
                attrs: { language: 'javascript' },
                content: [
                    {
                        type: 'text',
                        text: 'function greet(name) {\n\t/* says\n\t   hello */\n\treturn "Hello, " + name;\n}',
                    },
                ],
            },
            {
                type: 'codeBlock',
                attrs: { language: 'plaintext' },
                content: [{ type: 'text', text: 'A second code block, right after the first.' }],
            },
            { type: 'horizontalRule' },
            paragraph('After the rule.'),
            {
                type: 'table',
                content: [
                    row(
                        ...['Region', 'Q1', 'Q2', 'Note'].map((label, index) =>
                            cell('tableHeader', { colwidth: [index % 3 === 0 ? 120 : 160] }, paragraph(label)),
                        ),
                    ),
                    row(
                        cell('tableHeader', { colwidth: [120] }, paragraph('North')),
                        cell('tableCell', { colspan: 2, colwidth: [160, 160] }, paragraph('Spans two columns')),
                        cell('tableCell', { rowspan: 2, colwidth: [120] }, paragraph('Spans two rows')),
                    ),
                    row(
                        cell('tableHeader', { colwidth: [120] }, paragraph('South')),
                        cell('tableCell', { align: 'center', colwidth: [160] }, paragraph('centred')),
                        cell('tableCell', { align: 'right', colwidth: [160] }, paragraph('right')),
                    ),
                    row(
                        cell(
                            'tableCell',
                            { colspan: 2, colwidth: [120, 160] },
                            paragraph('Before a break in the cell'),
                            { type: 'pageBreak' },
                            paragraph('After it, a table that ends the cell'),
                            small('Nested'),
                        ),
                        cell('tableCell', { colwidth: [160] }, { type: 'paragraph' }),
                        cell('tableCell', { colwidth: null }, paragraph('No width')),
                    ),
                ],
            },
            small('One of two tables in a row'),
            small('Two of two'),
            // The fixture's media holds no chart drawing, so the docx writes none, and the Google Docs re-save, which predates
            // the chart, still reads the paragraph.
            {
                type: 'paragraph',
                content: [
                    { type: 'text', text: 'After the tables.' },
                    {
                        type: 'chart',
                        attrs: { ...sampleChartParts('column'), width: 480, height: 297 },
                    },
                ],
            },
            figure({ mediaName: 'chart.png', width: 320, alignment: 'left', caption: 'A chart, left', alt: 'Chart' }),
            figure({ mediaName: 'photo.jpeg', width: null, alt: 'A photo at its own size' }),
            figure({ mediaName: 'diagram.svg', width: 200, caption: 'An SVG', commentCardId: 'card-2' }),
            figure({ mediaName: 'chart.png', width: 220, layout: 'wrap-left', caption: 'Wrapped left' }),
            {
                type: 'paragraph',
                content: [
                    figureNode({ mediaName: 'photo.jpeg', width: 220, layout: 'wrap-right', caption: 'Wrapped right' }),
                    {
                        type: 'text',
                        text: `Text between the wrapped figures. ${'It runs on beside both. '.repeat(30)}`,
                    },
                ],
            },
            // The Google Docs re-save predates figures in front of and behind the text.
            {
                type: 'paragraph',
                content: [
                    figureNode({ mediaName: 'chart.png', width: 120, layout: 'front', offsetX: 400, offsetY: 6 }),
                    figureNode({ mediaName: 'diagram.svg', width: 300, layout: 'behind', offsetX: -20, offsetY: -10 }),
                    { type: 'text', text: 'Text over a figure behind it and under one in front of it.' },
                ],
            },
            {
                type: 'orderedList',
                attrs: { start: 1, type: null },
                content: [
                    {
                        type: 'listItem',
                        content: [
                            figure({ mediaName: 'chart.png', width: 160, layout: 'wrap-left' }),
                            paragraph('An item that opens with a wrapped figure.'),
                        ],
                    },
                    { type: 'listItem', content: [paragraph('The next item.')] },
                ],
            },
        ],
    };
}

function figureNode(attrs: FigureAttrs): JSONContent {
    return { type: 'figure', attrs };
}

function figure(attrs: FigureAttrs): JSONContent {
    return { type: 'paragraph', content: [figureNode(attrs)] };
}

// The all-features doc's media as the docx prep hands it over: sizes from the thumbnail Worker, an SVG beside its PNG.
// The writer never decodes a raster, so marker bytes stand in for the PNG and the JPEG.
export function buildAllFeaturesDocMedia(): PackageMedia[] {
    return [
        { name: 'chart.png', contentType: 'image/png', data: toTransferableText('chart png'), width: 800, height: 500 },
        {
            name: 'photo.jpeg',
            contentType: 'image/jpeg',
            data: toTransferableText('photo jpeg'),
            width: 4000,
            height: 3000,
        },
        {
            name: 'diagram.svg',
            contentType: 'image/svg+xml',
            data: toTransferableText(
                '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><circle cx="75" cy="75" r="70"/></svg>',
            ),
            png: toTransferableText('diagram png'),
            width: 300,
            height: 150,
        },
    ];
}

// The server's own schema reads a forged value into a sound one, so a doc is stored through one that reads none.
const storedSchema = getSchema(docExtensions());

export function seedEigendoc(doc: Y.Doc, json: JSONContent): void {
    const tempDoc = prosemirrorJSONToYDoc(storedSchema, json, 'default');
    commitEigendocImport(doc, {
        update: Y.encodeStateAsUpdate(tempDoc),
        page: DEFAULT_PAGE_SETUP,
        style: DEFAULT_NORMAL_STYLE,
    });
    tempDoc.destroy();
}

// A band as a peer writes it, through the server's whole schema, so a test can write a node a band's schema lacks.
export function seedBand(doc: Y.Doc, root: BandRoot, ...content: JSONContent[]): void {
    const band = prosemirrorJSONToYDoc(storedSchema, { type: 'doc', content }, root);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(band));
    band.destroy();
}

// A deck is a canvas of frames: one frame per slide, its elements storing frame-relative
// coordinates. The two stored fills come from the lib codec rather than hand-written JSON, so a
// codec change moves the fixture with it.
const TRANSPARENT_FILL_JSON = serializeFill(TRANSPARENT_FILL);
const SOLID_FILL_JSON = serializeFill({ type: 'solid', color: '#eef2ff', style: 'solid' });

function deckFrame(id: string, index: string, background: BackgroundFill | null): VectorFrame {
    return {
        id,
        index,
        name: '',
        ...slideExtent(DEFAULT_SCENE_META),
        background: serializeBackgroundFill(background),
        notes: '',
    };
}

function deckText(
    id: string,
    frameId: string,
    index: string,
    over: Partial<VectorRectangleElement>,
): VectorRectangleElement {
    return {
        ...DEFAULT_ELEMENT_PROPS,
        ...DEFAULT_TEXT_BOX_PROPS,
        id,
        type: 'rectangle',
        autoFit: true,
        index,
        frameId,
        x: 160,
        y: 120,
        width: 1600,
        height: 400,
        angle: 0,
        strokeColor: 'transparent',
        html: '<p>Slide</p>',
        fill: TRANSPARENT_FILL_JSON,
        corners: 'curved',
        fontFamily: 'Inter',
        fontSize: 64,
        color: '#101010',
        ...over,
    };
}

// 10 frames: the first four carry the fixture's variety (gradient background + big bold title, an
// image element, an image background, hostile content on a bare frame) and the rest pad past the
// preview's 8-page cap so the truncation marker has something to truncate.
export function buildGoldenDeckScene(): VectorScene {
    const frames: VectorFrame[] = [];
    const elements: VectorElement[] = [];
    const keys = generateNKeysBetween(null, null, 10);

    frames.push(deckFrame('frame-1', keys[0], { type: 'gradient', from: '#ffffff', to: '#dbe7ff', angle: 45 }));
    elements.push(
        deckText('el-1', 'frame-1', keys[0], {
            html: '<p>Deck <strong>title</strong></p>',
            fontSize: 96,
            fontWeight: 'bold',
            textAlign: 'center',
            verticalAlign: 'center',
        }),
    );

    frames.push(deckFrame('frame-2', keys[1], { type: 'solid', color: '#f5f5f5' }));
    elements.push({
        ...DEFAULT_ELEMENT_PROPS,
        id: 'el-2',
        type: 'image',
        index: keys[1],
        frameId: 'frame-2',
        x: 320,
        y: 200,
        width: 640,
        height: 360,
        angle: 0,
        // The border is a roughjs drawable, and roughjs reads seed 0 as "pick a random one".
        seed: 1,
        strokeColor: '#1a5fb4',
        strokeWidth: 4,
        mediaName: GOLDEN_MEDIA_NAME,
        objectFit: 'fill',
        crop: '0.1 0 0.25 0',
        flipH: true,
        flipV: false,
        corners: 'round',
    });

    frames.push(deckFrame('frame-3', keys[2], { type: 'image', mediaName: GOLDEN_MEDIA_NAME, fit: 'cover' }));
    elements.push(deckText('el-3', 'frame-3', keys[2], { html: '<p>Background image</p>', color: '#ffffff' }));

    // Hostile content: an injected script inside a rich-text body.
    frames.push(deckFrame('frame-4', keys[3], null));
    elements.push(deckText('el-4', 'frame-4', keys[3], { html: GOLDEN_DECK_XSS }));

    for (let i = 5; i <= 10; i++) {
        const beyond = i > 8 ? ` ${GOLDEN_BEYOND_CAP}` : '';
        frames.push(deckFrame(`frame-${i}`, keys[i - 1], { type: 'solid', color: '#ffffff' }));
        elements.push(
            deckText(`el-${i}`, `frame-${i}`, keys[i - 1], {
                html: `<p>Slide ${i}${beyond}</p>`,
                fill: SOLID_FILL_JSON,
                angle: i === 5 ? 15 : 0,
            }),
        );
    }

    return { elements, frames, meta: DEFAULT_SCENE_META };
}

// Rich text only — no media, so the deck renders without a seeded media/ folder. Every frame carries
// a title plus body elements laid out in a fixed grid.
export function buildHeavyDeckScene(frameCount = 60, elementsPerFrame = 6): VectorScene {
    const frames: VectorFrame[] = [];
    const elements: VectorElement[] = [];
    const keys = generateNKeysBetween(null, null, frameCount * elementsPerFrame);
    for (let f = 1; f <= frameCount; f++) {
        const frameId = `heavy-frame-${f}`;
        frames.push(
            deckFrame(frameId, keys[(f - 1) * elementsPerFrame], {
                type: 'gradient',
                from: '#ffffff',
                to: '#dbe7ff',
                angle: 45,
            }),
        );
        for (let o = 0; o < elementsPerFrame; o++) {
            elements.push(
                deckText(`heavy-el-${f}-${o}`, frameId, keys[(f - 1) * elementsPerFrame + o], {
                    x: 160 + (o % 2) * 880,
                    y: 120 + Math.floor(o / 2) * 300,
                    width: 800,
                    height: 260,
                    html:
                        o === 0
                            ? `<p>Slide ${f} — <strong>heavy deck</strong></p>`
                            : `<p>${HEAVY_SENTENCE} Point ${o} of slide ${f}.</p>`,
                    fontSize: o === 0 ? 96 : 40,
                    fontWeight: o === 0 ? 'bold' : 'normal',
                    fill: o % 3 === 0 ? SOLID_FILL_JSON : TRANSPARENT_FILL_JSON,
                }),
            );
        }
    }
    return { elements, frames, meta: DEFAULT_SCENE_META };
}

// A follow-up edit in its own transaction, the way an editor session writes one, so
// data.db carries a real update-row history instead of a single consolidated blob.
export function editGoldenDeckTitle(doc: Y.Doc, text: string): void {
    doc.transact(() => {
        const title = doc.getMap('elements').get('el-1');
        if (title instanceof Y.Map) title.set('html', `<p>${text}</p>`);
    });
}

// Media lives in the container's media/ folder, exactly where a real upload lands.
export async function seedDocumentMedia(
    mount: Mount,
    drivePath: DrivePath,
    name: string,
    bytes: Uint8Array,
    mimeType = 'image/png',
): Promise<string> {
    const mediaFolder = await mount.getChildByName(drivePath.id, 'media');
    if (!mediaFolder) throw new Error(`${drivePath.name}: media folder missing`);
    return seedFile(mount, mediaFolder.id, name, mimeType, bytes.byteLength, bytes);
}

// Deterministic eigenvector fixture for the transform work (preview round-trip and
// search extraction). Mirrors the deck fixture idiom: literal fields, fixed seeds and
// fractional indices, one media reference, one rich-text box plus a bound arrow with a
// label — the two sources the extractor joins. Every type the serializer special-cases
// appears once (shape, ellipse, rich text, freedraw, line, bound labelled arrow, image).
export const GOLDEN_VECTOR_TEXT = 'Vector <sketch>';
export const GOLDEN_VECTOR_LABEL = 'Bound label';

export function buildGoldenVectorScene(): VectorScene {
    // Sketched throughout: the shared table's roughness is the reader's 0, so the fixture states the
    // host's own value once.
    const base = { ...DEFAULT_ELEMENT_PROPS, angle: 0, roughness: 1 };
    // The fill codec's transparent solid — what every element painted before `fill` existed.
    const filled = { fill: solidFill('transparent') } as const;
    // The shapes hold no text, as every shape drawn before shapes held text.
    const noText = textualDefaults(VECTOR_STYLE_DEFAULTS, DEFAULT_SHAPE_TEXT_PROPS);
    const elements: VectorElement[] = [
        {
            ...base,
            ...filled,
            ...noText,
            id: 'v-rect',
            type: 'rectangle',
            x: 0,
            y: 0,
            width: 100,
            height: 60,
            seed: 1,
            index: 'a0',
            corners: 'straight',
            autoFit: false,
        },
        {
            ...base,
            ...filled,
            ...noText,
            id: 'v-ellipse',
            type: 'ellipse',
            x: 140,
            y: 0,
            width: 80,
            height: 80,
            seed: 2,
            index: 'a1',
        },
        {
            ...base,
            ...filled,
            id: 'v-text',
            type: 'rectangle',
            autoFit: true,
            x: 0,
            y: 100,
            width: 160,
            height: 50,
            seed: 10,
            index: 'a2',
            // The XSS payload rides in as escaped markup, the way the editor stores it: the
            // search collector must strip the <p> back off and the export must keep it escaped.
            html: `<p>${escapeHtml(GOLDEN_VECTOR_TEXT)}</p>`,
            corners: 'straight',
            fontSize: 20,
            fontFamily: 'Excalifont',
            fontWeight: 'normal',
            fontStyle: 'normal',
            textDecoration: 'none',
            textAlign: 'left',
            verticalAlign: 'top',
            color: '#1e1e1e',
            letterSpacing: 0,
            lineHeight: 1.2,
            padding: 0,
        },
        {
            ...base,
            ...filled,
            id: 'v-freedraw',
            type: 'freedraw',
            x: 0,
            y: 180,
            width: 60,
            height: 20,
            seed: 4,
            index: 'a3',
            roundness: 'sharp',
            points: '[[0,0],[15,10],[30,4],[45,18],[60,8]]',
            pressures: '',
            simulatePressure: true,
        },
        {
            ...base,
            ...filled,
            id: 'v-line',
            type: 'line',
            x: 140,
            y: 180,
            width: 100,
            height: 40,
            seed: 5,
            index: 'a4',
            roundness: 'sharp',
            points: '[[0,0],[100,0],[100,40]]',
            pressures: '',
            simulatePressure: true,
        },
        {
            ...base,
            id: 'v-arrow',
            type: 'arrow',
            elbow: false,
            fixedSegments: '',
            x: 0,
            y: 260,
            width: 120,
            height: 0,
            seed: 6,
            index: 'a5',
            roundness: 'sharp',
            points: '[[0,0],[120,0]]',
            startArrowhead: 'none',
            endArrowhead: 'triangle',
            startBinding: '{"elementId":"v-rect","fixedPoint":[1,0.5]}',
            endBinding: '{"elementId":"v-ellipse","fixedPoint":[0,0.5]}',
            text: GOLDEN_VECTOR_LABEL,
            fontSize: 20,
            fontFamily: 'Excalifont',
            labelWidth: 90,
        },
        {
            ...base,
            id: 'v-image',
            type: 'image',
            x: 0,
            y: 340,
            width: 120,
            height: 120,
            seed: 11,
            index: 'a6',
            mediaName: GOLDEN_MEDIA_NAME,
            corners: 'round',
            objectFit: 'contain',
            crop: '',
            flipH: false,
            flipV: false,
        },
        // A bound elbow arrow (no label) — its orthogonal route is DERIVED at render time, so preview
        // and export exercise the server-side elbowRoute path end-to-end.
        {
            ...base,
            id: 'v-elbow',
            type: 'arrow',
            elbow: true,
            fixedSegments: '',
            x: 50,
            y: 66,
            width: 130,
            height: 20,
            seed: 8,
            index: 'a7',
            roundness: 'sharp',
            points: '[[0,0],[130,20]]',
            startArrowhead: 'none',
            endArrowhead: 'arrow',
            startBinding: '{"elementId":"v-rect","fixedPoint":[0.5,1]}',
            endBinding: '{"elementId":"v-ellipse","fixedPoint":[0.5,1]}',
            text: '',
            fontSize: 20,
            fontFamily: 'Excalifont',
            labelWidth: 0,
        },
        // A gradient fill painted through the hachure sketch: phase 0 proved WeasyPrint honors an
        // SVG linearGradient as `stroke=` on the fill-sketch paths, but ONLY when the <defs> lives
        // inside the element's own <svg>. The export golden is what keeps that true.
        {
            ...base,
            ...noText,
            id: 'v-gradient',
            type: 'rectangle',
            x: 260,
            y: 340,
            width: 120,
            height: 80,
            seed: 9,
            index: 'a8',
            corners: 'curved',
            autoFit: false,
            fill: serializeFill({ type: 'gradient', from: '#e60076', to: '#2563eb', angle: 45, style: 'hachure' }),
        },
    ];
    return { elements, frames: [], meta: DEFAULT_SCENE_META };
}

// Write a VectorScene into a Y.Doc the way lib's write-vector.ts persists one: a per-element Y.Map under
// `elements`, a per-frame Y.Map under `frames`, and the `meta` root. read-vector reads only the
// whitelisted keys, so setting every own field is safe.
export function seedVectorDoc(doc: Y.Doc, scene: VectorScene): void {
    doc.transact(() => {
        const elementsMap = doc.getMap('elements');
        const framesMap = doc.getMap('frames');
        const metaMap = doc.getMap('meta');
        for (const element of scene.elements) {
            const yElement = new Y.Map<unknown>();
            for (const [field, value] of Object.entries(element)) yElement.set(field, value);
            elementsMap.set(element.id, yElement);
        }
        for (const frame of scene.frames) {
            const yFrame = new Y.Map<unknown>();
            // width/height come from the deck's page in meta, never a frame's own keys — FRAME_FIELDS is the allow-list.
            for (const field of FRAME_FIELDS) yFrame.set(field, frameField(frame, field));
            framesMap.set(frame.id, yFrame);
        }
        for (const [key, value] of Object.entries(scene.meta)) metaMap.set(key, value);
    });
}

function frameField(frame: VectorFrame, field: string): string {
    switch (field) {
        case 'id':
            return frame.id;
        case 'index':
            return frame.index;
        case 'name':
            return frame.name;
        case 'background':
            return frame.background;
        case 'notes':
            return frame.notes;
        default:
            throw new Error(`unknown frame field: ${field}`);
    }
}

// A deck and a drawing are the same document; the alias keeps the call sites readable.
export const seedDeckDoc = seedVectorDoc;
