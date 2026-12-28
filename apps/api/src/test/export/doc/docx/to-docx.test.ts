import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { posix } from 'node:path';
import type { JSONContent } from '@tiptap/core';
import { sampleChartSpec } from '@workspace/lib/charts';
import type { NormalStyle, PageSetup } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_NORMAL_STYLE, DEFAULT_PAGE_SETUP, readOutline } from '@workspace/lib/docs/eigendoc';
import { serializeFill } from '@workspace/lib/vector';
import type { MathRow } from '@workspace/math';
import { MATH_LIMITS, MATHML_NAMESPACE, readOmml, writeMathml } from '@workspace/math';
import type { XmlElement } from '../../../../lib/core/xml';
import { parseXml, xmlAttr, xmlChild, xmlChildren, xmlElements, xmlText } from '../../../../lib/core/xml';
import type { ZipReader } from '../../../../lib/core/zip';
import { openZip } from '../../../../lib/core/zip';
import type { EigendocBands } from '../../../../lib/document/doc';
import { docSchema } from '../../../../lib/document/doc-schema';
import { cssPt, LIST_LEVEL, QUOTE_LOOK, twips } from '../../../../lib/document/looks';
import { proseValue, proseValueIfSet } from '../../../../lib/document/prose-css';
import type { ExportMedia, TransformWarning } from '../../../../lib/document/transform/protocol';
import { lossCounter, toTransferableText } from '../../../../lib/document/transform/protocol';
import { sfntTables } from '../../../../lib/export/doc/docx/fonts';
import { writeDocx } from '../../../../lib/export/doc/docx/to-docx';
import { FONT_FILES } from '../../../../lib/export/doc/font-files';
import type { DrawingTheme } from '../../../../lib/ooxml/drawingml';
import { IDENTITY_COLOR_MAP } from '../../../../lib/ooxml/drawingml';
import { A_NS, C_NS, EMU_PER_PX, parseOoxml } from '../../../../lib/ooxml/ooxml';
import { CHART_CONTENT_TYPE, readChart } from '../../../../lib/ooxml/ooxml-chart';
import { seriesIdsByPlace } from '../../../../scripts/office-audit';
import { sampleChartParts } from '../../../fixtures/chart-parts';
import { embeddedWorkbookOf, refsAgainstCells } from '../../../fixtures/chart-workbook';
import {
    buildAllFeaturesDocJson,
    buildAllFeaturesDocMedia,
    corpusEquations,
    equation,
    GOLDEN_FRACTION,
    GOLDEN_SUM,
} from '../../../fixtures/golden-documents';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

// U+FFFE, which XML can't hold; the formatter would unescape it into an invisible literal.
const NONCHARACTER = String.fromCharCode(0xfffe);

const schema = docSchema();

// Every doc gets the all-features media; the writer embeds only what a figure shows.
function docx(
    json: JSONContent,
    publicOrigin?: string,
    media = buildAllFeaturesDocMedia(),
    page: PageSetup = DEFAULT_PAGE_SETUP,
    bands: EigendocBands = {},
    normal: NormalStyle = DEFAULT_NORMAL_STYLE,
): Uint8Array {
    return writeDocx(
        { json, bands, page, style: normal },
        { title: 'Report.eigendoc', media, publicOrigin, lost: () => {} },
    );
}

// What the writer counted as left out or drawn simpler, the export's warnings.
function lossesOf(json: JSONContent, media = buildAllFeaturesDocMedia()): TransformWarning[] {
    const losses = lossCounter();
    writeDocx(
        { json, bands: {}, page: DEFAULT_PAGE_SETUP, style: DEFAULT_NORMAL_STYLE },
        { title: 'Report.eigendoc', media, lost: losses.lost },
    );
    return losses.warnings();
}

async function unzip(
    json: JSONContent,
    publicOrigin?: string,
    media?: ExportMedia[],
    page?: PageSetup,
    bands?: EigendocBands,
): Promise<ZipReader> {
    return openZip(await docx(json, publicOrigin, media, page, bands));
}

function entryText(zip: ZipReader, path: string): string | undefined {
    const data = zip.read(path);
    return data && new TextDecoder().decode(data);
}

async function part(zip: ZipReader, path: string): Promise<XmlElement> {
    const text = entryText(zip, path);
    const root = text === undefined ? null : parseXml(text);
    if (!root) throw new Error(`${path} missing or blank`);
    return root;
}

async function bodyOf(
    json: JSONContent,
    publicOrigin?: string,
    media?: ExportMedia[],
    page?: PageSetup,
): Promise<XmlElement> {
    const body = xmlChild(await part(await unzip(json, publicOrigin, media, page), 'word/document.xml'), W, 'body');
    if (!body) throw new Error('no w:body');
    return body;
}

function elementsOf(root: XmlElement): XmlElement[] {
    return [root, ...xmlElements(root).flatMap(elementsOf)];
}

function descendants(root: XmlElement, ns: string, local: string): XmlElement[] {
    return elementsOf(root).filter((element) => element !== root && element.ns === ns && element.local === local);
}

// Every r:id and r:embed, whatever element carries it.
function relationshipRefs(root: XmlElement): string[] {
    return elementsOf(root).flatMap((element) =>
        Object.entries(element.attributeNs)
            .filter(([, ns]) => ns === R)
            .map(([name]) => element.attributes[name] ?? ''),
    );
}

function only<T>(items: T[]): T {
    expect(items).toHaveLength(1);
    const [item] = items;
    if (item === undefined) throw new Error('expected one item');
    return item;
}

function w(element: XmlElement | undefined, local: string): string | undefined {
    return element && xmlAttr(element, W, local);
}

function child(element: XmlElement | undefined, local: string): XmlElement | undefined {
    return element && xmlChild(element, W, local);
}

function texts(element: XmlElement): string {
    return descendants(element, W, 't').map(xmlText).join('');
}

// An element's children as local names, the shape the per-node tests compare.
function shape(element: XmlElement): string[] {
    return xmlElements(element).map((e) => e.local);
}

// An element as XML, names as written and namespace declarations left out: the exact-XML oracle. WordprocessingML
// holds text only in leaves, so text before elements loses nothing.
function xmlOf(element: XmlElement | undefined): string {
    if (!element) return '';
    const attributes = Object.entries(element.attributes)
        .filter(([name]) => name !== 'xmlns' && !name.startsWith('xmlns:'))
        .map(([name, value]) => ` ${name}="${value}"`)
        .join('');
    const content = xmlText(element) + xmlElements(element).map(xmlOf).join('');
    return content ? `<${element.name}${attributes}>${content}</${element.name}>` : `<${element.name}${attributes}/>`;
}

async function paragraphsOf(json: JSONContent): Promise<string[]> {
    return xmlChildren(await bodyOf(json), W, 'p').map(xmlOf);
}

// The body's blocks as exact XML, the section properties left out.
async function blocksOf(json: JSONContent, media?: ExportMedia[]): Promise<string[]> {
    return xmlElements(await bodyOf(json, undefined, media))
        .filter((element) => element.local !== 'sectPr')
        .map(xmlOf);
}

async function numberingOf(json: JSONContent): Promise<XmlElement> {
    return part(await unzip(json), 'word/numbering.xml');
}

function doc(...content: JSONContent[]): JSONContent {
    return { type: 'doc', content };
}

function p(...content: JSONContent[]): JSONContent {
    return { type: 'paragraph', content };
}

function text(value: string, ...marks: NonNullable<JSONContent['marks']>): JSONContent {
    return { type: 'text', text: value, marks };
}

function ul(...items: JSONContent[]): JSONContent {
    return { type: 'bulletList', content: items };
}

function ol(attrs: Record<string, unknown>, ...items: JSONContent[]): JSONContent {
    return { type: 'orderedList', attrs, content: items };
}

function li(...content: JSONContent[]): JSONContent {
    return { type: 'listItem', content };
}

function tasks(...items: JSONContent[]): JSONContent {
    return { type: 'taskList', content: items };
}

function task(checked: boolean, ...content: JSONContent[]): JSONContent {
    return { type: 'taskItem', attrs: { checked }, content };
}

function quote(...content: JSONContent[]): JSONContent {
    return { type: 'blockquote', content };
}

function code(value: string, language: string | null = null): JSONContent {
    return { type: 'codeBlock', attrs: { language }, content: [text(value)] };
}

function heading(level: number, ...content: JSONContent[]): JSONContent {
    return { type: 'heading', attrs: { level }, content };
}

function table(...rows: JSONContent[]): JSONContent {
    return { type: 'table', content: rows };
}

function tr(...cells: JSONContent[]): JSONContent {
    return { type: 'tableRow', content: cells };
}

function td(attrs: Record<string, unknown>, ...content: JSONContent[]): JSONContent {
    return { type: 'tableCell', attrs, content };
}

function th(attrs: Record<string, unknown>, ...content: JSONContent[]): JSONContent {
    return { type: 'tableHeader', attrs, content };
}

const RULE: JSONContent = { type: 'horizontalRule' };
const PAGE_BREAK: JSONContent = { type: 'pageBreak' };
const PAGE_BREAK_XML = '<w:p><w:pPr><w:pStyle w:val="PageBreak"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>';

// The run one plain text writes.
function run(value: string): string {
    return `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
}

function typesIn(json: JSONContent, nodes = new Set<string>(), marks = new Set<string>()) {
    if (json.type) nodes.add(json.type);
    for (const mark of json.marks ?? []) marks.add(mark.type);
    for (const node of json.content ?? []) typesIn(node, nodes, marks);
    return { nodes, marks };
}

async function styles(json: JSONContent = doc(p(text('x')))): Promise<Map<string, XmlElement>> {
    const root = await part(await unzip(json), 'word/styles.xml');
    return new Map(xmlChildren(root, W, 'style').map((style) => [w(style, 'styleId') ?? '', style]));
}

function style(all: Map<string, XmlElement>, id: string): XmlElement {
    const found = all.get(id);
    if (!found) throw new Error(`no style ${id}`);
    return found;
}

describe('docx writer — schema coverage', () => {
    test('the all-features doc is a valid doc holding every node and mark of the schema', () => {
        const json = buildAllFeaturesDocJson();
        schema.nodeFromJSON(json).check();
        const { nodes, marks } = typesIn(json);

        expect([...nodes].sort()).toEqual(Object.keys(schema.nodes).sort());
        expect([...marks].sort()).toEqual(Object.keys(schema.marks).sort());
    });

    test('the all-features doc exports', async () => {
        expect((await docx(buildAllFeaturesDocJson())).byteLength).toBeGreaterThan(0);
    });

    test('an unknown node or mark throws, as the HTML export does', () => {
        expect(() => docx(doc({ type: 'mystery' }))).toThrow('no docx mapping for mystery');
        expect(() => docx(doc(p(text('x', { type: 'glow' }))))).toThrow('no docx mapping for glow');
    });
});

describe('docx writer — package', () => {
    const PARTS = [
        '[Content_Types].xml',
        '_rels/.rels',
        'docProps/core.xml',
        'word/document.xml',
        'word/_rels/document.xml.rels',
        'word/footnotes.xml',
        'word/_rels/footnotes.xml.rels',
        'word/styles.xml',
        'word/numbering.xml',
        'word/settings.xml',
        'word/fontTable.xml',
        'word/_rels/fontTable.xml.rels',
        'word/charts/chart1.xml',
        'word/charts/_rels/chart1.xml.rels',
    ];
    // The all-features doc's chart's numbers.
    const WORKBOOK = 'word/embeddings/Microsoft_Excel_Worksheet1.xlsx';
    // The all-features doc's chart picture, photo and SVG, numbered as the figures first show them.
    const MEDIA_PARTS = ['word/media/image1.png', 'word/media/image2.jpeg', 'word/media/image3.png'];
    // The eight faces its runs draw in.
    const FONT_PARTS = Array.from({ length: 8 }, (_, i) => `word/fonts/font${i + 1}.odttf`);

    test('every part is written, parses and has a content type', async () => {
        const zip = await unzip(buildAllFeaturesDocJson());
        const paths = zip.names();
        expect(paths.sort()).toEqual(
            [...PARTS, ...MEDIA_PARTS, 'word/media/image3.svg', ...FONT_PARTS, WORKBOOK].sort(),
        );

        const types = await part(zip, '[Content_Types].xml');
        const defaults = new Set(xmlChildren(types, CONTENT_TYPES, 'Default').map((d) => xmlAttr(d, '', 'Extension')));
        const overrides = new Map(
            xmlChildren(types, CONTENT_TYPES, 'Override').map((o) => [
                xmlAttr(o, '', 'PartName'),
                xmlAttr(o, '', 'ContentType'),
            ]),
        );
        expect([...defaults].sort()).toEqual(['jpeg', 'odttf', 'png', 'rels', 'svg', 'xlsx', 'xml']);
        for (const path of paths) {
            if (!MEDIA_PARTS.includes(path) && !FONT_PARTS.includes(path) && path !== WORKBOOK) await part(zip, path);
            expect(overrides.has(`/${path}`) || defaults.has(path.split('.').pop())).toBe(true);
        }
        const wml = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
        expect(Object.fromEntries(overrides)).toEqual({
            '/docProps/core.xml': 'application/vnd.openxmlformats-package.core-properties+xml',
            '/word/document.xml': `${wml}.document.main+xml`,
            '/word/footnotes.xml': `${wml}.footnotes+xml`,
            '/word/styles.xml': `${wml}.styles+xml`,
            '/word/numbering.xml': `${wml}.numbering+xml`,
            '/word/settings.xml': `${wml}.settings+xml`,
            '/word/fontTable.xml': `${wml}.fontTable+xml`,
            '/word/charts/chart1.xml': CHART_CONTENT_TYPE,
        });
    });

    test('every relationship resolves, and every id the parts use is a relationship', async () => {
        const zip = await unzip(buildAllFeaturesDocJson());
        for (const relsPath of PARTS.filter((path) => path.endsWith('.rels'))) {
            const folder = relsPath.replace(/_rels\/[^/]*$/, '');
            const source = relsPath.replace('_rels/', '').replace(/\.rels$/, '');
            const relationships = xmlChildren(await part(zip, relsPath), RELS, 'Relationship');
            const ids = new Set(relationships.map((rel) => xmlAttr(rel, '', 'Id')));
            expect(ids.size).toBe(relationships.length);
            for (const rel of relationships) {
                if (xmlAttr(rel, '', 'TargetMode') === 'External') continue;
                expect(zip.names()).toContain(posix.normalize(`${folder}${xmlAttr(rel, '', 'Target')}`));
            }
            if (!source) continue;
            for (const id of relationshipRefs(await part(zip, source))) expect(ids).toContain(id);
        }
    });

    test('every style, numbering and drawing id the document uses is defined once', async () => {
        const zip = await unzip(buildAllFeaturesDocJson());
        const document = await part(zip, 'word/document.xml');
        const notes = await part(zip, 'word/footnotes.xml');
        const stylesRoot = await part(zip, 'word/styles.xml');
        const styleIds = xmlChildren(stylesRoot, W, 'style').map((s) => w(s, 'styleId'));
        expect(new Set(styleIds).size).toBe(styleIds.length);

        const referenced = [
            ...[document, notes].flatMap((root) => [
                ...descendants(root, W, 'pStyle'),
                ...descendants(root, W, 'rStyle'),
            ]),
            ...descendants(stylesRoot, W, 'basedOn'),
            ...descendants(stylesRoot, W, 'next'),
        ].map((e) => w(e, 'val'));
        expect(referenced.length).toBeGreaterThan(0);
        for (const id of referenced) expect(styleIds).toContain(id);

        const numbering = await part(zip, 'word/numbering.xml');
        const numIds = xmlChildren(numbering, W, 'num').map((n) => w(n, 'numId'));
        expect(new Set(numIds).size).toBe(numIds.length);
        const used = descendants(document, W, 'numId');
        expect(used.length).toBeGreaterThan(0);
        for (const numId of used) expect(numIds).toContain(w(numId, 'val'));
        const abstractNumIds = xmlChildren(numbering, W, 'abstractNum').map((a) => w(a, 'abstractNumId'));
        expect(new Set(abstractNumIds).size).toBe(abstractNumIds.length);
        for (const num of xmlChildren(numbering, W, 'num')) {
            expect(abstractNumIds).toContain(w(child(num, 'abstractNumId'), 'val'));
        }

        const docPrIds = descendants(
            document,
            'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
            'docPr',
        ).map((docPr) => xmlAttr(docPr, '', 'id'));
        expect(new Set(docPrIds).size).toBe(docPrIds.length);
    });

    test('every part declares the namespaces its root and attributes use, and marks w14 ignorable', async () => {
        const zip = await unzip(buildAllFeaturesDocJson());
        const roots = await Promise.all(
            PARTS.map(async (path) => {
                const { name, attributes } = await part(zip, path);
                return [path, name, attributes];
            }),
        );
        const wml = { 'xmlns:w': W };
        const document = {
            'xmlns:w': W,
            'xmlns:r': R,
            'xmlns:wp': WP,
            'xmlns:a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
            'xmlns:pic': 'http://schemas.openxmlformats.org/drawingml/2006/picture',
            'xmlns:wps': 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
            'xmlns:w14': 'http://schemas.microsoft.com/office/word/2010/wordml',
            'xmlns:mc': 'http://schemas.openxmlformats.org/markup-compatibility/2006',
            'xmlns:m': 'http://schemas.openxmlformats.org/officeDocument/2006/math',
            'mc:Ignorable': 'w14',
        };
        expect(roots).toEqual([
            ['[Content_Types].xml', 'Types', { xmlns: CONTENT_TYPES }],
            ['_rels/.rels', 'Relationships', { xmlns: RELS }],
            [
                'docProps/core.xml',
                'cp:coreProperties',
                {
                    'xmlns:cp': 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
                    'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
                },
            ],
            ['word/document.xml', 'w:document', document],
            ['word/_rels/document.xml.rels', 'Relationships', { xmlns: RELS }],
            ['word/footnotes.xml', 'w:footnotes', document],
            ['word/_rels/footnotes.xml.rels', 'Relationships', { xmlns: RELS }],
            ['word/styles.xml', 'w:styles', wml],
            ['word/numbering.xml', 'w:numbering', wml],
            ['word/settings.xml', 'w:settings', wml],
            ['word/fontTable.xml', 'w:fonts', { 'xmlns:w': W, 'xmlns:r': R }],
            ['word/_rels/fontTable.xml.rels', 'Relationships', { xmlns: RELS }],
            [
                'word/charts/chart1.xml',
                'c:chartSpace',
                { 'xmlns:c': C_NS, 'xmlns:a': document['xmlns:a'], 'xmlns:r': R },
            ],
            ['word/charts/_rels/chart1.xml.rels', 'Relationships', { xmlns: RELS }],
        ]);
    });

    test('the same doc exports to the same bytes', async () => {
        const [first, second] = await Promise.all([docx(buildAllFeaturesDocJson()), docx(buildAllFeaturesDocJson())]);
        expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    });

    test('the title is the name without its extension', async () => {
        const core = await part(await unzip(doc(p(text('x')))), 'docProps/core.xml');
        expect(xmlText(only(xmlChildren(core, 'http://purl.org/dc/elements/1.1/', 'title')))).toBe('Report');
    });

    test('settings open the file in Word 2013+ mode with its fonts, whole, and the font table lists the Eigen fonts', async () => {
        const zip = await unzip(doc(p(text('x'))));
        const settings = await part(zip, 'word/settings.xml');
        expect(shape(settings)).toEqual(['embedTrueTypeFonts', 'defaultTabStop', 'compat']);
        expect(w(child(settings, 'defaultTabStop'), 'val')).toBe('720');
        const compat = only(descendants(settings, W, 'compatSetting'));
        expect([w(compat, 'name'), w(compat, 'val')]).toEqual(['compatibilityMode', '15']);

        const fonts = xmlChildren(await part(zip, 'word/fontTable.xml'), W, 'font');
        expect(
            fonts.map((font) => [w(font, 'name'), w(child(font, 'family'), 'val'), w(child(font, 'pitch'), 'val')]),
        ).toEqual([
            ['Inter', 'swiss', 'variable'],
            ['Source Serif 4', 'roman', 'variable'],
            ['JetBrains Mono', 'modern', 'fixed'],
            ['Excalifont', 'script', 'variable'],
        ]);
    });
});

describe('docx writer — text', () => {
    test('tabs and line breaks become w:tab and w:br, and no character is lost', async () => {
        const run = only(descendants(await bodyOf(doc(p(text('a\tb\u000Bc\nd\r\ne')))), W, 'r'));
        expect(shape(run)).toEqual(['t', 'tab', 't', 'br', 't', 'br', 't', 'br', 't']);
        expect(texts(run)).toBe('abcde');
    });

    test('a character XML cannot hold vanishes, leading spaces stay', async () => {
        const run = only(descendants(await bodyOf(doc(p(text(`  lead\u0001ing${NONCHARACTER}`)))), W, 'r'));
        const t = only(xmlChildren(run, W, 't'));
        expect(xmlText(t)).toBe('  leading');
        expect(t.attributes['xml:space']).toBe('preserve');
    });

    test('a hard break is a run holding w:br', async () => {
        const body = await bodyOf(doc(p(text('a'), { type: 'hardBreak' }, text('b'))));
        expect(descendants(body, W, 'r').map(shape)).toEqual([['t'], ['br'], ['t']]);
    });

    // The Yjs binding keeps no mark on an atom, so one a fresh doc still holds is never written either.
    test('a page number is a complex PAGE field, a page count a NUMPAGES one, each caching 1 in runs of no marks', async () => {
        const page = (kind: unknown, ...marks: NonNullable<JSONContent['marks']>): JSONContent => ({
            type: 'pageNumber',
            attrs: { kind },
            marks,
        });
        // Google Docs leaves a w:fldSimple PAGE in the body blank.
        const field = (instr: string) =>
            '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
            `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
            run('1') +
            '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
        expect(
            await paragraphsOf(doc(p(text('Page '), page('page', { type: 'bold' }), text(' of '), page('pages')))),
        ).toEqual([`<w:p>${run('Page ')}${field('PAGE')}${run(' of ')}${field('NUMPAGES')}</w:p>`]);
        expect(await paragraphsOf(doc(p(page('chapter'))))).toEqual([`<w:p>${field('PAGE')}</w:p>`]);
    });
});

describe('docx writer — footnotes', () => {
    const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
    const note = (...paragraphs: JSONContent[]): JSONContent => ({ type: 'footnote', content: paragraphs });
    const REFERENCE = (id: number) =>
        `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
    // Word's number at the note, then a space.
    const NUMBER = `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>${run(' ')}`;
    const TEXT = '<w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>';

    async function notesOf(json: JSONContent): Promise<string[]> {
        return xmlChildren(await part(await unzip(json), 'word/footnotes.xml'), W, 'footnote').map(xmlOf);
    }

    test('a reference is a footnoteReference run, numbered 1, 2, 3 as met', async () => {
        expect(await paragraphsOf(doc(p(text('Claim'), note(p(text('A'))), text('.')), p(note(p(text('B'))))))).toEqual(
            [`<w:p>${run('Claim')}${REFERENCE(1)}${run('.')}</w:p>`, `<w:p>${REFERENCE(2)}</w:p>`],
        );
    });

    // Word's two separators, -1 and 0, then each note in FootnoteText, its number opening its first paragraph.
    test("footnotes.xml holds Word's separators and each note's paragraphs, marks kept, a nested note as its text", async () => {
        const nested = note(p(text('nested')));
        const json = doc(
            p(text('Claim'), note(p(text('See '), text('Smith', { type: 'bold' })), p(text('Two'), nested))),
            p(text('Again'), note(p())),
        );
        const separator = (type: string, id: number) =>
            `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${type}/></w:r></w:p></w:footnote>`;
        expect(await notesOf(json)).toEqual([
            separator('separator', -1),
            separator('continuationSeparator', 0),
            `<w:footnote w:id="1"><w:p>${TEXT}${NUMBER}${run('See ')}<w:r><w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">Smith</w:t></w:r></w:p><w:p>${TEXT}${run('Two')}${run(' ')}${run('nested')}</w:p></w:footnote>`,
            `<w:footnote w:id="2"><w:p>${TEXT}${NUMBER}</w:p></w:footnote>`,
        ]);
    });

    // Every paragraph of a note is Footnote Text, an image's own paragraph too, or it would draw at the Normal's spacing.
    test("a note's image paragraph and the text around it are Footnote Text", async () => {
        const chart = { type: 'figure', attrs: { mediaName: 'chart.png', width: 100 } };
        const zip = await unzip(doc(p(text('Claim'), note(p(text('See'), chart, text('here'))))));
        const paragraphs = xmlChildren(await part(zip, 'word/footnotes.xml'), W, 'footnote')
            .slice(2)
            .flatMap((footnote) => xmlChildren(footnote, W, 'p'));
        expect(paragraphs.length).toBe(3);
        for (const paragraph of paragraphs) expect(xmlOf(paragraph)).toContain('<w:pStyle w:val="FootnoteText"/>');
    });

    test('the notes part has its content type, a document relationship and its separators named in the settings', async () => {
        const zip = await unzip(doc(p(text('Claim'), note(p(text('A'))))));
        const types = await part(zip, '[Content_Types].xml');
        const override = xmlChildren(types, CONTENT_TYPES, 'Override').find(
            (o) => xmlAttr(o, '', 'PartName') === '/word/footnotes.xml',
        );
        expect(override && xmlAttr(override, '', 'ContentType')).toBe(`${WML}.footnotes+xml`);
        const rels = xmlChildren(await part(zip, 'word/_rels/document.xml.rels'), RELS, 'Relationship');
        expect(
            rels.filter((rel) => xmlAttr(rel, '', 'Target') === 'footnotes.xml').map((rel) => xmlAttr(rel, '', 'Type')),
        ).toEqual([`${R}/footnotes`]);
        const settings = await part(zip, 'word/settings.xml');
        expect(xmlOf(child(settings, 'footnotePr'))).toBe(
            '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>',
        );
        // In CT_Settings' order: after the tab stop, before compat.
        expect(xmlElements(settings).map((element) => element.local)).toEqual([
            'embedTrueTypeFonts',
            'defaultTabStop',
            'footnotePr',
            'compat',
        ]);
        // The note's namespaces are the document's, m: included, as a note may hold an equation.
        expect((await part(zip, 'word/footnotes.xml')).attributes).toEqual(
            (await part(zip, 'word/document.xml')).attributes,
        );
    });

    test('a doc without notes writes no notes part and names no separators', async () => {
        const zip = await unzip(doc(p(text('Body'))));
        expect(zip.entry('word/footnotes.xml')).toBeUndefined();
        expect(child(await part(zip, 'word/settings.xml'), 'footnotePr')).toBeUndefined();
    });

    // As a band's: the image file is the package's, each part relates to it through its own rels.
    test("a note's link and image resolve through the notes part's own relationships", async () => {
        const chart = { type: 'figure', attrs: { mediaName: 'chart.png', width: 100 } };
        const linked = {
            type: 'text',
            text: 'site',
            marks: [{ type: 'link', attrs: { href: 'https://acme.example' } }],
        };
        const zip = await unzip(doc(p(chart, text('Claim'), note(p(linked, chart)))));
        expect(zip.names().filter((path) => path.startsWith('word/media/'))).toEqual(['word/media/image1.png']);
        const rels = xmlChildren(await part(zip, 'word/_rels/footnotes.xml.rels'), RELS, 'Relationship').map((rel) => [
            xmlAttr(rel, '', 'Id'),
            xmlAttr(rel, '', 'Target'),
        ]);
        expect(rels).toEqual([
            ['rId1', 'media/image1.png'],
            ['rId2', 'https://acme.example'],
        ]);
        expect(relationshipRefs(await part(zip, 'word/footnotes.xml')).sort()).toEqual(['rId1', 'rId2']);
    });

    // Google's and Word's: the note at 10 pt, single spaced with no space after, its number superscript.
    test("the note's styles are Word's", async () => {
        const all = await styles();
        expect(xmlOf(style(all, 'FootnoteText'))).toBe(
            '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>',
        );
        expect(xmlOf(style(all, 'FootnoteReference'))).toBe(
            '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>',
        );
    });
});

describe('docx writer — text boxes', () => {
    const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
    const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
    const box = (attrs: Record<string, unknown>, ...paragraphs: JSONContent[]): JSONContent => ({
        type: 'textBox',
        attrs: { width: 200, ...attrs },
        content: paragraphs.length > 0 ? paragraphs : [p(text('Boxed'))],
    });
    const cell = (...content: JSONContent[]): JSONContent => ({
        type: 'table',
        content: [{ type: 'tableRow', content: [{ type: 'tableCell', content }] }],
    });
    const shapeOf = async (json: JSONContent) => only(descendants(await bodyOf(json), WPS, 'wsp'));

    // Word writes a shape inside AlternateContent's Choice, its anchor's children in the schema's order.
    test('a box in front of the text is a wps anchor in mc:Choice at its paragraph’s start, its children in order', async () => {
        const body = await bodyOf(doc(p(text('Anchor'), box({ layout: 'front', offsetX: 40, offsetY: 10 }))));
        const choice = only(descendants(body, MC, 'Choice'));
        expect(xmlAttr(choice, '', 'Requires')).toBe('wps');
        const anchor = only(descendants(choice, WP, 'anchor'));
        expect(shape(anchor)).toEqual([
            'simplePos',
            'positionH',
            'positionV',
            'extent',
            'effectExtent',
            'wrapNone',
            'docPr',
            'cNvGraphicFramePr',
            'graphic',
        ]);
        expect(xmlAttr(anchor, '', 'behindDoc')).toBe('0');
        const offset = (local: string) =>
            xmlText(only(descendants(only(descendants(anchor, WP, local)), WP, 'posOffset')));
        expect(offset('positionH')).toBe(String(40 * 9525));
        expect(offset('positionV')).toBe(String(10 * 9525));
        // The anchor run opens the paragraph, before its text.
        const paragraph = only(xmlChildren(body, W, 'p'));
        expect(xmlElements(paragraph)[0]?.local).toBe('r');
        expect(texts(paragraph)).toBe('BoxedAnchor');
        expect(descendants(body, MC, 'Fallback')).toEqual([]);
    });

    test('a box behind the text sets behindDoc, and X and Y count from the paragraph’s indent and padding', async () => {
        const indented = { type: 'paragraph', attrs: { indentLeft: 36, spaceBefore: 6 }, content: [text('A')] };
        const json = doc({ ...indented, content: [box({ layout: 'behind', offsetX: 10, offsetY: 20 }), text('A')] });
        const anchor = only(descendants(await bodyOf(json), WP, 'anchor'));
        expect(xmlAttr(anchor, '', 'behindDoc')).toBe('1');
        const offset = (local: string) =>
            Number(xmlText(only(descendants(only(descendants(anchor, WP, local)), WP, 'posOffset'))));
        expect(offset('positionH')).toBe(Math.round((10 + 48) * 9525));
        expect(offset('positionV')).toBe(Math.round((20 - 8) * 9525));
    });

    test('the shape is a text box holding its paragraphs, its insets, alignment and growth in bodyPr', async () => {
        const wsp = await shapeOf(
            doc(
                p(
                    box(
                        { layout: 'front', paddingX: 12, paddingY: 6, verticalAlign: 'middle' },
                        p(text('One')),
                        p(text('Two')),
                    ),
                ),
            ),
        );
        expect(xmlAttr(only(descendants(wsp, WPS, 'cNvSpPr')), '', 'txBox')).toBe('1');
        const content = only(descendants(wsp, W, 'txbxContent'));
        expect(xmlChildren(content, W, 'p').map(texts)).toEqual(['One', 'Two']);
        const bodyPr = only(descendants(wsp, WPS, 'bodyPr'));
        expect(bodyPr.attributes).toMatchObject({
            wrap: 'square',
            lIns: String(12 * 9525),
            rIns: String(12 * 9525),
            tIns: String(6 * 9525),
            bIns: String(6 * 9525),
            anchor: 'ctr',
        });
        // An auto box grows with its text.
        expect(shape(bodyPr)).toEqual(['spAutoFit']);
    });

    test('a height that holds the text is fixed; one the text outgrows grows to the estimate', async () => {
        const held = await shapeOf(doc(p(box({ layout: 'front', height: 200 }))));
        const bodyPr = only(descendants(held, WPS, 'bodyPr'));
        expect(shape(bodyPr)).toEqual(['noAutofit']);
        expect(xmlAttr(only(descendants(held, A_NS, 'ext')), '', 'cy')).toBe(String(200 * 9525));

        const long = 'A paragraph long enough to run over many lines of a narrow box. '.repeat(6);
        const grown = await shapeOf(doc(p(box({ layout: 'front', height: 40 }, p(text(long))))));
        expect(shape(only(descendants(grown, WPS, 'bodyPr')))).toEqual(['spAutoFit']);
        expect(Number(xmlAttr(only(descendants(grown, A_NS, 'ext')), '', 'cy'))).toBeGreaterThan(40 * 9525 * 3);
    });

    // A callout's 14 pt title in an ample box keeps its height in Word, and a tall picture grows a short box.
    test("the estimate counts a picture's drawn height and a run's own size", async () => {
        const fit = async (height: number, ...content: JSONContent[]) =>
            shape(
                only(
                    descendants(await shapeOf(doc(p(box({ layout: 'front', height }, p(...content))))), WPS, 'bodyPr'),
                ),
            );
        // chart.png is 800 by 500, so 120 px wide it draws 75 px tall.
        const picture = { type: 'figure', attrs: { mediaName: 'chart.png', width: 120 } };
        const stretched = { type: 'figure', attrs: { mediaName: 'chart.png', width: 120, height: 150 } };
        const sized = (fontSize: number) => text('Big', { type: 'textStyle', attrs: { fontSize } });
        expect(await fit(200, text('Short'), picture)).toEqual(['noAutofit']);
        expect(await fit(60, text('Short'), picture)).toEqual(['spAutoFit']);
        expect(await fit(120, text('Short'), stretched)).toEqual(['spAutoFit']);
        expect(await fit(200, sized(14))).toEqual(['noAutofit']);
        expect(await fit(50, sized(DEFAULT_NORMAL_STYLE.size))).toEqual(['noAutofit']);
        expect(await fit(50, sized(40))).toEqual(['spAutoFit']);
    });

    test('the fill, the outline with its dash or double line, and rounded corners are the shape’s', async () => {
        const look = async (attrs: Record<string, unknown>) => {
            const spPr = only(descendants(await shapeOf(doc(p(box({ layout: 'front', ...attrs })))), WPS, 'spPr'));
            return xmlElements(spPr).map(xmlOf).join('');
        };
        // A 200 by 100 px box: the 8 px radius is 8% of its shorter side.
        expect(await look({ fill: '#ffeeaa', outline: '2px dashed #c00000', rounded: true, height: 100 })).toBe(
            `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${200 * 9525}" cy="${100 * 9525}"/></a:xfrm>` +
                '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 8000"/></a:avLst></a:prstGeom>' +
                '<a:solidFill><a:srgbClr val="FFEEAA"/></a:solidFill>' +
                `<a:ln w="${2 * 9525}"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill><a:prstDash val="dash"/></a:ln>`,
        );
        expect(await look({ outline: '3px double #000000' })).toContain(`<a:ln w="${3 * 9525}" cmpd="dbl">`);
        expect(await look({ outline: '1px dotted #000000' })).toContain('<a:prstDash val="sysDot"/>');
        expect(await look({})).toContain(
            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln>',
        );
    });

    test('a box in the flow is a wp:inline in a paragraph of its own; a wrapped one a wrapSquare anchor', async () => {
        const body = await bodyOf(doc(p(text('Before'), box({ layout: 'block', alignment: 'right' }), text('after'))));
        const paragraphs = xmlChildren(body, W, 'p');
        expect(paragraphs.map(texts)).toEqual(['Before', 'Boxed', 'after']);
        expect(descendants(body, WP, 'inline')).toHaveLength(1);
        expect(w(child(child(paragraphs[1], 'pPr'), 'jc'), 'val')).toBe('right');

        const wrapped = await bodyOf(doc(p(box({ layout: 'wrap-right' }), text('Text'))));
        const anchor = only(descendants(wrapped, WP, 'anchor'));
        expect(descendants(anchor, WP, 'wrapSquare')).toHaveLength(1);
        expect(xmlText(only(descendants(anchor, WP, 'align')))).toBe('right');
    });

    test('in a table cell a box in front of the text is written in line', async () => {
        const body = await bodyOf(doc(cell(p(text('Cell'), box({ layout: 'front', offsetX: 5, offsetY: 5 })))));
        expect(descendants(body, WP, 'anchor')).toEqual([]);
        expect(descendants(body, WP, 'inline')).toHaveLength(1);
    });

    // A story never holds a story: Word refuses a note reference in a box, and a forged one writes as its text.
    test('a note or a box inside a box writes as its text, after a space', async () => {
        const note = { type: 'footnote', content: [p(text('Noted'))] };
        const inner = box({ layout: 'block' }, p(text('Inner')));
        const zip = await unzip(doc(p(box({ layout: 'front' }, p(text('Boxed'), note, inner)))));
        const body = xmlChild(await part(zip, 'word/document.xml'), W, 'body');
        if (!body) throw new Error('no w:body');
        expect(descendants(body, W, 'footnoteReference')).toEqual([]);
        expect(zip.read('word/footnotes.xml')).toBeUndefined();
        const content = only(descendants(body, W, 'txbxContent'));
        expect(descendants(content, WPS, 'wsp')).toEqual([]);
        expect(xmlChildren(content, W, 'p').map(texts)).toEqual(['Boxed Noted Inner']);
    });

    test('the document declares wps, and a box loses nothing', async () => {
        const zip = await unzip(doc(p(box({ layout: 'front' }))));
        expect(entryText(zip, 'word/document.xml')).toContain(`xmlns:wps="${WPS}"`);
        expect(lossesOf(doc(p(box({ layout: 'front' }), text('b')), p(box({ layout: 'block' }))))).toEqual([]);
    });
});

describe('docx writer — page breaks', () => {
    test('a top-level page break is a PageBreak paragraph holding the break, at its place', async () => {
        const body = await bodyOf(doc(p(text('before')), { type: 'pageBreak' }, p(text('after'))));
        const [before, pageBreak, after] = xmlChildren(body, W, 'p');
        expect(texts(before ?? body)).toBe('before');
        expect(texts(after ?? body)).toBe('after');
        expect(shape(pageBreak ?? body)).toEqual(['pPr', 'r']);
        expect(shape(child(pageBreak, 'pPr') ?? body)).toEqual(['pStyle']);
        expect(w(child(child(pageBreak, 'pPr'), 'pStyle'), 'val')).toBe('PageBreak');
        const br = only(xmlElements(child(pageBreak, 'r') ?? body));
        expect([br.local, w(br, 'type')]).toEqual(['br', 'page']);
    });

    test.each([
        ['a list item', (...content: JSONContent[]) => ul(li(...content))],
        ['a task item', (...content: JSONContent[]) => tasks(task(false, ...content))],
        ['a quote', (...content: JSONContent[]) => quote(...content)],
        ['a table cell', (...content: JSONContent[]) => table(tr(td({}, ...content)))],
    ])('a page break in %s is the same unnumbered paragraph, at its place', async (_where, wrap) => {
        const body = await bodyOf(doc(wrap(p(text('before')), PAGE_BREAK, p(text('after')))));
        const [before, pageBreak, after, ...rest] = xmlChildren(descendants(body, W, 'tc')[0] ?? body, W, 'p');
        expect(rest).toEqual([]);
        expect(texts(before ?? body)).toEndWith('before');
        expect(xmlOf(pageBreak ?? body)).toBe(PAGE_BREAK_XML);
        expect(texts(after ?? body)).toBe('after');
    });

    test('blank lines before a page break are left out, as the reader leaves them out', async () => {
        const blank = { type: 'paragraph' };
        const centred = { type: 'paragraph', attrs: { textAlign: 'center' } };
        expect(await blocksOf(doc(p(text('before')), centred, blank, PAGE_BREAK, blank, p(text('after'))))).toEqual([
            `<w:p>${run('before')}</w:p>`,
            PAGE_BREAK_XML,
            '<w:p/>',
            `<w:p>${run('after')}</w:p>`,
        ]);
        const body = await bodyOf(doc(table(tr(td({}, p(text('before')), blank, PAGE_BREAK, p(text('after')))))));
        expect(xmlChildren(descendants(body, W, 'tc')[0] ?? body, W, 'p').map(texts)).toEqual(['before', '', 'after']);
    });

    test('the Page Break style shrinks the paragraph mark the break leaves to 1 pt', async () => {
        const pageBreak = style(await styles(), 'PageBreak');
        expect(w(child(pageBreak, 'name'), 'val')).toBe('Page Break');
        const spacing = child(child(pageBreak, 'pPr'), 'spacing');
        expect([w(spacing, 'before'), w(spacing, 'after'), w(spacing, 'line'), w(spacing, 'lineRule')]).toEqual([
            '0',
            '0',
            '20',
            'exact',
        ]);
        expect(w(child(child(pageBreak, 'rPr'), 'sz'), 'val')).toBe('2');
    });
});

describe('docx writer — a doc no editor writes', () => {
    test('stray inline content is wrapped, a nested block hoisted, and every character kept', async () => {
        const body = await bodyOf(
            doc(
                text('stray '),
                { type: 'hardBreak' },
                text('text'),
                p(text('one '), p(text('two')), text(' three')),
                { type: 'heading', attrs: { level: 2 }, content: [text('four'), { type: 'pageBreak' }, text('five')] },
                { type: 'paragraph', content: [{ type: 'text' }] },
            ),
        );
        const paragraphs = xmlChildren(body, W, 'p');
        expect(paragraphs.map(texts)).toEqual(['stray text', 'one ', 'two', ' three', 'four', '', 'five', '']);
        const styleOf = (index: number) => w(child(child(paragraphs[index], 'pPr'), 'pStyle'), 'val');
        expect([styleOf(4), styleOf(5), styleOf(6)]).toEqual(['Heading2', 'PageBreak', 'Heading2']);
    });

    test('attrs of the wrong type fall back', async () => {
        const body = await bodyOf(
            doc(
                { type: 'heading', attrs: { level: 9 }, content: [text('deep')] },
                { type: 'heading', attrs: { level: 'two' }, content: [text('odd')] },
                { type: 'paragraph', attrs: { textAlign: 'middle' }, content: [text('odd')] },
                p(text('odd', { type: 'textStyle', attrs: { color: 7, fontFamily: ['Inter'] } })),
            ),
        );
        const [deep, odd, aligned, marked] = xmlChildren(body, W, 'p');
        expect(w(child(child(deep, 'pPr'), 'pStyle'), 'val')).toBe('Heading6');
        expect(w(child(child(odd, 'pPr'), 'pStyle'), 'val')).toBe('Heading1');
        expect(child(aligned, 'pPr')).toBeUndefined();
        expect(child(child(marked, 'r'), 'rPr')).toBeUndefined();
    });

    test('a heading level is held to the heading levels and rounded', async () => {
        const levels = [2.6, 0.4, 0.5, 6.4, 6.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
        const body = await bodyOf(
            doc(...levels.map((level) => ({ type: 'heading', attrs: { level }, content: [text('h')] }))),
        );
        const styles = xmlChildren(body, W, 'p').map((paragraph) => w(child(child(paragraph, 'pPr'), 'pStyle'), 'val'));
        expect(styles).toEqual([
            'Heading3',
            'Heading1',
            'Heading1',
            'Heading6',
            'Heading6',
            'Heading1',
            'Heading1',
            'Heading1',
        ]);
    });
});

// One run's properties in document order, each with its fill, w:val or font when it has one.
async function runProps(...marks: NonNullable<JSONContent['marks']>): Promise<string[][]> {
    const run = only(descendants(await bodyOf(doc(p(text('x', ...marks)))), W, 'r'));
    return xmlElements(child(run, 'rPr') ?? run)
        .filter((e) => e.local !== 't')
        .map((e) => {
            const value = w(e, 'fill') ?? w(e, 'val') ?? w(e, 'ascii');
            return value === undefined ? [e.local] : [e.local, value];
        });
}

describe('docx writer — paragraphs and headings', () => {
    test.each([
        ['left', 'left'],
        ['center', 'center'],
        ['right', 'right'],
        ['justify', 'both'],
    ])('textAlign %s is w:jc %s', async (textAlign, jc) => {
        const paragraph = only(
            xmlChildren(await bodyOf(doc({ type: 'paragraph', attrs: { textAlign }, content: [text('x')] })), W, 'p'),
        );
        expect(w(child(child(paragraph, 'pPr'), 'jc'), 'val')).toBe(jc);
    });

    test('a heading takes its level style and keeps its alignment', async () => {
        const body = await bodyOf(
            doc(p(text('x')), { type: 'heading', attrs: { level: 2, textAlign: 'right' }, content: [text('x')] }),
        );
        const heading = xmlChildren(body, W, 'p')[1];
        const pPr = child(heading, 'pPr');
        expect(shape(pPr ?? body)).toEqual(['pStyle', 'jc']);
        expect([w(child(pPr, 'pStyle'), 'val'), w(child(pPr, 'jc'), 'val')]).toEqual(['Heading2', 'right']);
    });

    test('a heading style is an outline level the navigator lists, kept with the next paragraph', async () => {
        const all = await styles();
        for (const level of [1, 2, 3, 4, 5, 6]) {
            const heading = style(all, `Heading${level}`);
            expect(w(child(heading, 'name'), 'val')).toBe(`heading ${level}`);
            expect([w(child(heading, 'basedOn'), 'val'), w(child(heading, 'next'), 'val')]).toEqual([
                'Normal',
                'Normal',
            ]);
            const pPr = child(heading, 'pPr');
            expect(child(pPr, 'keepNext')?.local).toBe('keepNext');
            expect(child(pPr, 'keepLines')?.local).toBe('keepLines');
            expect(w(child(pPr, 'outlineLvl'), 'val')).toBe(String(level - 1));
            expect(child(child(heading, 'rPr'), 'b')).toBeUndefined();
        }
    });

    test("a title and a subtitle take Word's Title and Subtitle and keep their alignment", async () => {
        const body = await bodyOf(
            doc(
                { type: 'title', content: [text('Plan')] },
                { type: 'subtitle', attrs: { textAlign: 'center' }, content: [text('For 2027')] },
            ),
        );
        const [title, subtitle] = xmlChildren(body, W, 'p').map((paragraph) => xmlOf(child(paragraph, 'pPr')));
        expect([title, subtitle]).toEqual([
            '<w:pPr><w:pStyle w:val="Title"/></w:pPr>',
            '<w:pPr><w:pStyle w:val="Subtitle"/><w:jc w:val="center"/></w:pPr>',
        ]);
    });

    // Word's own built-in styles, so Word, LibreOffice and Google Docs list them as their Title and Subtitle.
    test("the Title and Subtitle styles are Word's, kept with the next paragraph and at no outline level", async () => {
        const all = await styles();
        for (const id of ['Title', 'Subtitle']) {
            const title = style(all, id);
            expect([
                w(child(title, 'name'), 'val'),
                w(child(title, 'basedOn'), 'val'),
                w(child(title, 'next'), 'val'),
                !!child(title, 'qFormat'),
            ]).toEqual([id, 'Normal', 'Normal', true]);
            const pPr = child(title, 'pPr');
            expect([!!child(pPr, 'keepNext'), !!child(pPr, 'keepLines'), child(pPr, 'outlineLvl')]).toEqual([
                true,
                true,
                undefined,
            ]);
        }
    });

    test('a heading that opens the document drops its margin above, as h1:first-child to h6:first-child do', async () => {
        const heading = (level: number) => ({ type: 'heading', attrs: { level }, content: [text('x')] });
        const body = await bodyOf(doc(heading(1), heading(1)));
        const [first, second] = xmlChildren(body, W, 'p');
        expect(shape(child(first, 'pPr') ?? body)).toEqual(['pStyle', 'spacing']);
        expect(w(child(child(first, 'pPr'), 'spacing'), 'before')).toBe('0');
        expect(shape(child(second, 'pPr') ?? body)).toEqual(['pStyle']);
        const sixth = only(xmlChildren(await bodyOf(doc(heading(6))), W, 'p'));
        expect(w(child(child(sixth, 'pPr'), 'spacing'), 'before')).toBe('0');
    });

    test('an empty paragraph keeps its properties, and only a bare one is <w:p/>', async () => {
        const body = await bodyOf(
            doc(
                { type: 'paragraph', attrs: { textAlign: 'center' } },
                { type: 'heading', attrs: { level: 3 } },
                { type: 'paragraph' },
            ),
        );
        const [centred, heading, bare] = xmlChildren(body, W, 'p');
        expect(shape(centred ?? body)).toEqual(['pPr']);
        expect(w(child(child(centred, 'pPr'), 'jc'), 'val')).toBe('center');
        expect(w(child(child(heading, 'pPr'), 'pStyle'), 'val')).toBe('Heading3');
        expect(bare?.children).toEqual([]);
    });

    // The editor draws each run at its font's own line, as Word does, so no family or size needs a line of its own.
    test("a paragraph in another family or size keeps its style's line", async () => {
        const family = (fontFamily: string) => ({ type: 'textStyle', attrs: { fontFamily } });
        const serif = family('Source Serif 4');
        const bigSerif = { type: 'textStyle', attrs: { fontSize: 24, fontFamily: 'Source Serif 4' } };
        const body = await bodyOf(
            doc(
                p(text('a', serif), text('b', serif, { type: 'bold' })),
                p(text('c', family('JetBrains Mono'))),
                p(text('d', family('Excalifont'))),
                heading(1, text('e', serif)),
                p(text('f', serif), text('g')),
                p(text('h', { type: 'code' })),
                p(text('i', bigSerif)),
            ),
        );
        expect(xmlChildren(body, W, 'p').map((paragraph) => xmlOf(child(paragraph, 'pPr')))).toEqual([
            '',
            '',
            '',
            '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>',
            '',
            '',
            '',
        ]);
    });
});

// D13: a prose textblock's own line spacing, spacing and indents, over its style's and its container's.
describe('docx writer — paragraph format', () => {
    const formatted = (attrs: Record<string, unknown>, ...content: JSONContent[]): JSONContent => ({
        type: 'paragraph',
        attrs,
        content: content.length > 0 ? content : [text('x')],
    });
    const pPrOf = async (...blocks: JSONContent[]) =>
        xmlChildren(await bodyOf(doc(...blocks)), W, 'p').map((paragraph) => xmlOf(child(paragraph, 'pPr')));

    test.each([
        [1, 240],
        [1.15, 276],
        [1.5, 360],
        [2, 480],
    ])('line spacing %p is an auto line of %p', async (lineSpacing, line) => {
        expect(await pPrOf(formatted({ lineSpacing }))).toEqual([
            `<w:pPr><w:spacing w:line="${line}" w:lineRule="auto"/></w:pPr>`,
        ]);
    });

    test('space before and after in twips, an indent left, right and first line', async () => {
        expect(
            await pPrOf(
                formatted({ spaceBefore: 12, spaceAfter: 0 }),
                formatted({ indentLeft: 36, indentRight: 18, indentFirstLine: 18 }),
                formatted({ indentLeft: 36, indentFirstLine: -36 }),
                // Google's Left 2 cm with a hanging 1 cm: the body lines at 2 cm, the first line at 1 cm.
                formatted({ indentLeft: 56.7, indentFirstLine: -28.35 }),
                formatted({ indentRight: 9 }),
            ),
        ).toEqual([
            '<w:pPr><w:spacing w:before="240" w:after="0"/></w:pPr>',
            '<w:pPr><w:ind w:left="720" w:right="360" w:firstLine="360"/></w:pPr>',
            '<w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr>',
            '<w:pPr><w:ind w:left="1134" w:hanging="567"/></w:pPr>',
            '<w:pPr><w:ind w:left="0" w:right="180"/></w:pPr>',
        ]);
    });

    test("a heading's format goes on top of its style; in a quote an indent counts from the quote's text", async () => {
        expect(
            await pPrOf(
                { type: 'heading', attrs: { level: 2, lineSpacing: 2, spaceAfter: 6 }, content: [text('h')] },
                quote(formatted({ indentLeft: 36 })),
            ),
        ).toEqual([
            // The first block's heading has no space above, as the editor's first child.
            '<w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:before="0" w:after="120" w:line="480" w:lineRule="auto"/></w:pPr>',
            `<w:pPr><w:pStyle w:val="Quote"/><w:spacing w:after="${twips(cssPt(proseValue('.eigen-prose blockquote', 'margin-bottom'), 11))}"/><w:ind w:left="${QUOTE_LOOK.indent + 720}"/></w:pPr>`,
        ]);
    });

    // A container owns the spacing of what it holds, as the editor draws it and the reader reads it.
    test.each([
        ['a list item', (block: JSONContent) => ul(li(block))],
        ['a quote', (block: JSONContent) => quote(block)],
        ['a table cell', (block: JSONContent) => table(tr(td({}, block)))],
    ])(
        "in %s a paragraph's space before and after is the container's, its line spacing and indent its own",
        async (_, wrap) => {
            const pPrs = async (block: JSONContent) =>
                descendants(await bodyOf(doc(wrap(block))), W, 'p').map((paragraph) => xmlOf(child(paragraph, 'pPr')));
            const own = { lineSpacing: 2, indentLeft: 36 };
            const written = await pPrs(formatted({ ...own, spaceBefore: 12, spaceAfter: 6 }));
            expect(written).toEqual(await pPrs(formatted(own)));
            expect(written.join('')).toContain('w:line="480"');
        },
    );

    test('a line spacing is the same auto line in any family', async () => {
        const serif = { type: 'textStyle', attrs: { fontFamily: 'Source Serif 4' } };
        expect(await pPrOf(formatted({ lineSpacing: 2 }, text('x', serif)))).toEqual([
            '<w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr>',
        ]);
    });

    test('a forged format writes within its bounds or not at all', async () => {
        expect(
            await pPrOf(
                formatted({ lineSpacing: '2; x', spaceBefore: Number.NaN }),
                formatted({ spaceAfter: 1e9, indentFirstLine: -1e9 }),
            ),
        ).toEqual(['', '<w:pPr><w:spacing w:after="8000"/><w:ind w:left="0" w:hanging="31680"/></w:pPr>']);
    });
});

describe('docx writer — marks', () => {
    test.each([
        ['bold', [['b'], ['bCs']]],
        ['italic', [['i'], ['iCs']]],
        ['underline', [['u', 'single']]],
        ['strike', [['strike']]],
        ['subscript', [['vertAlign', 'subscript']]],
        ['superscript', [['vertAlign', 'superscript']]],
        ['code', [['rStyle', 'Code']]],
    ])('%s', async (type, props) => {
        expect(await runProps({ type })).toEqual(props);
    });

    test('small is direct formatting from the CSS: 9 pt, a little spaced', async () => {
        expect(await runProps({ type: 'small' })).toEqual([
            ['spacing', '2'],
            ['sz', '18'],
            ['szCs', '18'],
        ]);
    });

    test("a font size is w:sz and w:szCs in half points, landing in the editor's range", async () => {
        const sized = (fontSize: unknown) => runProps({ type: 'textStyle', attrs: { fontSize } });
        expect(await sized(10.5)).toEqual([
            ['sz', '21'],
            ['szCs', '21'],
        ]);
        expect(await sized(1e6)).toEqual([
            ['sz', '800'],
            ['szCs', '800'],
        ]);
        expect(await sized('12pt')).toEqual([]);
    });

    // Small comes before textStyle in the marks; a style without a size leaves Small's.
    test("a color beside Small keeps Small's size", async () => {
        expect(await runProps({ type: 'small' }, { type: 'textStyle', attrs: { color: '#c00000' } })).toEqual([
            ['color', 'C00000'],
            ['spacing', '2'],
            ['sz', '18'],
            ['szCs', '18'],
        ]);
    });

    // Only a forged peer marks code beside Small: the editor's Code mark excludes the others.
    test("code outside a heading or title beside Small keeps Small's size", async () => {
        expect(await runProps({ type: 'small' }, { type: 'code' })).toEqual([
            ['rStyle', 'Code'],
            ['spacing', '2'],
            ['sz', '18'],
            ['szCs', '18'],
        ]);
    });

    test('a text color and an Eigen font are written; rgb() is normalized', async () => {
        expect(
            await runProps({ type: 'textStyle', attrs: { color: 'rgb(192, 0, 0)', fontFamily: 'Source Serif 4' } }),
        ).toEqual([
            ['rFonts', 'Source Serif 4'],
            ['color', 'C00000'],
        ]);
        const run = only(
            descendants(
                await bodyOf(doc(p(text('x', { type: 'textStyle', attrs: { fontFamily: 'Source Serif 4' } })))),
                W,
                'rFonts',
            ),
        );
        expect(['ascii', 'hAnsi', 'eastAsia', 'cs'].map((slot) => w(run, slot))).toEqual(
            Array(4).fill('Source Serif 4'),
        );
    });

    // CT_RPr puts caps and smallCaps between i and strike.
    test('all caps is w:caps and small caps w:smallCaps, in schema order', async () => {
        expect(await runProps({ type: 'textStyle', attrs: { caps: 'all' } })).toEqual([['caps']]);
        expect(
            await runProps({ type: 'strike' }, { type: 'textStyle', attrs: { caps: 'small' } }, { type: 'italic' }),
        ).toEqual([['i'], ['iCs'], ['smallCaps'], ['strike']]);
    });

    test('a named color and an unknown font are dropped', async () => {
        expect(await runProps({ type: 'textStyle', attrs: { color: 'red', fontFamily: 'Comic Sans' } })).toEqual([]);
    });

    // A pasted <mark style="background-color: yellow"> stores the name: Highlight parses background-color.
    test('a highlight is a shading fill, yellow without a color or with one Office cannot spell', async () => {
        expect(await runProps({ type: 'highlight', attrs: { color: '#fef08a' } })).toEqual([['shd', 'FEF08A']]);
        for (const color of [null, 'yellow', 'var(--highlight)']) {
            expect(await runProps({ type: 'highlight', attrs: { color } })).toEqual([['shd', 'FFFF00']]);
        }
        for (const color of ['rgba(0, 0, 0, 0)', 'transparent']) {
            expect(await runProps({ type: 'highlight', attrs: { color } })).toEqual([]);
        }
        const shd = only(descendants(await bodyOf(doc(p(text('x', { type: 'highlight' })))), W, 'shd'));
        expect([w(shd, 'val'), w(shd, 'color')]).toEqual(['clear', 'auto']);
    });

    test('a comment mark adds nothing yet, and its text stays', async () => {
        const body = await bodyOf(
            doc(
                p(
                    text(
                        'noted',
                        { type: 'comment', attrs: { cardId: 'card-1' } },
                        { type: 'comment', attrs: { cardId: 'card-2' } },
                    ),
                ),
            ),
        );
        expect(texts(body)).toBe('noted');
        expect(await runProps({ type: 'comment', attrs: { cardId: 'card-1' } })).toEqual([]);
    });

    test('marks combine on one run in property order', async () => {
        expect(
            await runProps(
                { type: 'textStyle', attrs: { color: '#2563eb' } },
                { type: 'bold' },
                { type: 'italic' },
                { type: 'superscript' },
            ),
        ).toEqual([['b'], ['bCs'], ['i'], ['iCs'], ['color', '2563EB'], ['vertAlign', 'superscript']]);
    });

    // Heading 6 is italic, so its italic mark is upright, as the editor draws it.
    test('an italic mark in Heading 6 is w:i off, in Heading 5 w:i', async () => {
        const italic = async (level: number) => {
            const body = await bodyOf(
                doc({ type: 'heading', attrs: { level }, content: [text('x', { type: 'italic' })] }),
            );
            const rPr = child(only(descendants(body, W, 'r')), 'rPr');
            return ['i', 'iCs'].map((name) => w(child(rPr, name), 'val') ?? (child(rPr, name) ? 'on' : undefined));
        };
        expect(await italic(6)).toEqual(['0', '0']);
        expect(await italic(5)).toEqual(['on', 'on']);
    });

    test('inline code in a heading is 0.9 of the heading size', async () => {
        const body = await bodyOf(
            doc({ type: 'heading', attrs: { level: 1 }, content: [text('code', { type: 'code' })] }),
        );
        const rPr = child(only(descendants(body, W, 'r')), 'rPr');
        expect([w(child(rPr, 'rStyle'), 'val'), w(child(rPr, 'sz'), 'val'), w(child(rPr, 'szCs'), 'val')]).toEqual([
            'Code',
            '38',
            '38',
        ]);
    });
});

describe('docx writer — links', () => {
    async function hyperlinks(json: JSONContent, publicOrigin?: string) {
        const zip = await unzip(json, publicOrigin);
        const rels = new Map(
            xmlChildren(await part(zip, 'word/_rels/document.xml.rels'), RELS, 'Relationship').map((rel) => [
                xmlAttr(rel, '', 'Id'),
                rel,
            ]),
        );
        return descendants(await part(zip, 'word/document.xml'), W, 'hyperlink').map((link) => {
            const rel = rels.get(xmlAttr(link, R, 'id'));
            return {
                target: rel && xmlAttr(rel, '', 'Target'),
                external: rel && xmlAttr(rel, '', 'TargetMode'),
                type: rel && xmlAttr(rel, '', 'Type'),
                tooltip: w(link, 'tooltip'),
                history: w(link, 'history'),
                text: texts(link),
                styles: descendants(link, W, 'rStyle').map((s) => w(s, 'val')),
            };
        });
    }

    function linked(href: string, title?: string): JSONContent {
        return doc(
            p(text('before '), text('link', { type: 'link', attrs: { href, title: title ?? null } }), text(' after')),
        );
    }

    async function targetOf(href: string, publicOrigin?: string): Promise<string | undefined> {
        return only(await hyperlinks(linked(href), publicOrigin)).target;
    }

    test('a link is an external hyperlink relationship, its runs in the Hyperlink style', async () => {
        expect(await hyperlinks(linked('https://example.com', 'Example site'))).toEqual([
            {
                target: 'https://example.com',
                external: 'External',
                type: `${R}/hyperlink`,
                tooltip: 'Example site',
                history: '1',
                text: 'link',
                styles: ['Hyperlink'],
            },
        ]);
    });

    test('runs that share a link share one hyperlink, and one href is one relationship', async () => {
        const link = { type: 'link', attrs: { href: 'https://example.com/x' } };
        const links = await hyperlinks(
            doc(p(text('one', link), text(' two', link, { type: 'bold' }), text(' gap ')), p(text('three', link))),
        );
        expect(links.map((l) => l.text)).toEqual(['one two', 'three']);
        const zip = await unzip(doc(p(text('one', link)), p(text('two', link))));
        const rels = xmlChildren(await part(zip, 'word/_rels/document.xml.rels'), RELS, 'Relationship');
        expect(rels.filter((rel) => xmlAttr(rel, '', 'TargetMode') === 'External')).toHaveLength(1);
    });

    test.each([
        'javascript:alert(1)',
        `java${NONCHARACTER}script:alert(1)`,
        '\u0001',
        '',
        ' \u0001javascript:alert(1)',
    ])('a refused href %j leaves the text unlinked and unstyled', async (href) => {
        const body = await bodyOf(linked(href));
        expect(descendants(body, W, 'hyperlink')).toEqual([]);
        expect(descendants(body, W, 'rStyle')).toEqual([]);
        expect(texts(body)).toBe('before link after');
    });

    test.each([
        ['https://example.com', 'https://example.com'],
        ['#frag', '#frag'],
        ['foo/bar', 'foo/bar'],
        ['../x', '../x'],
        ['//host/x', 'https://host/x'],
        ['https://example.com/?a=1&b="2"', 'https://example.com/?a=1&b=%222%22'],
        ['https://example.com/a b', 'https://example.com/a%20b'],
        ['/café', '/caf%C3%A9'],
        ['https://example.com/a%20b/caf%C3%A9?q=x%7Cy&n=1%', 'https://example.com/a%20b/caf%C3%A9?q=x%7Cy&n=1%'],
        ['https://example.com/{a}|^`\\<b>', 'https://example.com/%7Ba%7D%7C%5E%60%5C%3Cb%3E'],
        ['/contacts/team/x?contactId=a%40b', '/contacts/team/x?contactId=a%40b'],
        // Spaces and C0 controls at either end go, as a URL parser drops them.
        [' https://example.com/x \n', 'https://example.com/x'],
        ['\u0001\t https://example.com', 'https://example.com'],
    ])('%s is written as %s without a public origin', async (href, target) => {
        expect(await targetOf(href)).toBe(target);
    });

    test.each([
        ['/contacts/team/x?contactId=a%40b', 'https://eigen.example/contacts/team/x?contactId=a%40b'],
        ['/café', 'https://eigen.example/caf%C3%A9'],
        ['//host/x', 'https://host/x'],
        ['#frag', '#frag'],
        ['foo/bar', 'foo/bar'],
        [' /p/x', 'https://eigen.example/p/x'],
    ])('%s is written as %s with the public origin', async (href, target) => {
        expect(await targetOf(href, 'https://eigen.example')).toBe(target);
    });

    test('an encoded href encodes no further', async () => {
        expect(await targetOf('https://example.com/a b')).toBe('https://example.com/a%20b');
        expect(await targetOf('https://example.com/a%20b')).toBe('https://example.com/a%20b');
    });
});

describe('docx writer — lists', () => {
    const numbered = (ilvl: number, numId: number, after: number, runs: string) =>
        `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr><w:spacing w:after="${after}"/></w:pPr>${runs}</w:p>`;

    test("an item's first paragraph is numbered, 0.25em after it, the list's last 1em", async () => {
        expect(await paragraphsOf(doc(ul(li(p(text('one'))), li(p(text('two')))), p(text('after'))))).toEqual([
            numbered(0, 1, 55, run('one')),
            numbered(0, 1, 220, run('two')),
            `<w:p>${run('after')}</w:p>`,
        ]);
    });

    test('a list is one abstractNum with its start in all nine levels, and one num pointing at it', async () => {
        const numbering = await numberingOf(doc(ol({ start: 3 }, li(p(text('x'))))));
        const abstractNum = only(xmlChildren(numbering, W, 'abstractNum'));
        expect(w(abstractNum, 'abstractNumId')).toBe('0');
        const levels = xmlChildren(abstractNum, W, 'lvl');
        expect(levels.map((level) => w(level, 'ilvl'))).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
        expect(levels.map((level) => xmlOf(level)).filter((_, i) => i === 0 || i === 8)).toEqual([
            '<w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="330" w:hanging="330"/></w:pPr></w:lvl>',
            '<w:lvl w:ilvl="8"><w:start w:val="3"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%9."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="2970" w:hanging="330"/></w:pPr></w:lvl>',
        ]);
        expect(xmlOf(only(xmlChildren(numbering, W, 'num')))).toBe(
            '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
        );
        expect(descendants(numbering, W, 'lvlOverride')).toEqual([]);
    });

    test('a bullet is a disc at every level', async () => {
        const levels = descendants(await numberingOf(doc(ul(li(p(text('x')))))), W, 'lvl');
        expect(levels).toHaveLength(9);
        for (const level of levels) {
            expect([
                w(child(level, 'start'), 'val'),
                w(child(level, 'numFmt'), 'val'),
                w(child(level, 'lvlText'), 'val'),
            ]).toEqual(['1', 'bullet', '•']);
        }
    });

    test.each([
        ['1', 'decimal'],
        ['a', 'lowerLetter'],
        ['A', 'upperLetter'],
        ['i', 'lowerRoman'],
        ['I', 'upperRoman'],
        [null, 'decimal'],
        ['z', 'decimal'],
    ])('type %p numbers in %s', async (type, format) => {
        const levels = descendants(await numberingOf(doc(ol({ type }, li(p(text('x')))))), W, 'lvl');
        expect(new Set(levels.map((level) => w(child(level, 'numFmt'), 'val')))).toEqual(new Set([format]));
    });

    test.each([
        [-5, '0'],
        [1e9, '32767'],
        [2.6, '3'],
        ['7', '1'],
        [Number.NaN, '1'],
    ])('start %p is written as %s', async (start, written) => {
        const level = descendants(await numberingOf(doc(ol({ start }, li(p(text('x')))))), W, 'lvl')[0];
        expect(w(child(level, 'start'), 'val')).toBe(written);
    });

    test('a nested list is its own abstractNum one level in; only the outer list ends 1em above', async () => {
        const json = doc(
            ul(li(p(text('outer')), ol({}, li(p(text('inner one'))), li(p(text('inner two'))))), li(p(text('last')))),
        );
        expect(await paragraphsOf(json)).toEqual([
            numbered(0, 1, 55, run('outer')),
            numbered(1, 2, 55, run('inner one')),
            numbered(1, 2, 55, run('inner two')),
            numbered(0, 1, 220, run('last')),
        ]);
        const [outer, inner] = xmlChildren(await numberingOf(json), W, 'abstractNum');
        const indent = (list: XmlElement | undefined, ilvl: number) =>
            w(child(child(list && xmlChildren(list, W, 'lvl')[ilvl], 'pPr'), 'ind'), 'left');
        expect([indent(outer, 0), indent(inner, 1)]).toEqual(['330', '660']);
        expect(w(child(child(inner, 'lvl'), 'numFmt'), 'val')).toBe('decimal');
    });

    // eigen-prose.css numbers an untyped list by how many numbered lists it sits in, a bullet list between them or not.
    test('an untyped nested list takes its depth from eigen-prose.css: 1. a. i. and 1. again', async () => {
        const nested = (depth: number): JSONContent =>
            ol({}, li(p(text(`level ${depth}`)), ...(depth < 4 ? [nested(depth + 1)] : [])));
        const formats = async (json: JSONContent) =>
            xmlChildren(await numberingOf(json), W, 'abstractNum').map((list) =>
                w(child(child(list, 'lvl'), 'numFmt'), 'val'),
            );
        expect(await formats(doc(nested(1)))).toEqual(['decimal', 'lowerLetter', 'lowerRoman', 'decimal']);
        const inner = ol({}, li(p(text('c'))));
        expect(await formats(doc(ol({}, li(p(text('a')), ul(li(p(text('b')), inner))))))).toEqual([
            'decimal',
            'bullet',
            'lowerLetter',
        ]);
    });

    test('a nested list set to 1. 2. 3. stays decimal', async () => {
        const json = doc(ol({}, li(p(text('a')), ol({ type: '1' }, li(p(text('b')))))));
        const lists = xmlChildren(await numberingOf(json), W, 'abstractNum');
        expect(lists.map((list) => w(child(child(list, 'lvl'), 'numFmt'), 'val'))).toEqual(['decimal', 'decimal']);
    });

    test('two adjacent lists count separately', async () => {
        const json = doc(ol({}, li(p(text('a')))), ol({}, li(p(text('b')))));
        const numIds = descendants(await bodyOf(json), W, 'numId').map((numId) => w(numId, 'val'));
        expect(numIds).toEqual(['1', '2']);
        const nums = xmlChildren(await numberingOf(json), W, 'num');
        expect(nums.map((num) => w(child(num, 'abstractNumId'), 'val'))).toEqual(['0', '1']);
    });

    // eigen-prose.css drops the margin under a numbered list that another follows, as Google runs a restarted list on.
    test("a numbered list right before another ends at its item's step, 0.25em", async () => {
        expect(await paragraphsOf(doc(ol({}, li(p(text('a')))), ol({ start: 5 }, li(p(text('b'))))))).toEqual([
            numbered(0, 1, 55, run('a')),
            numbered(0, 2, 220, run('b')),
        ]);
    });

    test('each list is a num of its own; bullet lists of one indent share one abstractNum, a nested one a level in; ordered ones keep their own', async () => {
        const json = doc(
            ul(li(p(text('a')), ul(li(p(text('b')))))),
            ul(li(p(text('c')))),
            ol({}, li(p(text('d')))),
            ol({}, li(p(text('e')))),
            quote(ul(li(p(text('f'))))),
        );
        const body = await bodyOf(json);
        expect(descendants(body, W, 'numPr').map(xmlOf)).toEqual(
            [
                [0, 1],
                [1, 2],
                [0, 3],
                [0, 4],
                [0, 5],
                [0, 6],
            ].map(([ilvl, numId]) => `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`),
        );
        const numbering = await numberingOf(json);
        expect(
            xmlChildren(numbering, W, 'abstractNum').map((list) => w(child(child(list, 'lvl'), 'numFmt'), 'val')),
        ).toEqual(['bullet', 'decimal', 'decimal', 'bullet']);
        expect(xmlChildren(numbering, W, 'num').map(xmlOf)).toEqual(
            [0, 0, 0, 1, 2, 3].map(
                (abstract, index) => `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${abstract}"/></w:num>`,
            ),
        );
    });

    test('every abstractNum has an nsid of its own, 8 hex digits, and all abstractNums come before the nums', async () => {
        const numbering = await numberingOf(
            doc(ul(li(p(text('a')), ol({}, li(p(text('b')))))), ol({}, li(p(text('c'))))),
        );
        const nsids = descendants(numbering, W, 'nsid').map((nsid) => w(nsid, 'val') ?? '');
        expect(nsids).toHaveLength(3);
        expect(new Set(nsids).size).toBe(3);
        for (const nsid of nsids) expect(nsid).toMatch(/^[0-9A-F]{8}$/);
        expect(shape(numbering)).toEqual(['abstractNum', 'abstractNum', 'abstractNum', 'num', 'num', 'num']);
    });

    test("an item's other blocks are indented to its text, unnumbered", async () => {
        expect(await paragraphsOf(doc(ul(li(p(text('first')), p(text('second'))), li(p(text('next'))))))).toEqual([
            numbered(0, 1, 55, run('first')),
            `<w:p><w:pPr><w:spacing w:after="55"/><w:ind w:left="330"/></w:pPr>${run('second')}</w:p>`,
            numbered(0, 1, 220, run('next')),
        ]);
    });

    test('a list without items registers no numbering', async () => {
        const json = doc(ul(), ol({}), { type: 'taskList' }, ul(li(p(text('x')))));
        expect(xmlChildren(await numberingOf(json), W, 'abstractNum')).toHaveLength(1);
        expect(descendants(await bodyOf(json), W, 'numId').map((numId) => w(numId, 'val'))).toEqual(['1']);
    });

    test('lists past the ninth level indent no further, numbered or not', async () => {
        let list = ul(li(p(text('deepest')), p(text('its second paragraph'))));
        for (let depth = 0; depth < 11; depth++) list = ul(li(p(text(`level ${depth}`)), list));
        const json = doc(list);
        const indents = [
            ...descendants(await numberingOf(json), W, 'ind'),
            ...descendants(await bodyOf(json), W, 'ind'),
        ];
        expect(Math.max(...indents.map((ind) => Number(w(ind, 'left'))))).toBe(2970);
        const deepest = descendants(await numberingOf(json), W, 'abstractNum').at(-1);
        const level8 = deepest && xmlChildren(deepest, W, 'lvl')[8];
        expect(w(child(child(level8, 'pPr'), 'ind'), 'left')).toBe('2970');
        expect(w(child(child(xmlChildren(await bodyOf(json), W, 'p').at(-1), 'pPr'), 'ind'), 'left')).toBe('2970');
    });

    test('an empty list item keeps its number', async () => {
        expect(await paragraphsOf(doc(ul(li(p()))))).toEqual([numbered(0, 1, 220, '')]);
    });

    test("a list in a quote is numbered inside the quote's indent", async () => {
        const json = doc(quote(ul(li(p(text('x'))))));
        expect(await paragraphsOf(json)).toEqual([
            `<w:p><w:pPr><w:pStyle w:val="Quote"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="220"/></w:pPr>${run('x')}</w:p>`,
        ]);
        const level = descendants(await numberingOf(json), W, 'lvl')[0];
        expect(w(child(child(level, 'pPr'), 'ind'), 'left')).toBe('595');
    });

    test('a list item or a task item outside its list is written, unnumbered', async () => {
        const paragraphs = await paragraphsOf(doc(li(p(text('stray'))), task(true, p(text('lost')))));
        expect(paragraphs[0]).toBe(
            `<w:p><w:pPr><w:spacing w:after="55"/><w:ind w:left="330"/></w:pPr>${run('stray')}</w:p>`,
        );
        expect(paragraphs[1]).toContain('lost');
    });
});

describe('docx writer — task lists', () => {
    const checkbox = (checked: boolean) =>
        `<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="${checked ? 1 : 0}"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rFonts w:ascii="MS Gothic" w:hAnsi="MS Gothic" w:eastAsia="MS Gothic" w:cs="MS Gothic"/><w:strike w:val="0"/></w:rPr><w:t>${checked ? '☒' : '☐'}</w:t></w:r></w:sdtContent></w:sdt><w:r><w:rPr><w:strike w:val="0"/></w:rPr><w:tab/></w:r>`;

    test('an item opens with a checkbox control and a tab that is never struck, its text hanging a level in', async () => {
        expect(
            await paragraphsOf(doc(tasks(task(false, p(text('open'))), task(true, p(text('done')))), p(text('after')))),
        ).toEqual([
            `<w:p><w:pPr><w:spacing w:after="0"/><w:ind w:left="330" w:hanging="330"/></w:pPr>${checkbox(false)}${run('open')}</w:p>`,
            `<w:p><w:pPr><w:pStyle w:val="TaskDone"/><w:spacing w:after="220"/><w:ind w:left="330" w:hanging="330"/></w:pPr>${checkbox(true)}${run('done')}</w:p>`,
            `<w:p>${run('after')}</w:p>`,
        ]);
    });

    test('a checked item strikes its own blocks, never a nested open task', async () => {
        const paragraphs = await paragraphsOf(
            doc(tasks(task(true, p(text('done')), p(text('more')), tasks(task(false, p(text('nested'))))))),
        );
        expect(paragraphs.slice(1)).toEqual([
            `<w:p><w:pPr><w:pStyle w:val="TaskDone"/><w:spacing w:after="0"/><w:ind w:left="330"/></w:pPr>${run('more')}</w:p>`,
            `<w:p><w:pPr><w:spacing w:after="220"/><w:ind w:left="660" w:hanging="330"/></w:pPr>${checkbox(false)}${run('nested')}</w:p>`,
        ]);
    });

    test('an open task restores the style around the done task it sits in, its nested content too', async () => {
        const body = await bodyOf(
            doc(
                quote(
                    tasks(
                        task(
                            true,
                            p(text('done')),
                            ul(li(p(text('bullet')))),
                            tasks(task(true, p(text('inner done')), tasks(task(false, p(text('inner open')))))),
                            tasks(
                                task(
                                    false,
                                    p(text('open')),
                                    ul(li(p(text('open bullet')))),
                                    tasks(task(true, p(text('deep done'))), task(false, p(text('deep open')))),
                                ),
                            ),
                        ),
                    ),
                ),
            ),
        );
        const styles = xmlChildren(body, W, 'p').map((paragraph) => [
            texts(paragraph).replace(/^[☐☒]/, ''),
            w(child(child(paragraph, 'pPr'), 'pStyle'), 'val'),
        ]);
        expect(Object.fromEntries(styles)).toEqual({
            done: 'TaskDone',
            bullet: 'TaskDone',
            'inner done': 'TaskDone',
            'inner open': 'Quote',
            open: 'Quote',
            'open bullet': 'Quote',
            'deep done': 'TaskDone',
            'deep open': 'Quote',
        });
    });

    test('the Task Done style strikes in the muted color', async () => {
        expect(xmlOf(style(await styles(), 'TaskDone'))).toBe(
            '<w:style w:type="paragraph" w:styleId="TaskDone"><w:name w:val="Task Done"/><w:basedOn w:val="Normal"/><w:rPr><w:strike/><w:color w:val="6B7280"/></w:rPr></w:style>',
        );
    });

    test('MS Gothic, the checkbox glyphs, joins the font table only with a task list', async () => {
        const names = async (json: JSONContent) =>
            xmlChildren(await part(await unzip(json), 'word/fontTable.xml'), W, 'font').map((font) => w(font, 'name'));
        expect(await names(doc(p(text('x'))))).not.toContain('MS Gothic');
        expect(await names(doc(tasks(task(false, p(text('x'))))))).toEqual([
            'Inter',
            'Source Serif 4',
            'JetBrains Mono',
            'Excalifont',
            'MS Gothic',
        ]);
    });
});

describe('docx writer — tables', () => {
    const tablesIn = async (json: JSONContent) => xmlChildren(await bodyOf(json), W, 'tbl');
    // A column without a width is laid out by the grid, and its cells say they have none.
    const tcW = (width: number | null) =>
        width === null ? '<w:tcW w:w="0" w:type="nil"/>' : `<w:tcW w:w="${width}" w:type="dxa"/>`;
    const cell = (width: number | null, runs: string, tcPr = '', pPr = '<w:spacing w:after="0"/>') =>
        `<w:tc><w:tcPr>${tcW(width)}${tcPr}</w:tcPr><w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p></w:tc>`;
    const SHADED = '<w:shd w:val="clear" w:color="auto" w:fill="F9FAFB"/>';
    const SPACER = '<w:p><w:pPr><w:pStyle w:val="Spacer"/><w:spacing w:before="165"/></w:pPr></w:p>';
    const gridOf = (tbl: XmlElement | undefined) => {
        const grid = child(tbl, 'tblGrid');
        return grid ? xmlChildren(grid, W, 'gridCol').map((gridCol) => Number(w(gridCol, 'w'))) : [];
    };

    test("every column known is a fixed table that wide, with the editor's borders and cell padding", async () => {
        const tbl = only(
            await tablesIn(
                doc(
                    table(
                        tr(th({ colwidth: [120] }, p(text('A'))), th({ colwidth: [160] }, p(text('B')))),
                        tr(td({ colwidth: [120] }, p(text('a'))), td({ colwidth: [160] }, p(text('b')))),
                    ),
                ),
            ),
        );
        const border = (side: string) => `<w:${side} w:val="single" w:sz="6" w:space="0" w:color="D1D5DB"/>`;
        const margin = (side: string, width: number) => `<w:${side} w:w="${width}" w:type="dxa"/>`;
        expect(xmlOf(child(tbl, 'tblPr'))).toBe(
            `<w:tblPr><w:tblW w:w="4200" w:type="dxa"/><w:tblInd w:w="0" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>${margin('top', 88)}${margin('left', 176)}${margin('bottom', 88)}${margin('right', 176)}</w:tblCellMar></w:tblPr>`,
        );
        expect(xmlOf(child(tbl, 'tblGrid'))).toBe(
            '<w:tblGrid><w:gridCol w:w="1800"/><w:gridCol w:w="2400"/></w:tblGrid>',
        );
        expect(xmlChildren(tbl, W, 'tr').map(xmlOf)).toEqual([
            `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(1800, run('A'), SHADED)}${cell(2400, run('B'), SHADED)}</w:tr>`,
            `<w:tr>${cell(1800, run('a'))}${cell(2400, run('b'))}</w:tr>`,
        ]);
    });

    test('colwidths past the text column are scaled to it, none narrower than 25 px', async () => {
        const widths = [400, 400, 400, 10].map((width) => td({ colwidth: [width] }, p(text('x'))));
        const tbl = only(await tablesIn(doc(table(tr(...widths)))));
        expect(gridOf(tbl)).toEqual([3180, 3180, 3180, 375]);
        expect(w(child(child(tbl, 'tblPr'), 'tblW'), 'w')).toBe('9915');
    });

    test('a column without a colwidth shares what the known ones leave, and the table fills the column', async () => {
        const [shared, floored] = await tablesIn(
            doc(
                table(tr(td({ colwidth: [100] }, p()), td({}, p()), td({ colwidth: null }, p()))),
                table(tr(td({ colwidth: [640] }, p()), td({ colwidth: [0] }, p()))),
            ),
        );
        expect(gridOf(shared)).toEqual([1500, 4065, 4065]);
        expect(gridOf(floored)).toEqual([9600, 375]);
        const tblPr = child(shared, 'tblPr');
        expect(xmlOf(child(tblPr, 'tblW'))).toBe('<w:tblW w:w="9630" w:type="dxa"/>');
        expect(child(tblPr, 'tblLayout')).toBeUndefined();
    });

    test("a colspan spans its columns' widths, a rowspan restarts a vertical merge its covered cells continue", async () => {
        const tbl = only(
            await tablesIn(
                doc(
                    table(
                        tr(...['a', 'b', 'c'].map((value) => td({ colwidth: [100] }, p(text(value))))),
                        tr(
                            td({ colspan: 2, colwidth: [100, 100] }, p(text('wide'))),
                            td({ rowspan: 2, colwidth: [100] }, p(text('tall'))),
                        ),
                        tr(td({ colwidth: [100] }, p(text('d'))), td({ colwidth: [100] }, p(text('e')))),
                    ),
                ),
            ),
        );
        const [, second, third] = xmlChildren(tbl, W, 'tr').map(xmlOf);
        expect(second).toBe(
            `<w:tr>${cell(3000, run('wide'), '<w:gridSpan w:val="2"/>')}${cell(1500, run('tall'), '<w:vMerge w:val="restart"/>')}</w:tr>`,
        );
        expect(third).toBe(
            `<w:tr>${cell(1500, run('d'))}${cell(1500, run('e'))}<w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/><w:vMerge/></w:tcPr><w:p/></w:tc></w:tr>`,
        );
    });

    // A cell's own fill wins over the header's grey; a covered cell continues its merge's fill, as Word draws one per cell.
    test("a cell's fill is its w:shd, a header's own over the grey, and a merge's covered cells take it", async () => {
        const fill = (hex: string) => `<w:shd w:val="clear" w:color="auto" w:fill="${hex}"/>`;
        const tbl = only(
            await tablesIn(
                doc(
                    table(
                        tr(
                            th({ colwidth: [100], backgroundColor: '#1f3864' }, p(text('A'))),
                            th({ colwidth: [100], backgroundColor: 'navy' }, p(text('B'))),
                        ),
                        tr(
                            td({ colwidth: [100], backgroundColor: '#CFE2F3', rowspan: 2 }, p(text('a'))),
                            td({ colwidth: [100] }, p(text('b'))),
                        ),
                        tr(td({ colwidth: [100] }, p(text('c')))),
                    ),
                ),
            ),
        );
        expect(xmlChildren(tbl, W, 'tr').map(xmlOf)).toEqual([
            `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(1500, run('A'), fill('1F3864'))}${cell(1500, run('B'), SHADED)}</w:tr>`,
            `<w:tr>${cell(1500, run('a'), `<w:vMerge w:val="restart"/>${fill('CFE2F3')}`)}${cell(1500, run('b'))}</w:tr>`,
            `<w:tr><w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/><w:vMerge/>${fill('CFE2F3')}</w:tcPr><w:p/></w:tc>${cell(1500, run('c'))}</w:tr>`,
        ]);
    });

    test("a header's vertical merge writes the header's grey on its covered cells too", async () => {
        const tbl = only(
            await tablesIn(
                doc(
                    table(
                        tr(th({ colwidth: [100], rowspan: 2 }, p(text('H'))), th({ colwidth: [100] }, p(text('A')))),
                        tr(td({ colwidth: [100] }, p(text('b')))),
                    ),
                ),
            ),
        );
        expect(xmlOf(xmlChildren(tbl, W, 'tr')[1])).toBe(
            `<w:tr><w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/><w:vMerge/>${SHADED}</w:tcPr><w:p/></w:tc>${cell(1500, run('b'))}</w:tr>`,
        );
    });

    test('a covered cell sits at its column, before the cells right of it, and spans as its merge does', async () => {
        const tbl = only(
            await tablesIn(
                doc(
                    table(
                        tr(
                            td({ colspan: 2, rowspan: 2, colwidth: [100, 100] }, p(text('x'))),
                            td({ colwidth: [100] }, p(text('y'))),
                        ),
                        tr(td({ colwidth: [100] }, p(text('z')))),
                    ),
                ),
            ),
        );
        expect(xmlOf(xmlChildren(tbl, W, 'tr')[1])).toBe(
            `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc>${cell(1500, run('z'))}</w:tr>`,
        );
    });

    // Word resolves a cell's side against the table's, so a table whose cells store sides writes every cell's four, a side
    // left unset in Eigen's grey, and no table borders; a table without any keeps the grey table borders alone.
    test("a cell's sides are its tcBorders, none as nil, and a table with any writes every cell's", async () => {
        const [own, plain] = await tablesIn(
            doc(
                table(
                    tr(
                        td(
                            {
                                colwidth: [100],
                                rowspan: 2,
                                borderTop: '0.67px dashed #FF0000',
                                borderLeft: 'none',
                                borderBottom: '2px double #000000',
                            },
                            p(text('a')),
                        ),
                        td({ colwidth: [100], borderRight: '1px dotted #1f3864', borderBottom: 'red' }, p(text('b'))),
                    ),
                    tr(td({ colwidth: [100], borderLeft: '1px solid #00ff00' }, p(text('c')))),
                ),
                table(tr(td({ colwidth: [100] }, p(text('d'))))),
            ),
        );
        const gray = (side: string) => `<w:${side} w:val="single" w:sz="6" w:space="0" w:color="D1D5DB"/>`;
        const first = `<w:tcBorders><w:top w:val="dashed" w:sz="4" w:space="0" w:color="FF0000"/><w:left w:val="nil"/><w:bottom w:val="double" w:sz="12" w:space="0" w:color="000000"/>${gray('right')}</w:tcBorders>`;
        const solidLeft = `<w:tcBorders>${gray('top')}<w:left w:val="single" w:sz="6" w:space="0" w:color="00FF00"/>${gray('bottom')}${gray('right')}</w:tcBorders>`;
        expect(child(child(own, 'tblPr'), 'tblBorders')).toBeUndefined();
        expect(xmlChildren(own, W, 'tr').map(xmlOf)).toEqual([
            `<w:tr>${cell(1500, run('a'), `<w:vMerge w:val="restart"/>${first}`)}${cell(1500, run('b'), `<w:tcBorders>${gray('top')}${gray('left')}${gray('bottom')}<w:right w:val="dotted" w:sz="6" w:space="0" w:color="1F3864"/></w:tcBorders>`)}</w:tr>`,
            `<w:tr><w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/><w:vMerge/>${first}</w:tcPr><w:p/></w:tc>${cell(1500, run('c'), solidLeft)}</w:tr>`,
        ]);
        expect(descendants(plain ?? own, W, 'tcBorders')).toEqual([]);
        expect(child(child(plain, 'tblPr'), 'tblBorders')?.local).toBe('tblBorders');
    });

    test('a short row is filled with empty cells', async () => {
        const tbl = only(
            await tablesIn(doc(table(tr(td({}, p(text('a'))), td({}, p(text('b')))), tr(td({}, p(text('c'))))))),
        );
        expect(gridOf(tbl)).toEqual([4815, 4815]);
        expect(xmlOf(xmlChildren(tbl, W, 'tr')[1])).toBe(
            `<w:tr>${cell(null, run('c'))}<w:tc><w:tcPr>${tcW(null)}</w:tcPr><w:p/></w:tc></w:tr>`,
        );
    });

    test('only a row of header cells repeats as a header; a header column is only shaded; no tblHeader is off', async () => {
        const body = await bodyOf(
            doc(
                table(tr(th({}, p(text('A'))), th({}, p(text('B')))), tr(th({}, p(text('row'))), td({}, p(text('x'))))),
            ),
        );
        const [header, row] = descendants(body, W, 'tr');
        expect(shape(header ?? body)).toEqual(['trPr', 'tc', 'tc']);
        expect(shape(row ?? body)).toEqual(['tc', 'tc']);
        expect(descendants(row ?? body, W, 'shd').map((shd) => w(shd, 'fill'))).toEqual(['F9FAFB']);
        for (const tblHeader of descendants(body, W, 'tblHeader')) expect(tblHeader.attributes).toEqual({});
    });

    test("a cell's align is the jc of each paragraph in it without its own", async () => {
        const body = await bodyOf(
            doc(
                table(
                    tr(
                        td(
                            { align: 'center' },
                            p(text('a')),
                            { type: 'paragraph', attrs: { textAlign: 'right' }, content: [text('b')] },
                            quote(p(text('c'))),
                        ),
                        td({ align: 'sideways' }, p(text('d'))),
                    ),
                ),
            ),
        );
        expect(descendants(body, W, 'jc').map((jc) => w(jc, 'val'))).toEqual(['center', 'right', 'center']);
    });

    test('spans past the grid or the rows are clamped, and ones of the wrong type are 1', async () => {
        const tbl = only(
            await tablesIn(
                doc(table(tr(td({ colspan: 1000, rowspan: 9 }, p(text('x'))), td({ colspan: 'two' }, p(text('y')))))),
            ),
        );
        expect(gridOf(tbl)).toHaveLength(63);
        expect(descendants(tbl, W, 'gridSpan').map((gridSpan) => w(gridSpan, 'val'))).toEqual(['63']);
        expect(descendants(tbl, W, 'vMerge')).toEqual([]);
    });

    test("the grid stops at Word's 63 columns: a colspan takes what is left, a cell past it joins the row's last cell", async () => {
        const wide = (value: string) => td({ colspan: 30 }, p(text(value)));
        const tbl = only(
            await tablesIn(
                doc(
                    table(
                        tr(wide('a'), wide('b'), wide('c'), td({}, p(text('d'))), td({}, p(text('e')))),
                        tr(td({ colspan: 63, rowspan: 2 }, p(text('f')))),
                        tr(td({}, p(text('g')))),
                    ),
                ),
            ),
        );
        expect(gridOf(tbl)).toHaveLength(63);
        const [first, second, third] = xmlChildren(tbl, W, 'tr');
        expect(descendants(first ?? tbl, W, 'gridSpan').map((gridSpan) => w(gridSpan, 'val'))).toEqual([
            '30',
            '30',
            '3',
        ]);
        expect(xmlChildren(first ?? tbl, W, 'tc').map(texts)).toEqual(['a', 'b', 'cde']);
        expect(xmlChildren(second ?? tbl, W, 'tc').map(texts)).toEqual(['fg']);
        expect(xmlChildren(third ?? tbl, W, 'tc').map(texts)).toEqual(['']);
    });

    test("a table wider than Word's 63 columns counts as simplified, once, and one that fits counts nothing", () => {
        const row = (columns: number) => tr(...Array.from({ length: columns }, (_, i) => td({}, p(text(`${i}`)))));
        expect(lossesOf(doc(table(row(65), row(64))))).toEqual([{ code: 'tables-simplified', count: 1 }]);
        expect(lossesOf(doc(table(tr(td({ colspan: 62 }, p(text('a'))), td({}, p(text('b')))))))).toEqual([]);
    });

    test('a known colwidth past the column is scaled beside an unknown one, in whole twips', async () => {
        const tbl = only(await tablesIn(doc(table(tr(td({ colwidth: [1e20] }, p()), td({ colwidth: null }, p()))))));
        expect(gridOf(tbl)).toEqual([9630, 375]);
        expect(descendants(tbl, W, 'tcW').map((tcW) => [w(tcW, 'w'), w(tcW, 'type')])).toEqual([
            ['9630', 'dxa'],
            ['0', 'nil'],
        ]);
    });

    test('a colwidth that is no positive finite number reads as unset', async () => {
        const forged = [Number.NaN, Number.POSITIVE_INFINITY, -5, '300'];
        const [read, unset] = await tablesIn(
            doc(
                table(tr(td({ colwidth: [100] }, p()), ...forged.map((width) => td({ colwidth: [width] }, p())))),
                table(tr(td({ colwidth: [100] }, p()), ...forged.map(() => td({}, p())))),
            ),
        );
        expect(gridOf(read)).toEqual(gridOf(unset));
    });

    test('known colwidths past the column keep their ratio, scaled to the column', async () => {
        const tbl = only(await tablesIn(doc(table(tr(td({ colwidth: [2000] }, p()), td({ colwidth: [1000] }, p()))))));
        expect(gridOf(tbl)).toEqual([6420, 3210]);
    });

    test('colwidths whose sum is past any number are each capped, so the grid stays whole twips', async () => {
        const huge = { colwidth: [1.7e308] };
        const tbl = only(await tablesIn(doc(table(tr(td(huge, p()), td(huge, p()), td({ colwidth: null }, p()))))));
        expect(gridOf(tbl)).toEqual([4815, 4815, 375]);
        expect(descendants(tbl, W, 'tcW').map((tcW) => [w(tcW, 'w'), w(tcW, 'type')])).toEqual([
            ['4815', 'dxa'],
            ['4815', 'dxa'],
            ['0', 'nil'],
        ]);
    });

    test('a table that ends the body or a cell is followed by a Spacer, and two tables are kept apart by one', async () => {
        const one = table(tr(td({}, p(text('x')))));
        const body = await bodyOf(doc(one, one, p(text('after')), one));
        expect(shape(body)).toEqual(['tbl', 'p', 'tbl', 'p', 'tbl', 'p', 'sectPr']);
        const [, between, , after, , last] = xmlElements(body).map(xmlOf);
        expect([between, last]).toEqual([SPACER, SPACER]);
        expect(after).toBe(`<w:p><w:pPr><w:spacing w:before="165"/></w:pPr>${run('after')}</w:p>`);

        const [tc] = descendants(await bodyOf(doc(table(tr(td({}, p(text('x')), one, one))))), W, 'tc');
        expect(tc && shape(tc)).toEqual(['tcPr', 'p', 'tbl', 'p', 'tbl', 'p']);
        expect(tc && xmlChildren(tc, W, 'p').slice(1).map(xmlOf)).toEqual([SPACER, SPACER]);
    });

    test('the block after a table keeps a larger margin of its own above, and takes the margin in a list too', async () => {
        const one = table(tr(td({}, p(text('x')))));
        const [, afterHeading] = xmlElements(await bodyOf(doc(one, heading(1, text('h')))));
        expect(xmlOf(child(afterHeading, 'pPr'))).toBe('<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>');

        const body = await bodyOf(doc(ul(li(p(text('x')), one), li(p(text('y'))))));
        expect(w(child(child(child(body, 'tbl'), 'tblPr'), 'tblInd'), 'w')).toBe('330');
        const next = xmlChildren(body, W, 'p')[1];
        expect(xmlOf(child(child(next, 'pPr'), 'spacing'))).toBe('<w:spacing w:before="165" w:after="220"/>');
    });

    test('a table in a list item is scaled to what its indent leaves, a nested table to its cell', async () => {
        const wide = table(tr(td({ colwidth: [700] }, p(text('x')))));
        expect(gridOf((await tablesIn(doc(ul(li(p(text('x')), wide)))))[0])).toEqual([9300]);
        const nested = table(tr(td({ colwidth: [300] }, wide)));
        const [outer] = await tablesIn(doc(nested));
        expect(gridOf(child(child(child(outer, 'tr'), 'tc'), 'tbl'))).toEqual([4140]);
    });

    test('a table without every colwidth in a list item or quote fills what its indent leaves of the column', async () => {
        const open = table(tr(td({}, p(text('x'))), td({}, p(text('y')))));
        const widths = async (json: JSONContent) =>
            (await tablesIn(json)).map((tbl) => [
                xmlOf(child(child(tbl, 'tblPr'), 'tblW')),
                xmlOf(child(child(tbl, 'tblPr'), 'tblInd')),
            ]);
        // 9638 twips of column: 330 in for an item, 265 for a quote.
        expect(await widths(doc(open, ul(li(p(text('x')), open)), quote(open)))).toEqual([
            ['<w:tblW w:w="9630" w:type="dxa"/>', '<w:tblInd w:w="0" w:type="dxa"/>'],
            ['<w:tblW w:w="9300" w:type="dxa"/>', '<w:tblInd w:w="330" w:type="dxa"/>'],
            ['<w:tblW w:w="9360" w:type="dxa"/>', '<w:tblInd w:w="265" w:type="dxa"/>'],
        ]);
    });

    test('an empty cell is one paragraph, and a table with no cells writes nothing', async () => {
        const tbl = only(await tablesIn(doc(table(tr(td({}))))));
        expect(xmlOf(only(descendants(tbl, W, 'p')))).toBe('<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>');
        expect(shape(await bodyOf(doc(table(), table(tr()))))).toEqual(['sectPr']);
    });

    test('a row or cell outside a table, and content outside a row or cell, still export, in a table', async () => {
        const body = await bodyOf(
            doc(
                { type: 'tableRow', content: [td({}, p(text('row')))] },
                th({}, p(text('cell'))),
                { type: 'table', content: [p(text('stray'))] },
                table({ type: 'tableRow', content: [p(text('loose'))] }),
            ),
        );
        expect(descendants(body, W, 'tbl').map(texts)).toEqual(['row', 'cell', 'stray', 'loose']);
    });
});

describe('docx writer — code blocks', () => {
    // Each line's runs as text, color and italic.
    async function codeLines(json: JSONContent): Promise<(string | undefined)[][][]> {
        const paragraphs = xmlChildren(await bodyOf(json), W, 'p');
        for (const paragraph of paragraphs) {
            expect(w(child(child(paragraph, 'pPr'), 'pStyle'), 'val')).toStartWith('CodeBlock-');
        }
        return paragraphs.map((paragraph) =>
            xmlChildren(paragraph, W, 'r').map((r) => {
                const rPr = child(r, 'rPr');
                return [texts(r), w(child(rPr, 'color'), 'val'), child(rPr, 'i') && 'i'];
            }),
        );
    }

    test('one paragraph per line in the Code Block style, tokens colored as the editor colors them', async () => {
        expect(await codeLines(doc(code('const a = "x";\nreturn 1;', 'javascript')))).toEqual([
            [
                ['const', 'CBA6F7', undefined],
                [' a = ', undefined, undefined],
                ['"x"', 'A6E3A1', undefined],
                [';', undefined, undefined],
            ],
            [
                ['return', 'CBA6F7', undefined],
                [' ', undefined, undefined],
                ['1', 'FAB387', undefined],
                [';', undefined, undefined],
            ],
        ]);
    });

    test('a token spanning lines is split at the break and keeps its color and italic on both lines', async () => {
        expect(await codeLines(doc(code('/* one\ntwo */', 'javascript')))).toEqual([
            [['/* one', '6C7086', 'i']],
            [['two */', '6C7086', 'i']],
        ]);
    });

    test("a token inside another without a color of its own keeps the outer one's", async () => {
        expect(await codeLines(doc(code('f"a{b}"', 'python')))).toEqual([
            [
                ['f"a', 'A6E3A1', undefined],
                ['{b}', 'A6E3A1', undefined],
                ['"', 'A6E3A1', undefined],
            ],
        ]);
    });

    test('\\r\\n and U+000B split lines too, an empty line stays, a tab stays in its line', async () => {
        const body = await bodyOf(doc(code('a\r\nb\u000Bc\n\n\td', 'plaintext')));
        const paragraphs = xmlChildren(body, W, 'p');
        expect(paragraphs.map(texts)).toEqual(['a', 'b', 'c', '', 'd']);
        expect(xmlOf(paragraphs[3] ?? body)).toBe('<w:p><w:pPr><w:pStyle w:val="CodeBlock-plaintext"/></w:pPr></w:p>');
        expect(shape(child(paragraphs[4], 'r') ?? body)).toEqual(['tab', 't']);
    });

    test('a language lowlight knows rides on a hidden style of its own, based on Code Block, on every line', async () => {
        const json = doc(code('a\nb', 'javascript'), p(text('x')), code('c', 'javascript'), code('d', 'js'));
        expect(descendants(await bodyOf(json), W, 'pStyle').map((pStyle) => w(pStyle, 'val'))).toEqual([
            'CodeBlock-javascript',
            'CodeBlock-javascript',
            'CodeBlock-javascript',
            'Spacer',
            'CodeBlock-js',
        ]);
        const all = await styles(json);
        expect(xmlOf(style(all, 'CodeBlock-javascript'))).toBe(
            '<w:style w:type="paragraph" w:styleId="CodeBlock-javascript"><w:name w:val="Code Block (javascript)"/><w:basedOn w:val="CodeBlock"/><w:semiHidden/></w:style>',
        );
        expect([...all.keys()].filter((id) => id.startsWith('CodeBlock-'))).toEqual([
            'CodeBlock-javascript',
            'CodeBlock-js',
        ]);
    });

    test('no language, or one lowlight lacks, is highlighted automatically, as in the HTML, and writes no style', async () => {
        const auto = await paragraphsOf(doc(code('const a = 1;')));
        expect(await paragraphsOf(doc(code('const a = 1;', 'no-such-language')))).toEqual(auto);
        expect(await paragraphsOf(doc(code('const a = 1;', '"/><w:b/>')))).toEqual(auto);
        expect(auto.join('')).toContain('<w:pStyle w:val="CodeBlock"/>');
        expect(auto.join('')).toContain('w:color');
        const json = doc(code('a'), p(text('x')), code('b', 'no-such-language'), p(text('y')), code('c', '"/><w:b/>'));
        expect([...(await styles(json)).keys()].filter((id) => id.startsWith('CodeBlock-'))).toEqual([]);
        expect([...(await styles()).keys()].filter((id) => id.startsWith('CodeBlock-'))).toEqual([]);
    });

    test('a block over 64 kB with no language is written plain, one with a language still highlights', async () => {
        const long = 'const a = 1;\n'.repeat(Math.ceil((64 * 1024) / 13) + 1);
        const plain = xmlChildren(await bodyOf(doc(code(long))), W, 'p');
        expect(plain.slice(0, 2).map(texts)).toEqual(['const a = 1;', 'const a = 1;']);
        expect(plain.flatMap((paragraph) => descendants(paragraph, W, 'color'))).toEqual([]);
        expect((await codeLines(doc(code(long, 'javascript'))))[0][0]).toEqual(['const', 'CBA6F7', undefined]);
    });

    test('the export spends one 64 kB budget across its blocks with no language, the rest are written plain', async () => {
        const half = 'const a = 1;\n'.repeat(Math.ceil((32 * 1024) / 13) + 1);
        const lines = xmlChildren(await bodyOf(doc(code(half), code(half))), W, 'p')
            .filter((paragraph) => texts(paragraph) === 'const a = 1;')
            .map((paragraph) => descendants(paragraph, W, 'color').length > 0);
        expect(new Set(lines.slice(0, lines.length / 2))).toEqual(new Set([true]));
        expect(new Set(lines.slice(lines.length / 2))).toEqual(new Set([false]));
    });

    test("the Code Block style is the editor's dark box: borders as its padding, shading, mono at 286 auto", async () => {
        expect(xmlOf(style(await styles(), 'CodeBlock'))).toBe(
            '<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="11" w:color="1E1E2E"/><w:left w:val="single" w:sz="4" w:space="14" w:color="1E1E2E"/><w:bottom w:val="single" w:sz="4" w:space="11" w:color="1E1E2E"/><w:right w:val="single" w:sz="4" w:space="14" w:color="1E1E2E"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="1E1E2E"/><w:spacing w:before="165" w:after="165" w:line="286" w:lineRule="auto"/><w:ind w:left="290" w:right="290"/><w:contextualSpacing/></w:pPr><w:rPr><w:rFonts w:ascii="JetBrains Mono" w:hAnsi="JetBrains Mono" w:eastAsia="JetBrains Mono" w:cs="JetBrains Mono"/><w:color w:val="CDD6F4"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>',
        );
    });

    test('two adjacent code blocks are kept apart by a Spacer, or readers draw one box', async () => {
        const paragraphs = await paragraphsOf(doc(code('a', 'plaintext'), code('b', 'plaintext'), p(text('c'))));
        expect(paragraphs.map((paragraph) => paragraph.includes('CodeBlock'))).toEqual([true, false, true, false]);
        expect(paragraphs[1]).toContain('<w:pStyle w:val="Spacer"/>');
        const inItem = await paragraphsOf(doc(ul(li(p(text('x')), code('a', 'plaintext'), code('b', 'plaintext')))));
        expect(inItem[2]).toContain('<w:pStyle w:val="Spacer"/>');
        expect(
            (await paragraphsOf(doc(code('a', 'plaintext'), p(text('b')), code('c', 'plaintext')))).join(''),
        ).not.toContain('Spacer');
    });

    test("a code block in a list item moves its box to the item's text", async () => {
        const paragraphs = await paragraphsOf(doc(ul(li(p(text('x')), code('a', 'plaintext')), li(p(text('y'))))));
        expect(paragraphs[1]).toBe(
            '<w:p><w:pPr><w:pStyle w:val="CodeBlock-plaintext"/><w:ind w:left="620" w:right="290"/></w:pPr><w:r><w:t xml:space="preserve">a</w:t></w:r></w:p>',
        );
    });
});

describe('docx writer — quotes', () => {
    const quoted = (runs: string, pPr = '') => `<w:p><w:pPr><w:pStyle w:val="Quote"/>${pPr}</w:pPr>${runs}</w:p>`;

    test('each paragraph takes the Quote style, the last 1em above the next block', async () => {
        expect(await paragraphsOf(doc(quote(p(text('one')), p(text('two'))), p(text('after'))))).toEqual([
            quoted(run('one')),
            quoted(run('two'), '<w:spacing w:after="220"/>'),
            `<w:p>${run('after')}</w:p>`,
        ]);
    });

    test("the Quote style is the editor's bar, padding and grey italic", async () => {
        expect(xmlOf(style(await styles(), 'Quote'))).toBe(
            '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="11" w:color="D1D5DB"/></w:pBdr><w:spacing w:after="0"/><w:ind w:left="265"/></w:pPr><w:rPr><w:i/><w:iCs/><w:color w:val="6B7280"/></w:rPr></w:style>',
        );
    });

    test("a heading in a quote keeps its style and takes the quote's bar, indent, italic and color directly", async () => {
        expect(await paragraphsOf(doc(quote(heading(2, text('quoted')), p(text('body')))))).toEqual([
            `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="11" w:color="D1D5DB"/></w:pBdr><w:spacing w:before="0"/><w:ind w:left="265"/></w:pPr><w:r><w:rPr><w:i/><w:iCs/><w:color w:val="6B7280"/></w:rPr><w:t xml:space="preserve">quoted</w:t></w:r></w:p>`,
            quoted(run('body'), '<w:spacing w:after="220"/>'),
        ]);
    });

    // The quote's italic and color are inherited in the editor, so a color of the block's own wins, and an italic mark
    // in the italic Heading 6 stays upright.
    const italic = { type: 'italic' };
    const red = { type: 'textStyle', attrs: { color: '#ff0000' } };
    const serif = { type: 'textStyle', attrs: { fontFamily: 'Source Serif 4' } };
    const link = { type: 'link', attrs: { href: 'https://example.com/' } };
    const figure = (layout: string | null): JSONContent => ({
        type: 'figure',
        attrs: { src: 'https://example.com/x.png', layout, caption: 'x' },
    });
    const on = '<w:i/><w:iCs/>';
    const off = '<w:i w:val="0"/><w:iCs w:val="0"/>';
    const grey = '<w:color w:val="6B7280"/>';
    test.each<[string, JSONContent, string]>([
        ['a paragraph', p(text('x')), ''],
        ['a list item', ul(li(p(text('x')))), ''],
        ['Heading 1', heading(1, text('x')), on + grey],
        ['Heading 4', heading(4, text('x')), on + grey],
        ['Heading 5', heading(5, text('x')), on],
        ['Heading 6', heading(6, text('x')), ''],
        ['the title', { type: 'title', content: [text('x')] }, on + grey],
        ['the subtitle', { type: 'subtitle', content: [text('x')] }, on],
        ['code', code('x', 'plaintext'), on],
        ["a figure's caption", p(figure(null)), on],
        ['a heading in a list item', ul(li(p(), heading(1, text('x')))), on + grey],
        ['an italic mark in Heading 1', heading(1, text('x', italic)), on + grey],
        ['an italic mark in Heading 6', heading(6, text('x', italic)), off],
        ['a color in Heading 1', heading(1, text('x', red)), `${on}<w:color w:val="FF0000"/>`],
        ['a color in Heading 6', heading(6, text('x', red)), '<w:color w:val="FF0000"/>'],
        [
            'a font in Heading 1',
            heading(1, text('x', serif)),
            `<w:rFonts w:ascii="Source Serif 4" w:hAnsi="Source Serif 4" w:eastAsia="Source Serif 4" w:cs="Source Serif 4"/>${on}${grey}`,
        ],
        ['a link in Heading 1', heading(1, text('x', link)), `<w:rStyle w:val="Hyperlink"/>${on}`],
        [
            'inline code in Heading 1',
            heading(1, text('x', { type: 'code' })),
            `<w:rStyle w:val="Code"/>${on}<w:sz w:val="38"/><w:szCs w:val="38"/>`,
        ],
        ['a text box', p({ type: 'textBox', attrs: {}, content: [p(text('x'))] }), ''],
    ])("%s in a quote draws the quote's look", async (_name, block, rPr) => {
        const shown = descendants(await bodyOf(doc(quote(p(), block))), W, 'r').filter(
            (element) => child(element, 't') && texts(element) === 'x',
        );
        expect(xmlOf(child(only(shown), 'rPr'))).toBe(rPr && `<w:rPr>${rPr}</w:rPr>`);
    });

    // A done task's muted color is its own and its italic the quote's.
    test("a done task in a quote draws the quote's italic, an open one its style's", async () => {
        const body = await bodyOf(doc(quote(tasks(task(true, p(text('done'))), task(false, p(text('open')))))));
        const rPr = (value: string) =>
            xmlOf(child(only(descendants(body, W, 'r').filter((element) => texts(element) === value)), 'rPr'));
        expect([rPr('done'), rPr('open')]).toEqual([`<w:rPr>${on}</w:rPr>`, '']);
    });

    // The editor's margins collapse to the larger, 0.75em below a code block, 1em below a quote, none above one; the
    // Spacer's 1 pt line is part of the gap. Word runs a quote's bar through its after, so the gap is the Spacer's.
    const codeLine = (value: string, spacing: string) =>
        `<w:p><w:pPr><w:pStyle w:val="CodeBlock-plaintext"/>${spacing}</w:pPr>${run(value)}</w:p>`;
    const spacer = (before: number) =>
        `<w:p><w:pPr><w:pStyle w:val="Spacer"/><w:spacing w:before="${before}"/></w:pPr></w:p>`;

    test.each([
        ['code', 'code', code('a', 'plaintext'), codeLine('a', '<w:spacing w:after="0"/>'), 165],
        ['quote', 'quote', quote(p(text('a'))), quoted(run('a'), '<w:spacing w:after="0"/>'), 220],
        ['quote', 'code', quote(p(text('a'))), quoted(run('a'), '<w:spacing w:after="0"/>'), 220],
        ['code', 'quote', code('a', 'plaintext'), codeLine('a', '<w:spacing w:after="0"/>'), 165],
    ])('a %s and a %s are a Spacer apart, the gap the collapsed margin', async (_a, b, first, firstXml, gap) => {
        const second = b === 'code' ? code('b', 'plaintext') : quote(p(text('b')));
        const secondXml =
            b === 'code' ? codeLine('b', '<w:spacing w:before="0"/>') : quoted(run('b'), '<w:spacing w:after="220"/>');
        expect(await paragraphsOf(doc(first, second))).toEqual([firstXml, spacer(gap - 20), secondXml]);
    });

    // A table draws no box a code block merges with: 0.75em above it, the quote's 1em below it.
    test('a quote that opens or ends with a table is the collapsed margin from a code block, no Spacer', async () => {
        const blocks = await blocksOf(
            doc(code('a', 'plaintext'), quote(table(tr(td({}, p(text('x')))))), code('b', 'plaintext')),
        );
        expect(blocks.map((block) => block.slice(0, 6))).toEqual(['<w:p><', '<w:tbl', '<w:p><']);
        expect([blocks[0], blocks[2]]).toEqual([codeLine('a', ''), codeLine('b', '<w:spacing w:before="220"/>')]);
    });

    test('a nested quote adds its indent', async () => {
        expect(await paragraphsOf(doc(quote(p(text('outer')), quote(p(text('inner'))))))).toEqual([
            quoted(run('outer')),
            quoted(run('inner'), '<w:spacing w:after="220"/><w:ind w:left="530"/>'),
        ]);
    });

    test('quotes past the ninth level indent no further', async () => {
        let nested = quote(p(text('deepest')));
        for (let depth = 0; depth < 11; depth++) nested = quote(p(text(`level ${depth}`)), nested);
        const indents = descendants(await bodyOf(doc(nested)), W, 'ind').map((ind) => Number(w(ind, 'left')));
        expect(Math.max(...indents)).toBe(9 * 265);
    });

    test("a quote in a list item sits at the item's text", async () => {
        const paragraphs = await paragraphsOf(doc(ul(li(p(text('item')), quote(p(text('quoted')))))));
        expect(paragraphs[1]).toBe(quoted(run('quoted'), '<w:spacing w:after="220"/><w:ind w:left="595"/>'));
    });
});

describe('docx writer — horizontal rules', () => {
    test('a rule is an empty paragraph in the Horizontal Rule style, its line a bottom border', async () => {
        expect(await paragraphsOf(doc(RULE))).toEqual(['<w:p><w:pPr><w:pStyle w:val="HorizontalRule"/></w:pPr></w:p>']);
        expect(xmlOf(style(await styles(), 'HorizontalRule'))).toBe(
            '<w:style w:type="paragraph" w:styleId="HorizontalRule"><w:name w:val="Horizontal Rule"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="E0E0E6"/></w:pBdr><w:spacing w:before="330" w:after="330" w:line="20" w:lineRule="exact"/></w:pPr><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:style>',
        );
    });

    test("a rule in a list item starts at the item's text, and keeps its own larger margin below", async () => {
        const paragraphs = await paragraphsOf(doc(ul(li(p(text('x')), RULE))));
        expect(paragraphs[1]).toBe('<w:p><w:pPr><w:pStyle w:val="HorizontalRule"/><w:ind w:left="330"/></w:pPr></w:p>');
    });
});

function figure(attrs: Record<string, unknown>): JSONContent {
    return { type: 'figure', attrs };
}

const PARTS_OF_COLUMN = sampleChartParts('column');

// The writer paints every colour itself, so a chart reads back the same through any theme.
const CHART_THEME: DrawingTheme = { scheme: new Map(), map: IDENTITY_COLOR_MAP };

function chartNode(attrs: Record<string, unknown>): JSONContent {
    return { type: 'chart', attrs };
}

describe('docx writer — figures', () => {
    // The fixture's media: chart.png 800 × 500, photo.jpeg 4000 × 3000, diagram.svg 300 × 150 beside its PNG.
    const CHART = { mediaName: 'chart.png' };
    // The A4 text column less 2 cm margins, 9638 twips, in whole px.
    const COLUMN_PX = 642;
    const IMAGE_REL = `${R}/image`;

    // The drawing exactly as § 3.4 writes it; the namespace declaration on svgBlip is left out by xmlOf.
    function drawing(o: {
        id: number;
        px: number;
        ratio: number;
        part: string;
        embed: string;
        descr?: string;
        svg?: string;
    }) {
        const cx = o.px * 9525;
        const cy = Math.max(635, Math.round((cx * o.ratio) / 635) * 635);
        const descr = o.descr ?? '';
        const blip = o.svg
            ? `<a:blip r:embed="${o.embed}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip r:embed="${o.svg}"/></a:ext></a:extLst></a:blip>`
            : `<a:blip r:embed="${o.embed}"/>`;
        return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${o.id}" name="Picture ${o.id}" descr="${descr}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${o.id}" name="${o.part}" descr="${descr}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
    }

    const chart = (px: number, id = 1) => drawing({ id, px, ratio: 500 / 800, part: 'image1.png', embed: 'rId5' });

    // A figure-only paragraph: the figure's 0.75em above, and below it that plus the paragraph's 1em.
    const imageParagraph = (runs: string, jc = 'center', after = 385, ind = '', before = 165) =>
        `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/>${ind}<w:jc w:val="${jc}"/></w:pPr>${runs}</w:p>`;

    // The width of each figure's extent, in px.
    async function widthsOf(json: JSONContent, page?: PageSetup): Promise<number[]> {
        return descendants(await bodyOf(json, undefined, undefined, page), WP, 'extent').map(
            (extent) => Number(xmlAttr(extent, '', 'cx')) / 9525,
        );
    }

    async function relationshipsOf(zip: ZipReader) {
        return xmlChildren(await part(zip, 'word/_rels/document.xml.rels'), RELS, 'Relationship').map((rel) => [
            xmlAttr(rel, '', 'Id'),
            xmlAttr(rel, '', 'Type'),
            xmlAttr(rel, '', 'Target'),
        ]);
    }

    function floating(side: 'left' | 'right', px: number, cell: string, x?: number) {
        const tw = px * 15;
        const nil = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
            .map((b) => `<w:${b} w:val="nil"/>`)
            .join('');
        const flush = ['top', 'left', 'bottom', 'right'].map((b) => `<w:${b} w:w="0" w:type="dxa"/>`).join('');
        return `<w:tbl><w:tblPr><w:tblpPr w:leftFromText="${side === 'right' ? 220 : 0}" w:rightFromText="${side === 'left' ? 220 : 0}" w:topFromText="55" w:bottomFromText="110" w:vertAnchor="text" w:horzAnchor="margin" ${x === undefined ? `w:tblpXSpec="${side}"` : `w:tblpX="${x}"`} w:tblpY="1"/><w:tblOverlap w:val="never"/><w:tblW w:w="${tw}" w:type="dxa"/><w:tblBorders>${nil}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>${flush}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${tw}"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${tw}" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr></w:tbl>`;
    }

    const floatingImage = (runs: string) =>
        `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>${runs}</w:p>`;
    const clearing = (after: number) =>
        `<w:p><w:pPr><w:pStyle w:val="Spacer"/><w:spacing w:after="${after}" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:br w:type="textWrapping" w:clear="all"/></w:r></w:p>`;
    const floatingCaption = (value: string) =>
        `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="23" w:after="0"/><w:jc w:val="center"/></w:pPr>${run(value)}</w:p>`;

    test('a block figure is an inline drawing in a single-spaced paragraph, its extent from the width and the ratio', async () => {
        expect(await blocksOf(doc(p(figure({ ...CHART, width: 320, alt: 'A chart' }))))).toEqual([
            imageParagraph(
                drawing({ id: 1, px: 320, ratio: 500 / 800, part: 'image1.png', embed: 'rId5', descr: 'A chart' }),
            ),
        ]);
    });

    test('an extent height is whole twips, at least one, with the width as is', async () => {
        const strip = (name: string, width: number, height: number): ExportMedia => ({
            name,
            contentType: 'image/png',
            data: new ArrayBuffer(1),
            width,
            height,
        });
        const media = [strip('divider.png', 1204, 4), strip('hair.png', 1000, 1)];
        const extents = async (json: JSONContent) =>
            descendants(await bodyOf(json, undefined, media), WP, 'extent').map((extent) => [
                xmlAttr(extent, '', 'cx'),
                xmlAttr(extent, '', 'cy'),
            ]);
        // 642 px of column, 4 / 1204 of it is 31.994 twips.
        expect(await extents(doc(p(figure({ mediaName: 'divider.png' }))))).toEqual([['6115050', '20320']]);
        expect(await extents(doc(p(figure({ mediaName: 'hair.png', width: 10 }))))).toEqual([['95250', '635']]);
    });

    // Word stretches a picture to its extent, so a stretched figure's cy is its stored height, scaled as the width is
    // when the column caps it.
    test("a stretched figure's extent is its stored box, capped at the column in shape", async () => {
        const extents = async (json: JSONContent) =>
            descendants(await bodyOf(json), WP, 'extent').map((extent) => [
                Number(xmlAttr(extent, '', 'cx')) / 9525,
                Number(xmlAttr(extent, '', 'cy')) / 9525,
            ]);
        expect(await extents(doc(p(figure({ ...CHART, width: 320, height: 80 }))))).toEqual([[320, 80]]);
        expect(await extents(doc(p(figure({ ...CHART, width: 1284, height: 200 }))))).toEqual([[COLUMN_PX, 100]]);
        // 8 x 4 cm, typed in the panel, is 302.36 x 151.18 px, which keeps its ratio at the whole px Word draws.
        expect(await extents(doc(p(figure({ ...CHART, width: 302.3622, height: 151.1811 }))))).toEqual([[302, 151]]);
    });

    // Word's order: the crop after the blip and before the stretch, the flips on the picture's own frame.
    test.each(['block', 'front'])('a cropped, mirrored %s figure writes its crop and flips', async (layout) => {
        const attrs = { ...CHART, width: 320, height: 80, crop: '0.17307 0 -0.1 0', flipH: true, flipV: true, layout };
        const pic = xmlOf(only(descendants(await bodyOf(doc(p(figure(attrs)))), PIC, 'pic')));
        expect(pic).toContain('/><a:srcRect l="17307" r="-10000"/><a:stretch>');
        expect(pic).toContain('<a:xfrm flipH="1" flipV="1">');
        expect(pic).toContain(`<a:ext cx="${320 * 9525}" cy="${80 * 9525}"/>`);
    });

    test('a caption follows in the Caption style, both aligned as the figure, and takes the margin below', async () => {
        expect(
            await blocksOf(doc(p(figure({ ...CHART, width: 320, alignment: 'right', caption: 'Figure 1\tchart' })))),
        ).toEqual([
            imageParagraph(chart(320), 'right', 23),
            '<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="23" w:after="385"/><w:jc w:val="right"/></w:pPr><w:r><w:t xml:space="preserve">Figure 1</w:t><w:tab/><w:t xml:space="preserve">chart</w:t></w:r></w:p>',
        ]);
    });

    test.each([
        ['left', 'left'],
        ['center', 'center'],
        ['right', 'right'],
        ['sideways', 'center'],
        [null, 'center'],
    ])('alignment %p is w:jc %s', async (alignment, jc) => {
        const [image] = xmlChildren(await bodyOf(doc(p(figure({ ...CHART, width: 100, alignment })))), W, 'p');
        expect(w(child(child(image, 'pPr'), 'jc'), 'val')).toBe(jc);
    });

    test.each([
        [2000, COLUMN_PX],
        [320.4, 320],
        [null, COLUMN_PX],
        [0, COLUMN_PX],
        [-50, COLUMN_PX],
        [Number.NaN, COLUMN_PX],
        ['300', COLUMN_PX],
    ])('width %p shows %p px wide, inside the column', async (width, px) => {
        expect(await widthsOf(doc(p(figure({ ...CHART, width }))))).toEqual([px]);
    });

    // 5 cm margins on A4 leave 6236 twips of column, 415 whole px.
    test("a figure wider than the doc's narrowed column writes at the column", async () => {
        const narrow = { ...DEFAULT_PAGE_SETUP, margin: { top: 20, right: 50, bottom: 20, left: 50 } };
        expect(await widthsOf(doc(p(figure({ ...CHART, width: 600 }))), narrow)).toEqual([415]);
        expect(await widthsOf(doc(p(figure({ ...CHART, width: 600 }))))).toEqual([600]);
    });

    test('without a width a figure is its natural size, capped at the column, half of it when wrapped', async () => {
        const natural = await widthsOf(
            doc(
                p(figure({ mediaName: 'diagram.svg' })),
                p(figure({ mediaName: 'photo.jpeg' })),
                p(figure({ ...CHART, layout: 'wrap-left' })),
                p(figure({ ...CHART, layout: 'wrap-right', width: 500 })),
            ),
        );
        expect(natural).toEqual([300, COLUMN_PX, 321, 500]);
        const extent = only(descendants(await bodyOf(doc(p(figure({ mediaName: 'photo.jpeg' })))), WP, 'extent'));
        expect([xmlAttr(extent, '', 'cx'), xmlAttr(extent, '', 'cy')]).toEqual(['6115050', '4586605']);
    });

    test("a figure in a list item is indented to the item's text and capped at what the indent leaves", async () => {
        const body = await bodyOf(doc(ul(li(p(text('x')), p(figure({ ...CHART, width: 2000 }))))));
        const image = xmlChildren(body, W, 'p')[1];
        expect(w(child(child(image, 'pPr'), 'ind'), 'left')).toBe('330');
        expect(descendants(body, WP, 'extent').map((extent) => Number(xmlAttr(extent, '', 'cx')) / 9525)).toEqual([
            620,
        ]);
    });

    // The editor's model: a paragraph's own margins sit outside and collapse as any paragraph's do; the figure's 0.75em
    // sits inside them and never collapses, so a reader that collapses spacing gets the sum written on both sides.
    describe('the figure box inside its paragraph', () => {
        const spaced = (before: number, after: number, runs: string, jc = 'center') =>
            `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/><w:jc w:val="${jc}"/></w:pPr>${runs}</w:p>`;

        test("a figure-only paragraph is the paragraph's margins plus the figure's, above and below", async () => {
            expect(
                await blocksOf(doc(p(text('above')), p(figure({ ...CHART, width: 100 })), p(text('below')))),
            ).toEqual([
                `<w:p>${run('above')}</w:p>`,
                spaced(220 + 165, 165 + 220, chart(100)),
                `<w:p>${run('below')}</w:p>`,
            ]);
        });

        test('the paragraph after collapses with the figure paragraph’s 1em, the figure’s 0.75em adding to it', async () => {
            const [, image] = await blocksOf(
                doc(p(text('x')), p(figure({ ...CHART, width: 100 })), heading(2, text('h'))),
            );
            const h2Before = Math.round(1.5 * 1.375 * 12 * 20);
            expect(image).toBe(spaced(385, 165 + h2Before, chart(100)));
        });

        test('a caption closes the box, the margin below under it, and a missing image leaves the caption the box', async () => {
            expect(await blocksOf(doc(p(figure({ ...CHART, width: 100, caption: 'Cap' })), p(text('below'))))).toEqual([
                spaced(165, 23, chart(100)),
                `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="23" w:after="385"/><w:jc w:val="center"/></w:pPr>${run('Cap')}</w:p>`,
                `<w:p>${run('below')}</w:p>`,
            ]);
            const [missing] = await blocksOf(doc(p(figure({ mediaName: 'gone', caption: 'Cap' }))));
            expect(missing).toBe(
                `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="${165 + 23}" w:after="385"/><w:jc w:val="center"/></w:pPr>${run('Cap')}</w:p>`,
            );
        });

        test('two figure paragraphs in a row keep both boxes and the 1em between them', async () => {
            const [first, second] = await blocksOf(
                doc(p(figure({ ...CHART, width: 100 })), p(figure({ ...CHART, width: 100 }))),
            );
            expect(first).toBe(spaced(165, 165 + 220 + 165, chart(100)));
            expect(second).toBe(spaced(165 + 220 + 165, 165 + 220, chart(100, 2)));
        });

        test('a figure after a table sits the table margin plus its own below it', async () => {
            const blocks = await blocksOf(doc(table(tr(td({}, p(text('cell'))))), p(figure({ ...CHART, width: 100 }))));
            expect(blocks[1]).toBe(spaced(165 + 165, 165 + 220, chart(100)));
        });

        // In an item the paragraph's 0.25em is below the table's 0.75em, which wins the collapse.
        test('a figure before a table sits its own margin plus the table margin above it', async () => {
            const blocks = await blocksOf(
                doc(ul(li(p(figure({ ...CHART, width: 100 })), table(tr(td({}, p(text('cell'))))))), p(text('x'))),
            );
            expect(blocks[0]).toBe(
                `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:before="165" w:after="${165 + 165}" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>${chart(100)}</w:p>`,
            );
        });
    });

    test('a block figure breaks the paragraph that holds it, the text on both sides kept, no margin at the split', async () => {
        expect(await blocksOf(doc(p(text('before '), figure({ ...CHART, width: 100 }), text(' after'))))).toEqual([
            `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run('before ')}</w:p>`,
            imageParagraph(chart(100), 'center', 165),
            `<w:p>${run(' after')}</w:p>`,
        ]);
    });

    test("a block figure in a heading leaves the pieces after it the heading's look, out of the navigator", async () => {
        const json = doc(p(text('x')), heading(2, text('Before '), figure({ ...CHART, width: 100 }), text(' after')));
        expect((await blocksOf(json)).slice(1)).toEqual([
            `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:after="0"/></w:pPr>${run('Before ')}</w:p>`,
            imageParagraph(chart(100), 'center', 165),
            `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:before="0"/><w:outlineLvl w:val="9"/></w:pPr>${run(' after')}</w:p>`,
        ]);
    });

    test('a wrapped figure is a borderless floating one-cell table before its paragraph, the row kept whole', async () => {
        const cell = floatingImage(chart(220)) + floatingCaption('Wrapped');
        expect(
            await blocksOf(
                doc(
                    p(
                        text('before '),
                        figure({ ...CHART, width: 220, layout: 'wrap-left', caption: 'Wrapped' }),
                        text('after'),
                    ),
                ),
            ),
        ).toEqual([floating('left', 220, cell), `<w:p>${run('before ')}${run('after')}</w:p>`]);
        const [right] = await blocksOf(doc(p(figure({ ...CHART, width: 220, layout: 'wrap-right' })), p(text('x'))));
        expect(right).toBe(floating('right', 220, floatingImage(chart(220))));
    });

    test('the line a wrapped figure floats from stays before a page break, the figure on its page', async () => {
        const [, line, pageBreak] = await blocksOf(
            doc(p(figure({ ...CHART, width: 220, layout: 'wrap-left' })), { type: 'pageBreak' }),
        );
        expect([line, pageBreak]).toEqual(['<w:p/>', PAGE_BREAK_XML]);
    });

    test("a wrapped figure in a list item or quote floats from its container's text edge, clear of the bullet and bar", async () => {
        const wrapped = (layout: string) => p(figure({ ...CHART, width: 100, layout }), text('beside'));
        const tables = xmlChildren(
            await bodyOf(
                doc(
                    ul(li(p(text('item')), wrapped('wrap-left'), ul(li(p(text('inner')), wrapped('wrap-left'))))),
                    quote(wrapped('wrap-left'), wrapped('wrap-right')),
                ),
            ),
            W,
            'tbl',
        ).map(xmlOf);
        const image = (id: number) => floatingImage(chart(100, id).replace('cy="2976563"', 'cy="595313"'));
        expect(tables).toEqual([
            floating('left', 100, image(1), 330),
            floating('left', 100, image(2), 660),
            floating('left', 100, image(3), 265),
            floating('right', 100, image(4)),
        ]);
    });

    // The editor's trailing break keeps the line of a paragraph that holds only a float.
    test('a paragraph holding only a wrapped figure keeps its line, which keeps two floating tables apart', async () => {
        const left = figure({ ...CHART, width: 100, layout: 'wrap-left' });
        const right = figure({ ...CHART, width: 100, layout: 'wrap-right' });
        const blocks = await blocksOf(doc(p(left), p(right, text('flows'))));
        expect(blocks.map((block) => block.slice(0, 6))).toEqual(['<w:tbl', '<w:p/>', '<w:tbl', '<w:p><']);
        expect(blocks[3]).toBe(`<w:p>${run('flows')}</w:p>`);
        expect((await blocksOf(doc(p(text('x')), p(left)))).slice(1).map((block) => block.slice(0, 6))).toEqual([
            '<w:tbl',
            '<w:p/>',
        ]);
        expect((await blocksOf(doc(p(left)))).map((block) => block.slice(0, 6))).toEqual(['<w:tbl', '<w:p/>']);
    });

    test('a floating figure keeps no table margin, and stays apart from an in-flow table', async () => {
        const left = figure({ ...CHART, width: 100, layout: 'wrap-left' });
        const blocks = await blocksOf(doc(table(tr(td({}, p(text('cell'))))), p(left, text('next'))));
        expect(blocks.map((block) => block.slice(0, 6))).toEqual(['<w:tbl', '<w:p><', '<w:tbl', '<w:p><']);
        expect(blocks[1]).toBe('<w:p><w:pPr><w:pStyle w:val="Spacer"/><w:spacing w:before="165"/></w:pPr></w:p>');
        expect(blocks[3]).toBe(`<w:p>${run('next')}</w:p>`);
    });

    // The Quote style draws the bar on the quote's text; a paragraph of any other style draws it directly, or it breaks.
    test("in a quote a figure, its caption, an item's clearing break and a done task draw the quote's bar", async () => {
        const bar = '<w:pBdr><w:left w:val="single" w:sz="18" w:space="11" w:color="D1D5DB"/></w:pBdr>';
        const paragraphs = await paragraphsOf(
            doc(
                quote(
                    p(text('quoted')),
                    p(figure({ ...CHART, width: 100 })),
                    p(figure({ mediaName: 'gone', caption: 'Cap' })),
                    ol({}, li(p(figure({ ...CHART, width: 100, layout: 'wrap-left' }), text('beside')))),
                    tasks(task(true, p(text('done')))),
                ),
            ),
        );
        expect(
            paragraphs.map((paragraph) => [
                paragraph.match(/<w:pStyle w:val="(\w+)"\/>/)?.[1],
                paragraph.includes(bar),
                paragraph.match(/<w:ind w:left="(\d+)"/)?.[1],
            ]),
        ).toEqual([
            ['Quote', false, undefined],
            [undefined, true, '265'],
            ['Caption', true, '265'],
            ['Quote', false, undefined],
            ['Spacer', true, '265'],
            ['TaskDone', true, '595'],
        ]);
    });

    test("a wrapped figure in an item's first paragraph leaves the number on its text", async () => {
        const body = await bodyOf(doc(ul(li(p(figure({ ...CHART, width: 100, layout: 'wrap-left' }), text('item'))))));
        expect(shape(body)).toEqual(['tbl', 'p', 'p', 'sectPr']);
        expect(w(child(child(child(xmlChildren(body, W, 'p')[0], 'pPr'), 'numPr'), 'numId'), 'val')).toBe('1');
    });

    test('an item whose first paragraph holds only a wrapped figure keeps its number or checkbox on the emptied holder', async () => {
        const wrapped = p(figure({ ...CHART, width: 100, layout: 'wrap-left' }));
        const body = await bodyOf(doc(ol({}, li(wrapped), li(p(text('two'))))));
        expect(shape(body)).toEqual(['tbl', 'p', 'p', 'p', 'sectPr']);
        const numbered = (after: number, runs: string) =>
            `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="${after}"/></w:pPr>${runs}</w:p>`;
        expect(xmlChildren(body, W, 'p').map(xmlOf)).toEqual([
            numbered(55, ''),
            clearing(55),
            numbered(220, run('two')),
        ]);

        // The text after the figure starts below the number, unnumbered, as the editor and the PDF draw it.
        const item = await bodyOf(doc(ol({}, li(wrapped, p(text('text'))))));
        expect(shape(item)).toEqual(['tbl', 'p', 'p', 'p', 'sectPr']);
        expect(xmlChildren(item, W, 'p').map(xmlOf)).toEqual([
            numbered(55, ''),
            `<w:p><w:pPr><w:spacing w:after="55"/><w:ind w:left="330"/></w:pPr>${run('text')}</w:p>`,
            clearing(220),
        ]);

        const checklist = await bodyOf(doc(tasks(task(false, wrapped))));
        expect(shape(checklist)).toEqual(['tbl', 'p', 'p', 'sectPr']);
        expect(shape(xmlChildren(checklist, W, 'p')[0])).toEqual(['pPr', 'sdt', 'r']);
    });

    // The editor's item contains its floats; Word and LibreOffice draw the next item beside one unless a break clears it.
    test('an item holding a wrapped figure ends in a clearing break on a hairline, the list margin below it', async () => {
        const wrapped = p(figure({ ...CHART, width: 100, layout: 'wrap-left' }), text('beside'));
        const body = await bodyOf(doc(ul(li(wrapped), li(p(text('next')))), p(text('after'))));
        expect(xmlChildren(body, W, 'p').map(xmlOf).slice(1)).toEqual([
            clearing(55),
            `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="220"/></w:pPr>${run('next')}</w:p>`,
            `<w:p>${run('after')}</w:p>`,
        ]);
        expect(shape(await bodyOf(doc(ul(li(p(text('plain')))))))).toEqual(['p', 'sectPr']);
    });

    test('an item clears only its own floats: a nested item holding one clears it, and the item around it adds none', async () => {
        const wrapped = () => p(figure({ ...CHART, width: 100, layout: 'wrap-left' }), text('beside'));
        const clearings = async (json: JSONContent) =>
            (await paragraphsOf(json)).flatMap((paragraph, index) => (paragraph.includes('w:clear') ? [index] : []));
        expect(await clearings(doc(ul(li(p(text('outer')), ul(li(wrapped())))), p(text('after'))))).toEqual([2]);
        expect(await clearings(doc(ul(li(wrapped(), ul(li(wrapped())))), p(text('after'))))).toEqual([2]);
        expect(await clearings(doc(ul(li(wrapped(), ul(li(p(text('inner')))))), p(text('after'))))).toEqual([2]);
    });

    test("an item that opens with a missing figure's caption keeps its number or checkbox on a holder above it", async () => {
        // The holder's 0.25em, then the caption's box.
        const caption = `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="${55 + 165 + 23}" w:after="${55 + 165}"/><w:ind w:left="330"/><w:jc w:val="center"/></w:pPr>${run('Cap')}</w:p>`;
        const numbered = (after: number, runs: string) =>
            `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="${after}"/></w:pPr>${runs}</w:p>`;
        for (const layout of [undefined, 'wrap-left']) {
            const missing = p(figure({ mediaName: 'gone', caption: 'Cap', layout }));
            expect(await paragraphsOf(doc(ol({}, li(missing), li(p(text('two'))))))).toEqual([
                numbered(55, ''),
                caption,
                numbered(220, run('two')),
            ]);
            const checklist = xmlChildren(await bodyOf(doc(tasks(task(false, missing)))), W, 'p');
            expect(checklist.map(shape)).toEqual([
                ['pPr', 'sdt', 'r'],
                ['pPr', 'r'],
            ]);
        }
    });

    test('a figure whose media is missing writes its caption, as the HTML does, aligned as the figure', async () => {
        // The caption is the box: the figure's 0.75em and the caption's own margin above it.
        const caption = (jc: string, before: number, after: number) =>
            `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="${before}" w:after="${after}"/><w:jc w:val="${jc}"/></w:pPr>${run('Lost')}</w:p>`;
        expect(
            await blocksOf(
                doc(
                    p(text('a'), figure({ mediaName: 'gone', caption: 'Lost', alignment: 'right' }), text('b')),
                    p(figure({ mediaName: 'gone', caption: 'Lost', layout: 'wrap-left', alignment: 'right' })),
                ),
            ),
        ).toEqual([
            `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run('a')}</w:p>`,
            caption('right', 165 + 23, 165),
            `<w:p>${run('b')}</w:p>`,
            caption('center', 220 + 165 + 23, 165 + 220),
        ]);
    });

    test('a chart is a Word chart, its part drawn from the spec with its numbers inline, at its width, its caption kept', async () => {
        const sample = sampleChartSpec('column');
        const json = doc(p(chartNode({ ...PARTS_OF_COLUMN, width: 480, height: 300, caption: 'Points' })));
        const cx = 480 * 9525;
        const cy = 300 * 9525;
        expect(await blocksOf(json)).toEqual([
            imageParagraph(
                `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="1" name="Chart 1" descr="Where a star's light goes"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${C_NS}"><c:chart r:id="rId5"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
                'center',
                23,
            ),
            `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:spacing w:before="23" w:after="385"/><w:jc w:val="center"/></w:pPr>${run('Points')}</w:p>`,
        ]);
        const zip = await unzip(json);
        expect((await relationshipsOf(zip)).slice(4)).toEqual([['rId5', `${R}/chart`, 'charts/chart1.xml']]);
        expect(zip.names().filter((name) => name.startsWith('word/media/'))).toEqual([]);
        const overrides = xmlChildren(await part(zip, '[Content_Types].xml'), CONTENT_TYPES, 'Override');
        expect(
            overrides.find((override) => xmlAttr(override, '', 'PartName') === '/word/charts/chart1.xml')?.attributes[
                'ContentType'
            ],
        ).toBe(CHART_CONTENT_TYPE);
        const read = readChart(await part(zip, 'word/charts/chart1.xml'), {
            theme: CHART_THEME,
            data: 'cache',
            emuPerPx: EMU_PER_PX,
        });
        expect('spec' in read && seriesIdsByPlace(read.spec)).toEqual(seriesIdsByPlace(sample));
    });

    test('an area chart is a Word area chart that reads back as its spec, its gap as zero', async () => {
        const sample = sampleChartSpec('area');
        const zip = await unzip(doc(p(chartNode(sampleChartParts('area')))));
        const read = readChart(await part(zip, 'word/charts/chart1.xml'), {
            theme: CHART_THEME,
            data: 'cache',
            emuPerPx: EMU_PER_PX,
        });
        const blanks = { ...sample.chart, blanks: 'zero' } as const;
        expect('spec' in read && seriesIdsByPlace(read.spec)).toEqual(seriesIdsByPlace({ ...sample, chart: blanks }));
    });

    test('a chart whose look no chart part paints is counted once, a flat one not', () => {
        const hatched = serializeFill({ type: 'solid', color: '#ff0000', style: 'hachure' });
        const flat = chartNode(PARTS_OF_COLUMN);
        expect(lossesOf(doc(p(flat)))).toEqual([]);
        for (const look of [
            { roughness: 1 },
            { fill: hatched },
            { strokeStyle: 'dashed', strokeColor: '#000000' },
            { axisStyle: 'dotted' },
            { seriesFillStyle: 'cross-hatch' },
        ]) {
            expect(
                lossesOf(doc(p(flat), p(chartNode({ ...PARTS_OF_COLUMN, ...look, roughness: look.roughness ?? 0 })))),
            ).toEqual([{ code: 'charts-simplified', count: 1 }]);
        }
        const both = chartNode({ ...PARTS_OF_COLUMN, roughness: 2, axisStyle: 'dashed', fill: hatched });
        expect(lossesOf(doc(p(both)))).toEqual([{ code: 'charts-simplified', count: 1 }]);
        const plain = chartNode({ ...PARTS_OF_COLUMN, roughness: 0, seriesFillStyle: 'none', strokeStyle: 'dashed' });
        expect(lossesOf(doc(p(plain)))).toEqual([]);
    });

    test('a chart embeds its numbers in a workbook of its own, as Word does, whose cells every ref names', async () => {
        const zip = await unzip(doc(p(chartNode(PARTS_OF_COLUMN)), p(chartNode(sampleChartParts('line')))));
        for (const [n, chartPath] of ['word/charts/chart1.xml', 'word/charts/chart2.xml'].entries()) {
            const { chart, sheet, path } = embeddedWorkbookOf(zip, chartPath);
            expect(path).toBe(`word/embeddings/Microsoft_Excel_Worksheet${n + 1}.xlsx`);
            const refs = refsAgainstCells(chart, sheet);
            expect(refs.length).toBeGreaterThan(0);
            for (const { formula, cache, cells } of refs) expect({ formula, cells }).toEqual({ formula, cells: cache });
        }
        const defaults = xmlChildren(await part(zip, '[Content_Types].xml'), CONTENT_TYPES, 'Default');
        const xlsx = defaults.find((entry) => xmlAttr(entry, '', 'Extension') === 'xlsx');
        expect(xlsx && xmlAttr(xlsx, '', 'ContentType')).toBe(
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        const plain = xmlChildren(
            await part(await unzip(doc(p(text('No chart')))), '[Content_Types].xml'),
            CONTENT_TYPES,
            'Default',
        );
        expect(plain.map((entry) => xmlAttr(entry, '', 'Extension'))).not.toContain('xlsx');
    });

    test("a chart's font is embedded as its text's is", async () => {
        const json = doc(p(chartNode({ ...sampleChartParts('column', 'Source Serif 4'), width: 480, height: 300 })));
        const zip = await unzip(json);
        const fonts = xmlChildren(await part(zip, 'word/fontTable.xml'), W, 'font');
        const serif = fonts.find((font) => xmlAttr(font, W, 'name') === 'Source Serif 4');
        expect(serif && xmlElements(serif).map((element) => element.local)).toContain('embedRegular');
        expect(serif && xmlElements(serif).map((element) => element.local)).toContain('embedBold');
    });

    test('a sketched, hatched, dashed chart on a gradient is a Word chart all the same, drawn plain', async () => {
        const fill = serializeFill({ type: 'gradient', from: '#ffeeaa', to: '#ffffff', angle: 90, style: 'hachure' });
        const look = { roughness: 2, seed: 5, strokeStyle: 'dashed', strokeColor: '#336699', fill };
        const json = doc(p(chartNode({ ...PARTS_OF_COLUMN, ...look })));
        const zip = await unzip(json);
        expect(zip.names().filter((name) => name.startsWith('word/charts/'))).toEqual([
            'word/charts/chart1.xml',
            'word/charts/_rels/chart1.xml.rels',
        ]);
        expect(zip.names().filter((name) => name.startsWith('word/media/'))).toEqual([]);
        const chart = await part(zip, 'word/charts/chart1.xml');
        expect(descendants(chart, A_NS, 'prstDash')).toEqual([]);
        expect(descendants(chart, A_NS, 'gradFill')).toEqual([]);
    });

    test("a chart whose spec doesn't parse, or holds range data a doc can't read, keeps its caption alone, as a figure without media does", async () => {
        const range = { source: 'range', categories: null, series: [] };
        const charts = doc(
            p(
                text('a'),
                chartNode({ ...PARTS_OF_COLUMN, specData: '{', caption: 'Lost', alignment: 'right' }),
                text('b'),
            ),
            p(chartNode({ caption: 'Lost', layout: 'wrap-left', alignment: 'right' })),
            p(chartNode({ ...PARTS_OF_COLUMN, specData: JSON.stringify(range), caption: 'Lost' })),
        );
        const figures = doc(
            p(text('a'), figure({ mediaName: 'gone', caption: 'Lost', alignment: 'right' }), text('b')),
            p(figure({ mediaName: 'gone', caption: 'Lost', layout: 'wrap-left', alignment: 'right' })),
            p(figure({ mediaName: 'gone', caption: 'Lost' })),
        );
        expect(await blocksOf(charts)).toEqual(await blocksOf(figures));
        expect((await unzip(charts)).names().filter((name) => name.startsWith('word/charts/'))).toEqual([]);
        expect(lossesOf(charts)).toEqual([{ code: 'charts-dropped', count: 3 }]);
        expect(lossesOf(figures)).toEqual([{ code: 'images-dropped', count: 3 }]);
    });

    test('an SVG is its PNG blip with the SVG beside it, each a part and an image relationship', async () => {
        const json = doc(p(figure({ mediaName: 'diagram.svg', width: 200 })));
        const zip = await unzip(json);
        expect(await blocksOf(json)).toEqual([
            imageParagraph(
                drawing({ id: 1, px: 200, ratio: 150 / 300, part: 'image1.png', embed: 'rId5', svg: 'rId6' }),
            ),
        ]);
        const svgNs = 'http://schemas.microsoft.com/office/drawing/2016/SVG/main';
        const svgBlip = only(descendants(await part(zip, 'word/document.xml'), svgNs, 'svgBlip'));
        expect(xmlAttr(svgBlip, R, 'embed')).toBe('rId6');
        expect((await relationshipsOf(zip)).slice(4)).toEqual([
            ['rId5', IMAGE_REL, 'media/image1.png'],
            ['rId6', IMAGE_REL, 'media/image1.svg'],
        ]);
        expect((await part(zip, 'word/media/image1.svg')).local).toBe('svg');
        expect(entryText(zip, 'word/media/image1.png')).toBe('diagram png');
    });

    test('a raster is its PNG or JPEG part as prepared, and no WebP type is declared', async () => {
        const zip = await unzip(doc(p(figure({ mediaName: 'photo.jpeg' })), p(figure(CHART))));
        expect((await relationshipsOf(zip)).slice(4)).toEqual([
            ['rId5', IMAGE_REL, 'media/image1.jpeg'],
            ['rId6', IMAGE_REL, 'media/image2.png'],
        ]);
        expect(entryText(zip, 'word/media/image1.jpeg')).toBe('photo jpeg');
        // Stored, not deflated: the bytes stand in the zip as prepared.
        const bytes = await docx(doc(p(figure({ mediaName: 'photo.jpeg' }))));
        expect(Buffer.from(bytes).includes('photo jpeg')).toBe(true);
        const types = await part(zip, '[Content_Types].xml');
        const extensions = xmlChildren(types, CONTENT_TYPES, 'Default').map((d) => xmlAttr(d, '', 'Extension'));
        expect(extensions).not.toContain('webp');
        expect(extensions).toEqual(expect.arrayContaining(['png', 'jpeg', 'svg']));
    });

    test('media one doc shows twice is one part and one relationship, and every drawing has its own id', async () => {
        const zip = await unzip(
            doc(p(figure({ ...CHART, width: 100 })), p(figure({ ...CHART, width: 200, layout: 'wrap-left' }))),
        );
        expect((await relationshipsOf(zip)).slice(4)).toEqual([['rId5', IMAGE_REL, 'media/image1.png']]);
        expect(zip.names().filter((path) => path.startsWith('word/media/'))).toEqual(['word/media/image1.png']);
        const document = await part(zip, 'word/document.xml');
        expect(descendants(document, WP, 'docPr').map((docPr) => xmlAttr(docPr, '', 'id'))).toEqual(['1', '2']);
        expect(
            descendants(document, 'http://schemas.openxmlformats.org/drawingml/2006/picture', 'cNvPr').map((cNvPr) =>
                xmlAttr(cNvPr, '', 'id'),
            ),
        ).toEqual(['1', '2']);
    });

    test('alt text is escaped into both descriptions, and a comment on the figure adds nothing yet', async () => {
        const plain = await blocksOf(doc(p(figure({ ...CHART, width: 100, alt: 'a < b & "c"' }))));
        const docPr = only(descendants(await bodyOf(doc(p(figure({ ...CHART, alt: 'a < b & "c"' })))), WP, 'docPr'));
        expect(xmlAttr(docPr, '', 'descr')).toBe('a < b & "c"');
        expect(
            await blocksOf(doc(p(figure({ ...CHART, width: 100, alt: 'a < b & "c"', commentCardId: 'card-1' })))),
        ).toEqual(plain);
    });

    test('a figure with a data: src and no media name draws the media item named by that src', async () => {
        const src = 'data:image/png;base64,iVBORw0KGgo=';
        const pasted: ExportMedia[] = [
            { name: src, contentType: 'image/png', data: toTransferableText('pasted png'), width: 800, height: 500 },
        ];
        const json = doc(p(figure({ src, width: 320 })), p(figure({ src, mediaName: 'gone' })));
        expect(await blocksOf(json, pasted)).toEqual([
            imageParagraph(drawing({ id: 1, px: 320, ratio: 500 / 800, part: 'image1.png', embed: 'rId5' })),
            '<w:p/>',
        ]);
        const zip = await unzip(json, undefined, pasted);
        expect((await relationshipsOf(zip)).slice(4)).toEqual([['rId5', IMAGE_REL, 'media/image1.png']]);
        expect(entryText(zip, 'word/media/image1.png')).toBe('pasted png');
    });

    // A PNG named x as the prep would hand it over, but for what each case changes.
    const media = (over: Partial<ExportMedia>): ExportMedia[] => [
        { name: 'x', contentType: 'image/png', data: toTransferableText('x'), width: 10, height: 10, ...over },
    ];

    test.each([
        ['missing media', { mediaName: 'gone' }, media({})],
        ['an external src', { src: 'https://example.com/x.png' }, media({})],
        ['a WebP', { mediaName: 'x' }, media({ contentType: 'image/webp' })],
        ['an SVG without its PNG', { mediaName: 'x' }, media({ contentType: 'image/svg+xml' })],
        ['no width', { mediaName: 'x' }, media({ width: undefined })],
        ['a zero height', { mediaName: 'x' }, media({ height: 0 })],
        ['an infinite width', { mediaName: 'x' }, media({ width: Number.POSITIVE_INFINITY })],
    ])('a figure with %s writes nothing, and its paragraph keeps its text', async (_case, attrs, prepared) => {
        const json = doc(p(text('a'), figure(attrs), text('b')), p(figure(attrs)));
        expect(await blocksOf(json, prepared)).toEqual([`<w:p>${run('a')}${run('b')}</w:p>`, '<w:p/>']);
        const zip = await unzip(json, undefined, prepared);
        expect(zip.names().filter((path) => path.startsWith('word/media/'))).toEqual([]);
        expect((await relationshipsOf(zip)).map(([, type]) => type)).not.toContain(IMAGE_REL);
        expect(lossesOf(json, prepared)).toEqual([{ code: 'images-dropped', count: 2 }]);
        const plain = await unzip(json, undefined, media({}));
        expect(plain.names().filter((path) => path.startsWith('word/media/'))).toEqual(
            'mediaName' in attrs && attrs.mediaName === 'x' ? ['word/media/image1.png'] : [],
        );
    });

    test('a figure that names no picture writes its caption and loses nothing', async () => {
        const json = doc(p(figure({ caption: 'Only words' })));
        expect(await blocksOf(json)).toHaveLength(1);
        expect(lossesOf(json)).toEqual([]);
    });

    // Eigen places the box from its paragraph's padding box, Word from the text column and the top of the paragraph's
    // space before (J1 § 4, § 14).
    describe('in front of and behind the text', () => {
        const EMU = 9525;
        // A4's 21 cm in whole px: a positioned figure may span the paper, not only the column.
        const PAPER_PX = 793;

        // The anchor exactly as the writer writes it, around the inline drawing's graphic.
        function anchored(o: Parameters<typeof drawing>[0] & { x: number; y: number; behind?: boolean }): string {
            const head = `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${251658240 + o.id}" behindDoc="${o.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>${o.x}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="line"><wp:posOffset>${o.y}</wp:posOffset></wp:positionV>`;
            return drawing(o)
                .replace('<wp:inline distT="0" distB="0" distL="0" distR="0">', head)
                .replace(
                    '<wp:effectExtent l="0" t="0" r="0" b="0"/>',
                    '<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>',
                )
                .replace('</wp:inline>', '</wp:anchor>');
        }

        const front = (attrs: Record<string, unknown> = {}) =>
            figure({ ...CHART, width: 320, layout: 'front', offsetX: 40, offsetY: 12, ...attrs });
        const chartAt = (o: { id?: number; x: number; y: number; behind?: boolean }) =>
            anchored({ id: 1, px: 320, ratio: 500 / 800, part: 'image1.png', embed: 'rId5', ...o });

        // Each anchor's horizontal and vertical posOffset, in px to a hundredth.
        async function placesOf(json: JSONContent): Promise<number[][]> {
            return descendants(await bodyOf(json), WP, 'anchor').map((anchor) =>
                descendants(anchor, WP, 'posOffset').map((offset) => hundredths(Number(xmlText(offset)) / EMU)),
            );
        }
        const hundredths = (px: number) => Math.round(px * 100) / 100;

        test('is an anchor run at the start of its paragraph, which is not split, an anchor-only one keeping its line', async () => {
            expect(await blocksOf(doc(p(front(), text('Over it.')), p(front())))).toEqual([
                `<w:p>${chartAt({ x: 40 * EMU, y: 12 * EMU })}${run('Over it.')}</w:p>`,
                `<w:p>${chartAt({ id: 2, x: 40 * EMU, y: 12 * EMU })}</w:p>`,
            ]);
        });

        test('behind the text is behindDoc, and each layer stacks in document order', async () => {
            const anchors = descendants(
                await bodyOf(doc(p(front({ layout: 'behind' }), front(), text('x')), p(front({ layout: 'behind' })))),
                WP,
                'anchor',
            );
            expect(
                anchors.map((anchor) => [xmlAttr(anchor, '', 'behindDoc'), xmlAttr(anchor, '', 'relativeHeight')]),
            ).toEqual([
                ['1', '251658241'],
                ['0', '251658242'],
                ['1', '251658243'],
            ]);
        });

        test("X counts from the text column, past a paragraph's own indent, a list's and a quote's", async () => {
            const listed = LIST_LEVEL / 15;
            const quoted = QUOTE_LOOK.indent / 15;
            expect(
                await placesOf(
                    doc(
                        p(front(), text('Plain')),
                        { type: 'paragraph', attrs: { indentLeft: 36 }, content: [front(), text('Indented')] },
                        ul(li(p(front(), text('Listed')))),
                        quote(p(front({ offsetX: -10 }), text('Quoted'))),
                    ),
                ),
            ).toEqual([
                [40, 12],
                [88, 12],
                [hundredths(40 + listed), 12],
                [hundredths(-10 + quoted), 12],
            ]);
        });

        // Y = offsetY − P, P the padding Eigen draws above the text inside the box: the anchor counts from the line, so
        // the space above the paragraph and how a reader spaces it don't move it.
        test("Y counts from the paragraph's first line, less the padding Eigen draws above the text in its box", async () => {
            const spaced = { ...DEFAULT_NORMAL_STYLE, spaceBefore: 6 };
            const places = async (json: JSONContent, normal = DEFAULT_NORMAL_STYLE) => {
                const zip = openZip(docx(json, undefined, undefined, undefined, {}, normal));
                const document = await part(zip, 'word/document.xml');
                return descendants(document, WP, 'posOffset').map((offset) => Number(xmlText(offset)) / EMU);
            };
            // An own space before is padding inside the box.
            expect(
                await places(
                    doc(p(text('x')), { type: 'paragraph', attrs: { spaceBefore: 12 }, content: [front(), text('y')] }),
                ),
            ).toEqual([40, -4]);
            // A heading's style space before is a margin outside the box.
            expect(await places(doc(p(text('x')), heading(2, front(), text('Heading'))))).toEqual([40, 12]);
            // The Normal's space before is padding too, after a list and under a table; in a list item there is none.
            expect(await places(doc(ul(li(p(text('x')))), p(front(), text('y'))), spaced)).toEqual([40, 4]);
            expect(await places(doc(table(tr(td({}, p(text('x'))))), p(front(), text('y'))), spaced)).toEqual([40, 4]);
            expect(await places(doc(ul(li(p(front(), text('x'))))), spaced)).toEqual([40 + LIST_LEVEL / 15, 12]);
        });

        test('is as wide as its width, capped at the paper, not the column', async () => {
            expect(
                await widthsOf(
                    doc(
                        p(front({ width: 700 })),
                        p(front({ width: 2000 })),
                        p(front({ mediaName: 'diagram.svg', width: null })),
                    ),
                ),
            ).toEqual([700, PAPER_PX, 300]);
        });

        test('a chart in front of the text is an anchored chart', async () => {
            const anchor = only(
                descendants(
                    await bodyOf(
                        doc(
                            p(
                                chartNode({
                                    ...PARTS_OF_COLUMN,
                                    width: 480,
                                    height: 297,
                                    layout: 'front',
                                    offsetX: 5,
                                    offsetY: 6,
                                }),
                                text('x'),
                            ),
                        ),
                    ),
                    WP,
                    'anchor',
                ),
            );
            expect(shape(anchor)).toEqual([
                'simplePos',
                'positionH',
                'positionV',
                'extent',
                'effectExtent',
                'wrapNone',
                'docPr',
                'cNvGraphicFramePr',
                'graphic',
            ]);
            expect(descendants(anchor, C_NS, 'chart')).toHaveLength(1);
        });

        test('in a table cell, a note or a band it is written in line, as a block', async () => {
            const json = doc(
                table(tr(td({}, p(front(), text('In a cell'))))),
                p(text('Noted'), { type: 'footnote', content: [p(front(), text('In a note'))] }),
            );
            const zip = await unzip(json, undefined, undefined, undefined, {
                header: doc(p(front(), text('In a band'))),
            });
            for (const path of ['word/document.xml', 'word/footnotes.xml', 'word/header1.xml']) {
                const root = await part(zip, path);
                expect([path, descendants(root, WP, 'anchor').length, descendants(root, WP, 'inline').length]).toEqual([
                    path,
                    0,
                    1,
                ]);
            }
        });

        test('one whose picture is missing writes nothing and is counted, its paragraph keeping its text', async () => {
            const json = doc(p(front({ mediaName: 'gone' }), text('x')));
            expect(await blocksOf(json)).toEqual([`<w:p>${run('x')}</w:p>`]);
            expect(lossesOf(json)).toEqual([{ code: 'images-dropped', count: 1 }]);
        });
    });
});

// The package's Word equations, each stored as the import will store it.
const corpusDoc = (equations: { row: MathRow; display: boolean }[]) =>
    doc(...equations.map(({ row, display }) => p(equation(writeMathml(row), display))));

describe('docx writer — equations', () => {
    const t = (value: string) => `<m:t xml:space="preserve">${value}</m:t>`;
    // The all-features doc's two equations as Word writes them; OMML has no slot for the typed LaTeX.
    const FRACTION_OMML = `<m:oMath><m:f><m:num><m:r><w:rPr><w:color w:val="C00000"/></w:rPr>${t('a')}</m:r><m:r>${t('+b')}</m:r></m:num><m:den><m:r>${t('2')}</m:r></m:den></m:f></m:oMath>`;
    const SUM_OMML = `<m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub><m:r>${t('i=1')}</m:r></m:sub><m:sup><m:r>${t('n')}</m:r></m:sup><m:e><m:sSup><m:e><m:r>${t('i')}</m:r></m:e><m:sup><m:r>${t('2')}</m:r></m:sup></m:sSup></m:e></m:nary></m:oMath>`;

    test('an inline equation is an m:oMath beside the runs, not inside one', async () => {
        const fraction = equation(writeMathml(GOLDEN_FRACTION));
        expect(await paragraphsOf(doc(p(text('Half is '), fraction, text('.'))))).toEqual([
            `<w:p>${run('Half is ')}${FRACTION_OMML}${run('.')}</w:p>`,
        ]);
    });

    // As Word's own: Change to Display splits the paragraph, and LibreOffice draws one beside text inline.
    test('a display equation is an m:oMathPara in a paragraph of its own, the text on both sides kept', async () => {
        const sum = equation(writeMathml(GOLDEN_SUM), true);
        expect(await paragraphsOf(doc(p(text('Sum:'), sum, text(' for every n.')), p(sum)))).toEqual([
            `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run('Sum:')}</w:p>`,
            `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><m:oMathPara>${SUM_OMML}</m:oMathPara></w:p>`,
            `<w:p>${run(' for every n.')}</w:p>`,
            `<w:p><m:oMathPara>${SUM_OMML}</m:oMathPara></w:p>`,
        ]);
    });

    test("a display equation in a heading leaves the pieces after it the heading's look, out of the navigator", async () => {
        const json = doc(p(text('x')), heading(2, text('Before'), equation(writeMathml(GOLDEN_SUM), true)));
        expect((await paragraphsOf(json)).slice(1)).toEqual([
            `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:after="0"/></w:pPr>${run('Before')}</w:p>`,
            `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:spacing w:before="0"/><w:outlineLvl w:val="9"/></w:pPr><m:oMathPara>${SUM_OMML}</m:oMathPara></w:p>`,
        ]);
    });

    test('a display equation in a list item leaves the number on the text before it', async () => {
        const json = doc(ol({}, li(p(text('a'), equation(writeMathml(GOLDEN_SUM), true), text('b')))));
        const numbered = (await paragraphsOf(json)).map((paragraph) => paragraph.includes('<w:numPr>'));
        expect(numbered).toEqual([true, false, false]);
    });

    // CT_OMath's content is optional, and LibreOffice opens an empty math zone, as the editor draws an empty box.
    test('an empty equation, or a string the parser refuses, is an empty m:oMath', async () => {
        const empty = [equation(''), equation('x^2'), equation(`<math xmlns="${MATHML_NAMESPACE}"><mi>x</mi>`)];
        expect(await paragraphsOf(doc(...empty.map((node) => p(node)), p(equation('', true))))).toEqual([
            ...empty.map(() => '<w:p><m:oMath/></w:p>'),
            '<w:p><m:oMathPara><m:oMath/></m:oMathPara></w:p>',
        ]);
    });

    test('a tree past a bound writes its LaTeX as normal text in the equation, as the editor draws it', async () => {
        const deep = `${'<mrow>'.repeat(MATH_LIMITS.depth + 1)}<mi>x</mi>${'</mrow>'.repeat(MATH_LIMITS.depth + 1)}`;
        const mathml = `<math xmlns="${MATHML_NAMESPACE}"><semantics>${deep}<annotation encoding="application/x-tex">\\sqrt{x}</annotation></semantics></math>`;
        expect(await paragraphsOf(doc(p(equation(mathml))))).toEqual([
            `<w:p><m:oMath><m:r><m:rPr><m:nor/></m:rPr>${t('\\sqrt{x}')}</m:r></m:oMath></w:p>`,
        ]);
    });

    // The Yjs binding keeps marks only on text, so an equation ends a link; a marked one sits inside it, where
    // CT_Hyperlink's content admits math (EG_PContent → EG_RunLevelElements → EG_MathContent).
    test('an equation between two runs of a link splits it; one carrying the link sits inside', async () => {
        const link = { type: 'link', attrs: { href: 'https://example.com/x' } };
        const x = writeMathml([{ kind: 'identifier', text: 'x' }]);
        const names = (element: XmlElement) => xmlElements(element).map((e) => e.name);
        const [split, inside] = xmlChildren(
            await bodyOf(
                doc(
                    p(text('see ', link), equation(x), text(' here', link)),
                    p(text('see ', link), { ...equation(x), marks: [link] }, text(' here', link)),
                ),
            ),
            W,
            'p',
        );
        if (!split || !inside) throw new Error('expected two paragraphs');
        expect(names(split)).toEqual(['w:hyperlink', 'm:oMath', 'w:hyperlink']);
        expect(names(inside)).toEqual(['w:hyperlink']);
        expect(xmlElements(inside).flatMap(names)).toEqual(['w:r', 'm:oMath', 'w:r']);
    });

    // C1 through the real writer: each of the package's Word equations, stored as the import will store it, is in
    // document.xml as the tree it was stored from.
    test('the 108 corpus equations come back from document.xml as the trees they were stored from', async () => {
        const stored = corpusEquations();
        const zip = await unzip(corpusDoc(stored));
        const document = parseOoxml(entryText(zip, 'word/document.xml') ?? '');
        const body = document && xmlChild(document, W, 'body');
        if (!body) throw new Error('no w:body');
        const written = xmlChildren(body, W, 'p').map((paragraph) => {
            const math = only(xmlElements(paragraph));
            const display = math.local === 'oMathPara';
            return { row: readOmml(display ? only(xmlElements(math)) : math), display };
        });
        expect(written).toHaveLength(108);
        expect(written).toStrictEqual(stored);
    });
});

// ECMA-376 sequence orders, the test's own oracle: Word calls a file with a child out of order unreadable. A child
// missing from its list fails too, so a writer that starts emitting it extends the list here.
const SEQUENCES: Record<string, string[]> = {
    pPr: [
        ...['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr'],
        ...['suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap'],
        ...['overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid'],
        ...['spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection'],
        ...['textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'],
    ],
    rPr: [
        ...['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline'],
        ...['shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w'],
        ...['kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign'],
        ...['rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'],
    ],
    style: [
        ...['name', 'aliases', 'basedOn', 'next', 'link', 'autoRedefine', 'hidden', 'uiPriority', 'semiHidden'],
        ...['unhideWhenUsed', 'qFormat', 'locked', 'personal', 'personalCompose', 'personalReply', 'rsid', 'pPr'],
        ...['rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr'],
    ],
    docDefaults: ['rPrDefault', 'pPrDefault'],
    sdt: ['sdtPr', 'sdtEndPr', 'sdtContent'],
    docPartObj: ['docPartGallery', 'docPartCategory', 'docPartUnique'],
    pBdr: ['top', 'left', 'bottom', 'right', 'between', 'bar'],
    tbl: ['tblPr', 'tblGrid', 'tr'],
    tblPr: [
        ...['tblStyle', 'tblpPr', 'tblOverlap', 'bidiVisual', 'tblStyleRowBandSize', 'tblStyleColBandSize', 'tblW'],
        ...['jc', 'tblCellSpacing', 'tblInd', 'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook'],
        ...['tblCaption', 'tblDescription', 'tblPrChange'],
    ],
    tblBorders: ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'],
    tblCellMar: ['top', 'left', 'bottom', 'right'],
    tblGrid: ['gridCol', 'tblGridChange'],
    tr: ['tblPrEx', 'trPr', 'tc'],
    trPr: [
        ...['cnfStyle', 'divId', 'gridBefore', 'gridAfter', 'wBefore', 'wAfter', 'cantSplit', 'trHeight'],
        ...['tblHeader', 'tblCellSpacing', 'jc', 'hidden', 'ins', 'del', 'trPrChange'],
    ],
    tcPr: [
        ...['cnfStyle', 'tcW', 'gridSpan', 'hMerge', 'vMerge', 'tcBorders', 'shd', 'noWrap', 'tcMar'],
        ...['textDirection', 'tcFitText', 'vAlign', 'hideMark', 'headers', 'cellIns', 'cellDel', 'cellMerge'],
        ...['tcPrChange'],
    ],
    numPr: ['ilvl', 'numId', 'numberingChange', 'ins'],
    numbering: ['numPicBullet', 'abstractNum', 'num', 'numIdMacAtCleanup'],
    abstractNum: ['nsid', 'multiLevelType', 'tmpl', 'name', 'styleLink', 'numStyleLink', 'lvl'],
    num: ['abstractNumId', 'lvlOverride'],
    lvl: [
        ...['start', 'numFmt', 'lvlRestart', 'pStyle', 'isLgl', 'suff', 'lvlText', 'lvlPicBulletId', 'legacy'],
        ...['lvlJc', 'pPr', 'rPr'],
    ],
    font: [
        ...['altName', 'panose1', 'charset', 'family', 'notTrueType', 'pitch', 'sig', 'embedRegular', 'embedBold'],
        ...['embedItalic', 'embedBoldItalic'],
    ],
    settings: [
        ...['writeProtection', 'view', 'zoom', 'removePersonalInformation', 'removeDateAndTime'],
        ...['doNotDisplayPageBoundaries', 'displayBackgroundShape', 'printPostScriptOverText'],
        ...['printFractionalCharacterWidth', 'printFormsData', 'embedTrueTypeFonts', 'embedSystemFonts'],
        ...['saveSubsetFonts', 'saveFormsData', 'mirrorMargins', 'alignBordersAndEdges', 'bordersDoNotSurroundHeader'],
        ...['bordersDoNotSurroundFooter', 'gutterAtTop', 'hideSpellingErrors', 'hideGrammaticalErrors'],
        ...['activeWritingStyle', 'proofState', 'formsDesign', 'attachedTemplate', 'linkStyles'],
        ...['stylePaneFormatFilter', 'stylePaneSortMethod', 'documentType', 'mailMerge', 'revisionView'],
        ...['trackRevisions', 'doNotTrackMoves', 'doNotTrackFormatting', 'documentProtection', 'autoFormatOverride'],
        ...['styleLockTheme', 'styleLockQFSet', 'defaultTabStop', 'autoHyphenation', 'consecutiveHyphenLimit'],
        ...['hyphenationZone', 'doNotHyphenateCaps', 'showEnvelope', 'summaryLength', 'clickAndTypeStyle'],
        ...['defaultTableStyle', 'evenAndOddHeaders', 'bookFoldRevPrinting', 'bookFoldPrinting'],
        ...['bookFoldPrintingSheets', 'drawingGridHorizontalSpacing', 'drawingGridVerticalSpacing'],
        ...['displayHorizontalDrawingGridEvery', 'displayVerticalDrawingGridEvery'],
        ...['doNotUseMarginsForDrawingGridOrigin', 'drawingGridHorizontalOrigin', 'drawingGridVerticalOrigin'],
        ...['doNotShadeFormData', 'noPunctuationKerning', 'characterSpacingControl', 'printTwoOnOne'],
        ...['strictFirstAndLastChars', 'noLineBreaksAfter', 'noLineBreaksBefore', 'savePreviewPicture'],
        ...['doNotValidateAgainstSchema', 'saveInvalidXml', 'ignoreMixedContent', 'alwaysShowPlaceholderText'],
        ...['doNotDemarcateInvalidXml', 'saveXmlDataOnly', 'useXSLTWhenSaving', 'saveThroughXslt', 'showXMLTags'],
        ...['alwaysMergeEmptyNamespace', 'updateFields', 'hdrShapeDefaults', 'footnotePr', 'endnotePr', 'compat'],
    ],
    sectPr: [
        ...['headerReference', 'footerReference'],
        ...['footnotePr', 'endnotePr', 'type', 'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType', 'pgNumType'],
        ...['cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid'],
    ],
};

// The drawing's sequences (CT_Inline, CT_Picture and the DrawingML they hold), by the names the writer gives them.
const DRAWING_SEQUENCES: Record<string, string[]> = {
    'wp:inline': ['wp:extent', 'wp:effectExtent', 'wp:docPr', 'wp:cNvGraphicFramePr', 'a:graphic'],
    'wp:cNvGraphicFramePr': ['a:graphicFrameLocks', 'a:extLst'],
    'a:graphic': ['a:graphicData'],
    'wp:anchor': [
        ...['wp:simplePos', 'wp:positionH', 'wp:positionV', 'wp:extent', 'wp:effectExtent'],
        ...['wp:wrapNone', 'wp:wrapSquare', 'wp:wrapTight', 'wp:wrapThrough', 'wp:wrapTopAndBottom'],
        ...['wp:docPr', 'wp:cNvGraphicFramePr', 'a:graphic'],
    ],
    'a:graphicData': ['pic:pic', 'c:chart', 'wps:wsp'],
    // A text box (wps.xsd): its shape properties, its text and its body properties.
    'wps:wsp': ['wps:cNvPr', 'wps:cNvSpPr', 'wps:spPr', 'wps:style', 'wps:txbx', 'wps:linkedTxbx', 'wps:bodyPr'],
    'wps:spPr': ['a:xfrm', 'a:custGeom', 'a:prstGeom', 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:ln', 'a:effectLst'],
    'wps:bodyPr': ['a:prstTxWarp', 'a:noAutofit', 'a:normAutofit', 'a:spAutoFit', 'a:scene3d', 'a:sp3d', 'a:flatTx'],
    'a:ln': ['a:noFill', 'a:solidFill', 'a:gradFill', 'a:pattFill', 'a:prstDash', 'a:custDash', 'a:round'],
    'a:avLst': ['a:gd'],
    'pic:pic': ['pic:nvPicPr', 'pic:blipFill', 'pic:spPr', 'pic:style', 'pic:extLst'],
    'pic:nvPicPr': ['pic:cNvPr', 'pic:cNvPicPr', 'pic:nvPr'],
    'pic:blipFill': ['a:blip', 'a:srcRect', 'a:tile', 'a:stretch'],
    'a:blip': ['a:extLst'],
    'a:extLst': ['a:ext'],
    'a:stretch': ['a:fillRect'],
    'pic:spPr': ['a:xfrm', 'a:custGeom', 'a:prstGeom', 'a:noFill', 'a:ln', 'a:effectLst', 'a:extLst'],
    'a:xfrm': ['a:off', 'a:ext'],
    'a:prstGeom': ['a:avLst'],
};

// The math's sequences (shared-math.xsd, ECMA-376 §22.1): each object writeOmml writes and its properties. An
// argument (m:e, m:num, m:sub, …) and m:oMath hold a choice, not a sequence.
const MATH_SEQUENCES: Record<string, string[]> = {
    'm:oMathPara': ['m:oMathParaPr', 'm:oMath'],
    'm:r': ['m:rPr', 'w:rPr', 'm:t'],
    'm:rPr': ['m:lit', 'm:nor', 'm:scr', 'm:sty', 'm:brk', 'm:aln'],
    'm:f': ['m:fPr', 'm:num', 'm:den'],
    'm:fPr': ['m:type', 'm:ctrlPr'],
    'm:sPre': ['m:sPrePr', 'm:sub', 'm:sup', 'm:e'],
    'm:sSub': ['m:sSubPr', 'm:e', 'm:sub'],
    'm:sSup': ['m:sSupPr', 'm:e', 'm:sup'],
    'm:sSubSup': ['m:sSubSupPr', 'm:e', 'm:sub', 'm:sup'],
    'm:rad': ['m:radPr', 'm:deg', 'm:e'],
    'm:radPr': ['m:degHide', 'm:ctrlPr'],
    'm:nary': ['m:naryPr', 'm:sub', 'm:sup', 'm:e'],
    'm:naryPr': ['m:chr', 'm:limLoc', 'm:grow', 'm:subHide', 'm:supHide', 'm:ctrlPr'],
    'm:d': ['m:dPr', 'm:e'],
    'm:dPr': ['m:begChr', 'm:sepChr', 'm:endChr', 'm:grow', 'm:shp', 'm:ctrlPr'],
    'm:func': ['m:funcPr', 'm:fName', 'm:e'],
    'm:acc': ['m:accPr', 'm:e'],
    'm:accPr': ['m:chr', 'm:ctrlPr'],
    'm:bar': ['m:barPr', 'm:e'],
    'm:barPr': ['m:pos', 'm:ctrlPr'],
    'm:groupChr': ['m:groupChrPr', 'm:e'],
    'm:groupChrPr': ['m:chr', 'm:pos', 'm:vertJc', 'm:ctrlPr'],
    'm:limLow': ['m:limLowPr', 'm:e', 'm:lim'],
    'm:limUpp': ['m:limUppPr', 'm:e', 'm:lim'],
    'm:borderBox': ['m:borderBoxPr', 'm:e'],
    'm:borderBoxPr': [
        ...['m:hideTop', 'm:hideBot', 'm:hideLeft', 'm:hideRight', 'm:strikeH', 'm:strikeV', 'm:strikeBLTR'],
        ...['m:strikeTLBR', 'm:ctrlPr'],
    ],
    'm:eqArr': ['m:eqArrPr', 'm:e'],
    'm:m': ['m:mPr', 'm:mr'],
    'm:mr': ['m:e'],
};

const QUALIFIED_SEQUENCES = { ...DRAWING_SEQUENCES, ...MATH_SEQUENCES };

// The children a sequence may repeat in a row.
const REPEATED = new Set([
    ...['headerReference', 'footerReference'],
    ...['abstractNum', 'num', 'lvl', 'numPicBullet', 'lvlOverride', 'tr', 'tc', 'gridCol', 'a:ext'],
    ...['m:e', 'm:mr'],
]);

describe('docx writer — property order', () => {
    // The all-features doc holds a fraction and a large operator; the corpus, with the over-bar it lacks, every other
    // object writeOmml writes.
    test('every property list writes its children in the ECMA sequence', async () => {
        const overBar: MathRow = [{ kind: 'line', position: 'over', body: [{ kind: 'identifier', text: 'x' }] }];
        const equations = corpusDoc([...corpusEquations(), { row: overBar, display: false }]);
        const seen = new Set<string>();
        const outOfOrder: string[] = [];
        const paths = ['document', 'styles', 'numbering', 'settings', 'fontTable'].map((name) => `word/${name}.xml`);
        for (const zip of [await unzip(buildAllFeaturesDocJson()), await unzip(equations)]) {
            for (const path of paths) {
                for (const element of elementsOf(await part(zip, path))) {
                    const wml = element.ns === W;
                    const key = wml ? element.local : element.name;
                    const sequence = wml ? SEQUENCES[key] : QUALIFIED_SEQUENCES[key];
                    if (!sequence) continue;
                    seen.add(key);
                    const children = xmlElements(element);
                    const names = children.map((c) => (wml ? (c.ns === W ? c.local : '') : c.name));
                    const order = names.map((name) => sequence.indexOf(name));
                    const misplaced = (index: number, i: number) => {
                        const previous = order[i - 1] ?? -1;
                        return index < previous || (index === previous && !REPEATED.has(names[i] ?? ''));
                    };
                    if (order.some((index, i) => index < 0 || misplaced(index, i))) {
                        outOfOrder.push(`${path} ${element.name}: ${shape(element).join(' ')}`);
                    }
                }
            }
        }
        expect(outOfOrder).toEqual([]);
        expect([...seen].sort()).toEqual([...Object.keys(SEQUENCES), ...Object.keys(QUALIFIED_SEQUENCES)].sort());
    });
});

describe('docx writer — table of contents', () => {
    const toc = (levels: number | null = null): JSONContent => ({ type: 'tableOfContents', attrs: { levels } });
    const sdtOf = (body: XmlElement) => only(xmlChildren(body, W, 'sdt'));
    const instructions = (root: XmlElement) => descendants(root, W, 'instrText').map((i) => xmlText(i).trim());
    // Each bookmark's name and the text of the paragraph that holds it.
    const bookmarks = (body: XmlElement) =>
        xmlChildren(body, W, 'p').flatMap((paragraph) =>
            descendants(paragraph, W, 'bookmarkStart').map((bookmark) => [w(bookmark, 'name'), texts(paragraph)]),
        );

    test("is Word's TOC field in its gallery's content control, each entry a link to its heading's bookmark", async () => {
        const body = await bodyOf(
            doc(
                toc(),
                heading(1, text('Intro')),
                p(text('Text')),
                heading(2, text('Method')),
                heading(4, text('Deep')),
            ),
        );
        const sdt = sdtOf(body);
        expect(xmlOf(child(sdt, 'sdtPr'))).toBe(
            '<w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr>',
        );
        const content = child(sdt, 'sdtContent');
        if (!content) throw new Error('no w:sdtContent');
        expect(instructions(content)).toEqual(['TOC \\o "1-3" \\h \\z \\u', 'PAGEREF _Toc1 \\h', 'PAGEREF _Toc2 \\h']);
        const [first, second, end] = xmlChildren(content, W, 'p');
        // Marked dirty, so Word asks to update the field and fills in the page numbers.
        expect(w(descendants(content, W, 'fldChar')[0], 'dirty')).toBe('true');
        expect([first, second].map((entry) => w(child(child(entry, 'pPr'), 'pStyle'), 'val'))).toEqual([
            'TOC1',
            'TOC2',
        ]);
        expect([first, second].map((entry) => w(only(descendants(entry, W, 'hyperlink')), 'anchor'))).toEqual([
            '_Toc1',
            '_Toc2',
        ]);
        expect(xmlOf(child(child(first, 'pPr'), 'tabs'))).toBe(
            '<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9638"/></w:tabs>',
        );
        expect(texts(first ?? body)).toBe('Intro');
        expect(xmlOf(end)).toBe('<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
        // Every listed heading holds its bookmark, the one deeper than the field's levels too.
        expect(bookmarks(body)).toEqual([
            ['_Toc1', 'Intro'],
            ['_Toc2', 'Method'],
            ['_Toc3', 'Deep'],
        ]);
    });

    test('writes its levels as the range of its \\o switch', async () => {
        expect(instructions(await bodyOf(doc(toc(2), heading(1, text('Intro'))))).at(0)).toBe(
            'TOC \\o "1-2" \\h \\z \\u',
        );
    });

    test("with no headings it shows Word's own text for an empty table of contents", async () => {
        const sdt = sdtOf(await bodyOf(doc(toc(), p(text('Text')))));
        expect(texts(sdt)).toBe('No table of contents entries found.');
    });

    test("Word's toc 1 to toc 6 styles indent each level as the editor does", async () => {
        const all = await styles(doc(toc(), heading(1, text('Intro'))));
        const indent = (level: number) => w(child(child(style(all, `TOC${level}`), 'pPr'), 'ind'), 'left');
        expect(w(child(style(all, 'TOC1'), 'name'), 'val')).toBe('toc 1');
        expect(indent(1)).toBeUndefined();
        const em = proseValue('.eigen-prose nav[data-type="table-of-contents"] > [data-level="3"]', 'padding-left');
        expect(indent(3)).toBe(String(twips(cssPt(em, 11))));
    });

    // The writer reads the stored JSON with no schema, the editor a node: the one rule numbers both alike.
    test("bookmarks the all-features doc's headings in readOutline's order", async () => {
        const json = buildAllFeaturesDocJson();
        const body = await bodyOf(json);
        const written = descendants(body, W, 'bookmarkStart').map((b) => w(b, 'name'));
        const outline = readOutline(schema.nodeFromJSON(json));
        expect(written).toEqual(outline.map((_heading, index) => `_Toc${index + 1}`));
        expect(bookmarks(body).map(([, heading]) => heading)).toEqual(outline.map(({ text }) => text));
    });

    test("a band's heading and a note's text get no bookmark", async () => {
        const zip = await unzip(doc(toc(), heading(1, text('Body'))), undefined, undefined, undefined, {
            header: doc(heading(1, text('Running head'))),
        });
        expect(entryText(zip, 'word/header1.xml')).not.toContain('bookmarkStart');
        expect(descendants(await part(zip, 'word/document.xml'), W, 'bookmarkStart')).toHaveLength(1);
        // A note holds paragraphs, but a peer can forge a heading into one, which no outline lists.
        const forged = { type: 'footnote', content: [heading(1, text('Forged'))] };
        const noted = await unzip(doc(toc(), p(text('Claim'), forged), heading(1, text('Body'))));
        expect(entryText(noted, 'word/footnotes.xml')).toContain('Forged');
        expect(entryText(noted, 'word/footnotes.xml')).not.toContain('bookmarkStart');
        const body = child(await part(noted, 'word/document.xml'), 'body');
        if (!body) throw new Error('no w:body');
        expect(texts(sdtOf(body))).toBe('Body');
        expect(bookmarks(body)).toEqual([['_Toc1', 'Body']]);
    });

    test('a doc with no table of contents bookmarks no heading and has no toc styles, as Word writes it', async () => {
        const json = doc(heading(1, text('Intro')));
        expect(descendants(await bodyOf(json), W, 'bookmarkStart')).toEqual([]);
        expect([...(await styles(json)).keys()].filter((id) => id.startsWith('TOC'))).toEqual([]);
    });

    test('two exports of one doc are the same bytes', () => {
        const json = doc(toc(), heading(1, text('Intro')), heading(2, text('Method')));
        expect(docx(json)).toEqual(docx(json));
    });
});

describe("docx writer — a table of contents' look", () => {
    const toc = (attrs: Record<string, unknown> = {}): JSONContent => ({
        type: 'tableOfContents',
        attrs: { levels: 3, ...attrs },
    });
    const looked = (attrs: Record<string, unknown>) =>
        doc(toc(attrs), heading(1, text('Intro')), heading(2, text('Method')));
    // The field's paragraphs but its last, which only ends it.
    const entries = async (json: JSONContent) => {
        const content = child(only(xmlChildren(await bodyOf(json), W, 'sdt')), 'sdtContent');
        if (!content) throw new Error('no w:sdtContent');
        return xmlChildren(content, W, 'p').slice(0, -1);
    };
    const instructions = async (json: JSONContent) =>
        (await entries(json)).flatMap((entry) => descendants(entry, W, 'instrText').map((i) => xmlText(i).trim()));
    const tabsOf = (paragraph: XmlElement | undefined) => xmlOf(child(child(paragraph, 'pPr'), 'tabs'));
    const rPrOf = (all: Map<string, XmlElement>, level: number) => xmlOf(child(style(all, `TOC${level}`), 'rPr'));

    // The bytes a table of contents wrote before it stored a look, as written at 8bac3376b: its field, its entries and
    // the toc styles. So one with only the defaults exports as it did.
    test('one with only the defaults writes the field, the entries and the styles it did before', async () => {
        const json = doc(toc(), heading(1, text('Intro')), p(text('x')), heading(2, text('Method')));
        const field =
            '<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
        const entry = (number: number, name: string) =>
            `<w:p><w:pPr><w:pStyle w:val="TOC${number}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9638"/></w:tabs></w:pPr>${number === 1 ? field : ''}<w:hyperlink w:anchor="_Toc${number}" w:history="1"><w:r><w:t xml:space="preserve">${name}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF _Toc${number} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink></w:p>`;
        const zip = await unzip(json);
        expect(entryText(zip, 'word/document.xml')).toContain(
            `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${entry(1, 'Intro')}${entry(2, 'Method')}<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>`,
        );
        const written = entryText(zip, 'word/styles.xml');
        expect(written).toContain(
            '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:pPr><w:spacing w:before="0" w:after="66"/></w:pPr></w:style>',
        );
        expect(written).toContain(
            '<w:style w:type="paragraph" w:styleId="TOC3"><w:name w:val="toc 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:pPr><w:spacing w:before="0" w:after="66"/><w:ind w:left="660"/></w:pPr></w:style>',
        );
        // The attributes at their defaults, as a doc whose panel set them back stores them.
        const defaults = { pageNumbers: true, leader: 'dot', level1: null, level6: null };
        expect(docx(looked(defaults))).toEqual(docx(looked({})));
    });

    test('with no page numbers its field takes \\n and its entries hold no tab or PAGEREF', async () => {
        const json = looked({ pageNumbers: false });
        expect(await instructions(json)).toEqual(['TOC \\o "1-3" \\n \\h \\z \\u']);
        for (const entry of await entries(json))
            expect(descendants(entry, W, 'tab').filter((tab) => w(tab, 'pos') === undefined)).toEqual([]);
    });

    test("a leader of none is each entry's right tab and the toc styles' too", async () => {
        const json = looked({ leader: 'none' });
        const none = '<w:tabs><w:tab w:val="right" w:leader="none" w:pos="9638"/></w:tabs>';
        for (const entry of await entries(json)) expect(tabsOf(entry)).toBe(none);
        const all = await styles(json);
        for (const level of [1, 2, 3, 4, 5, 6]) expect(tabsOf(style(all, `TOC${level}`))).toBe(none);
        expect(await instructions(json)).toEqual([
            'TOC \\o "1-3" \\h \\z \\u',
            'PAGEREF _Toc1 \\h',
            'PAGEREF _Toc2 \\h',
        ]);
    });

    test("the toc styles take each level's look, and a level without one no run properties", async () => {
        const all = await styles(
            looked({
                level1: { font: 'Source Serif 4', size: 14, bold: true },
                level3: { italic: true },
                level4: { bold: false, italic: false },
            }),
        );
        expect(rPrOf(all, 1)).toBe(
            '<w:rPr><w:rFonts w:ascii="Source Serif 4" w:hAnsi="Source Serif 4" w:eastAsia="Source Serif 4" w:cs="Source Serif 4"/><w:b/><w:bCs/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>',
        );
        expect(rPrOf(all, 3)).toBe('<w:rPr><w:i/><w:iCs/></w:rPr>');
        for (const level of [2, 4, 5, 6]) expect(child(style(all, `TOC${level}`), 'rPr')).toBeUndefined();
        expect(tabsOf(style(all, 'TOC1'))).toBe('');
    });

    test("a level's font is embedded in the face its entries draw in", async () => {
        const fonts = entryText(
            await unzip(looked({ level2: { font: 'JetBrains Mono', bold: true } })),
            'word/fontTable.xml',
        );
        const mono = fonts?.slice(fonts.indexOf('w:name="JetBrains Mono"')) ?? '';
        expect(mono.slice(0, mono.indexOf('</w:font>'))).toContain('<w:embedBold ');
    });

    // Its toc style names the font, so an entry Word's update adds draws in it.
    test.each([
        ['with no headings at all', doc(toc({ level1: { font: 'JetBrains Mono' } }), p(text('x')))],
        [
            'deeper than it lists',
            doc(
                toc({ levels: 1, level2: { font: 'JetBrains Mono' } }),
                heading(1, text('Intro')),
                heading(2, text('Sub')),
            ),
        ],
    ])("a level's font is embedded %s", async (_what, json) => {
        const zip = await unzip(json);
        const fonts = entryText(zip, 'word/fontTable.xml');
        const mono = fonts?.slice(fonts.indexOf('w:name="JetBrains Mono"')) ?? '';
        expect(mono.slice(0, mono.indexOf('</w:font>'))).toContain('<w:embedRegular ');
    });

    test("only the first table of contents' look goes into the toc styles", async () => {
        const all = await styles(
            doc(
                toc({ level1: { bold: true } }),
                toc({ level1: { italic: true }, leader: 'none' }),
                heading(1, text('A')),
            ),
        );
        expect(rPrOf(all, 1)).toBe('<w:rPr><w:b/><w:bCs/></w:rPr>');
        expect(tabsOf(style(all, 'TOC1'))).toBe('');
    });

    // Word always lays out pages, so the docx keeps what the node stores, which a page-less doc draws as Links.
    test("a page-less doc's docx writes the facts the node stores", async () => {
        const json = looked({ leader: 'none' });
        const pageless = { ...DEFAULT_PAGE_SETUP, pageless: true };
        const body = xmlChild(
            await part(await unzip(json, undefined, undefined, pageless), 'word/document.xml'),
            W,
            'body',
        );
        expect(xmlOf(body)).toContain('TOC \\o "1-3" \\h \\z \\u');
        expect(xmlOf(body)).toContain('w:leader="none"');
        expect(xmlOf(body)).toContain('PAGEREF _Toc1 \\h');
    });

    // Word puts its Hyperlink style on a linked entry's runs, so the Links layout draws in the link colour as it does in
    // the editor. A page-less doc's docx opens in Word's web view, where the field's \z hides the page numbers.
    test.each([
        ['Links', 'Hyperlink', { pageNumbers: false }, false],
        ['a page-less doc', 'Hyperlink', {}, true],
        ['Dotted', undefined, {}, false],
        ['Plain text', undefined, { leader: 'none' }, false],
    ])("%s draws its entries' text in the style %p", async (_layout, runStyle, attrs, pageless) => {
        const body = await bodyOf(looked(attrs), undefined, undefined, { ...DEFAULT_PAGE_SETUP, pageless });
        const texts = descendants(only(xmlChildren(body, W, 'sdt')), W, 'r').flatMap((run) => {
            const t = child(run, 't');
            return t ? [{ text: xmlText(t), style: w(child(child(run, 'rPr'), 'rStyle'), 'val') }] : [];
        });
        expect(texts).toEqual([
            { text: 'Intro', style: runStyle },
            { text: 'Method', style: runStyle },
        ]);
    });

    // With no entries the styles still carry the look, so the import reads it back.
    test('an empty one with a look writes the toc styles, and one without none', async () => {
        const empty = (attrs: Record<string, unknown>) => doc(toc(attrs), p(text('No headings')));
        expect([...(await styles(empty({}))).keys()].filter((id) => id.startsWith('TOC'))).toEqual([]);
        const all = await styles(empty({ level2: { bold: true }, leader: 'none' }));
        expect(rPrOf(all, 2)).toBe('<w:rPr><w:b/><w:bCs/></w:rPr>');
        expect(tabsOf(style(all, 'TOC1'))).toContain('w:leader="none"');
    });
});

describe('docx writer — the page', () => {
    test('A4 with 2 cm margins, from pageTwips', async () => {
        const body = await bodyOf(doc(p(text('x'))));
        const sectPr = xmlElements(body).at(-1);
        expect(sectPr?.local).toBe('sectPr');
        const pgSz = child(sectPr, 'pgSz');
        expect([w(pgSz, 'w'), w(pgSz, 'h'), w(pgSz, 'orient')]).toEqual(['11906', '16838', undefined]);
        const pgMar = child(sectPr, 'pgMar');
        // The bands' 1.27 cm from the edge.
        expect(['top', 'right', 'bottom', 'left', 'header', 'footer', 'gutter'].map((side) => w(pgMar, side))).toEqual([
            ...Array(4).fill('1134'),
            '720',
            '720',
            '0',
        ]);
    });
});

// A page-less doc opens in Word's Web Layout, where a wide table fits, and keeps the widths the editor draws past the
// text. A paged doc writes neither, so its file is the one it was.
describe('docx writer — a page-less doc', () => {
    const PAGELESS: PageSetup = { ...DEFAULT_PAGE_SETUP, pageless: true };
    const wideTable = (...widths: number[]) => table(tr(...widths.map((width) => td({ colwidth: [width] }, p()))));
    const gridOf = (tbl: XmlElement | undefined) => {
        const grid = child(tbl, 'tblGrid');
        return grid ? xmlChildren(grid, W, 'gridCol').map((gridCol) => Number(w(gridCol, 'w'))) : [];
    };

    test('settings open it in Web Layout, w:view the first of the settings, as CT_Settings orders them', async () => {
        const settings = await part(
            await unzip(doc(p(text('x'))), undefined, undefined, PAGELESS),
            'word/settings.xml',
        );
        expect(shape(settings)).toEqual(['view', 'embedTrueTypeFonts', 'defaultTabStop', 'compat']);
        expect(w(child(settings, 'view'), 'val')).toBe('web');
    });

    test('a table in the body keeps its widths past the text column, each column within the paper', async () => {
        const [wide, past] = xmlChildren(
            await bodyOf(doc(wideTable(667, 667), wideTable(900, 100)), undefined, undefined, PAGELESS),
            W,
            'tbl',
        );
        expect(gridOf(wide)).toEqual([10005, 10005]);
        expect(w(child(child(wide, 'tblPr'), 'tblW'), 'w')).toBe('20010');
        // A4's 210 mm is 11906 twips.
        expect(gridOf(past)).toEqual([11906, 1500]);
    });

    test('a table in a list, a quote or a cell still fits its column, as the editor fits it', async () => {
        const tables = descendants(
            await bodyOf(
                doc(
                    ul(li(p(), wideTable(667, 667))),
                    quote(wideTable(667, 667)),
                    table(tr(td({ colwidth: [700] }, wideTable(667, 667)))),
                ),
                undefined,
                undefined,
                PAGELESS,
            ),
            W,
            'tbl',
        );
        const totals = tables.map((tbl) => gridOf(tbl).reduce((sum, width) => sum + width, 0));
        // The list's, the quote's and the outer table's 700 px column hold their table; the cell's table fits the cell.
        expect(totals[0]).toBeLessThanOrEqual(9915);
        expect(totals[1]).toBeLessThanOrEqual(9915);
        expect(totals[2]).toBe(10500);
        expect(totals[3]).toBeLessThan(10500);
    });

    test('a paged doc writes no view and fits the same table to its column', async () => {
        const settings = await part(await unzip(doc(p(text('x')))), 'word/settings.xml');
        expect(shape(settings)).toEqual(['embedTrueTypeFonts', 'defaultTabStop', 'compat']);
        expect(gridOf(only(xmlChildren(await bodyOf(doc(wideTable(667, 667))), W, 'tbl')))).toEqual([4815, 4815]);
    });
});

describe('docx writer — headers and footers', () => {
    const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
    const page = (value: string) => ({ type: 'pageNumber', attrs: { kind: value } });
    const BANDS: EigendocBands = {
        header: doc(
            p(text('Acme'), {
                type: 'text',
                text: ' site',
                marks: [{ type: 'link', attrs: { href: 'https://acme.example' } }],
            }),
        ),
        footer: doc(p(text('Page '), page('page'), text(' of '), page('pages'))),
    };

    async function relationships(zip: ZipReader, path: string) {
        return xmlChildren(await part(zip, path), RELS, 'Relationship').map((rel) => [
            xmlAttr(rel, '', 'Id'),
            xmlAttr(rel, '', 'Type'),
            xmlAttr(rel, '', 'Target'),
            xmlAttr(rel, '', 'TargetMode'),
        ]);
    }

    function sectPrOf(document: XmlElement): XmlElement {
        const sectPr = xmlElements(child(document, 'body') ?? document).at(-1);
        if (sectPr?.local !== 'sectPr') throw new Error('no sectPr');
        return sectPr;
    }

    test('each band is a part of its own, with its content type, referenced from the section', async () => {
        const zip = await unzip(doc(p(text('Body'))), undefined, undefined, undefined, BANDS);
        const types = await part(zip, '[Content_Types].xml');
        const overrides = new Map(
            xmlChildren(types, CONTENT_TYPES, 'Override').map((o) => [
                xmlAttr(o, '', 'PartName'),
                xmlAttr(o, '', 'ContentType'),
            ]),
        );
        expect(overrides.get('/word/header1.xml')).toBe(`${WML}.header+xml`);
        expect(overrides.get('/word/footer1.xml')).toBe(`${WML}.footer+xml`);

        const documentRels = await relationships(zip, 'word/_rels/document.xml.rels');
        expect(documentRels.slice(4)).toEqual([
            ['rId5', `${R}/header`, 'header1.xml', undefined],
            ['rId6', `${R}/footer`, 'footer1.xml', undefined],
        ]);
        const sectPr = sectPrOf(await part(zip, 'word/document.xml'));
        expect(
            xmlElements(sectPr).map((element) => [element.local, w(element, 'type'), xmlAttr(element, R, 'id')]),
        ).toEqual([
            ['headerReference', 'default', 'rId5'],
            ['footerReference', 'default', 'rId6'],
            ['pgSz', undefined, undefined],
            ['pgMar', undefined, undefined],
        ]);

        const header = await part(zip, 'word/header1.xml');
        expect(header.name).toBe('w:hdr');
        // The document's namespaces, m: included, as a band may hold an equation.
        expect(header.attributes).toEqual((await part(zip, 'word/document.xml')).attributes);
        expect(texts(header)).toBe('Acme site');
        expect(await relationships(zip, 'word/_rels/header1.xml.rels')).toEqual([
            ['rId1', `${R}/hyperlink`, 'https://acme.example', 'External'],
        ]);
        expect(only(descendants(header, W, 'hyperlink')).attributes['r:id']).toBe('rId1');

        const footer = await part(zip, 'word/footer1.xml');
        expect(footer.name).toBe('w:ftr');
        expect(descendants(footer, W, 'instrText').map(xmlText)).toEqual([' PAGE ', ' NUMPAGES ']);
        expect(zip.entry('word/_rels/footer1.xml.rels')).toBeUndefined();
    });

    // An image the body shows too is one media file, which each part relates to through its own rels.
    test("a header's image resolves through the header's own relationships", async () => {
        const chart = { type: 'figure', attrs: { mediaName: 'chart.png', width: 100 } };
        const zip = await unzip(doc(p(chart)), undefined, undefined, undefined, { header: doc(p(chart)) });
        expect(zip.names().filter((path) => path.startsWith('word/media/'))).toEqual(['word/media/image1.png']);
        expect(await relationships(zip, 'word/_rels/header1.xml.rels')).toEqual([
            ['rId1', `${R}/image`, 'media/image1.png', undefined],
        ]);
        const header = await part(zip, 'word/header1.xml');
        const blip = only(descendants(header, 'http://schemas.openxmlformats.org/drawingml/2006/main', 'blip'));
        expect(xmlAttr(blip, R, 'embed')).toBe('rId1');
        // Drawing ids are the package's: the body's 1, the header's 2.
        expect(descendants(header, WP, 'docPr').map((docPr) => xmlAttr(docPr, '', 'id'))).toEqual(['2']);
    });

    // Word draws page 1 with no header when the section names none of type first, so an empty one stands in.
    test('a different first page writes titlePg and its own parts, an empty one where page 1 has none', async () => {
        const first = { ...DEFAULT_PAGE_SETUP, differentFirstPage: true };
        const zip = await unzip(doc(p(text('Body'))), undefined, undefined, first, {
            ...BANDS,
            headerFirst: doc(p(text('Letterhead'))),
        });
        const sectPr = sectPrOf(await part(zip, 'word/document.xml'));
        const references = xmlElements(sectPr)
            .filter((element) => element.local.endsWith('Reference'))
            .map((element) => [element.local, w(element, 'type'), xmlAttr(element, R, 'id')]);
        expect(references).toEqual([
            ['headerReference', 'default', 'rId5'],
            ['headerReference', 'first', 'rId6'],
            ['footerReference', 'default', 'rId7'],
            ['footerReference', 'first', 'rId8'],
        ]);
        expect(child(sectPr, 'titlePg')?.local).toBe('titlePg');
        expect(
            (await relationships(zip, 'word/_rels/document.xml.rels')).slice(4).map(([, , target]) => target),
        ).toEqual(['header1.xml', 'header2.xml', 'footer1.xml', 'footer2.xml']);
        expect(texts(await part(zip, 'word/header2.xml'))).toBe('Letterhead');
        expect(xmlElements(await part(zip, 'word/footer2.xml')).map(xmlOf)).toEqual(['<w:p/>']);
    });

    // As the editor and the PDF draw it (PAGE_BAND_CLASS), and as Word's Header and Footer styles have none.
    test("a band's last block has no space after", async () => {
        const zip = await unzip(doc(p(text('Body'))), undefined, undefined, undefined, {
            header: doc(p(text('Acme')), p(text('Site'))),
            footer: doc(table(tr(td({}, p(text('x')))))),
        });
        expect(xmlElements(await part(zip, 'word/header1.xml')).map(xmlOf)).toEqual([
            `<w:p>${run('Acme')}</w:p>`,
            `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run('Site')}</w:p>`,
        ]);
        expect(xmlOf(xmlElements(await part(zip, 'word/footer1.xml')).at(-1))).toBe(
            '<w:p><w:pPr><w:pStyle w:val="Spacer"/><w:spacing w:before="0"/></w:pPr></w:p>',
        );
    });

    test('a doc with no bands writes no band parts and no titlePg', async () => {
        const zip = await unzip(doc(p(text('Body'))), undefined, undefined, {
            ...DEFAULT_PAGE_SETUP,
            differentFirstPage: true,
        });
        expect(zip.names().filter((path) => /header|footer/.test(path))).toEqual([]);
        const sectPr = sectPrOf(await part(zip, 'word/document.xml'));
        expect(xmlElements(sectPr).map((element) => element.local)).toEqual(['pgSz', 'pgMar', 'titlePg']);
    });
});

describe('docx writer — styles from the CSS', () => {
    function spacingOf(element: XmlElement): (string | undefined)[] {
        const spacing = child(child(element, 'pPr'), 'spacing');
        return [w(spacing, 'before'), w(spacing, 'after'), w(spacing, 'line'), w(spacing, 'lineRule')];
    }

    function sizeOf(element: XmlElement | undefined): (string | undefined)[] {
        const rPr = child(element, 'rPr');
        return [w(child(rPr, 'sz'), 'val'), w(child(rPr, 'szCs'), 'val')];
    }

    test('the defaults are the prose body: Inter 11 pt in #1a1a2e, no language', async () => {
        const root = await part(await unzip(doc(p(text('x')))), 'word/styles.xml');
        const rPr = child(child(child(root, 'docDefaults'), 'rPrDefault'), 'rPr');
        const fonts = child(rPr, 'rFonts');
        expect(['ascii', 'hAnsi', 'eastAsia', 'cs'].map((slot) => w(fonts, slot))).toEqual(Array(4).fill('Inter'));
        expect(w(child(rPr, 'color'), 'val')).toBe('1A1A2E');
        expect(sizeOf(child(child(root, 'docDefaults'), 'rPrDefault'))).toEqual(['22', '22']);
        expect(descendants(root, W, 'lang')).toEqual([]);
    });

    test("a paragraph is .eigen-prose p: 1 em after, Eigen's line spacing 1.4 as an auto line", async () => {
        const normal = style(await styles(), 'Normal');
        expect(w(normal, 'default')).toBe('1');
        expect(spacingOf(normal)).toEqual([undefined, '220', '336', 'auto']);
    });

    test('headings take their size, margins, line height and tracking from the CSS; h5 and h6 the body size', async () => {
        const all = await styles();
        const rows = [1, 2, 3, 4, 5, 6].map((level) => {
            const heading = style(all, `Heading${level}`);
            return [...sizeOf(heading), ...spacingOf(heading), w(child(child(heading, 'rPr'), 'spacing'), 'val')];
        });
        expect(rows).toEqual([
            ['42', '42', '630', '210', '240', 'auto', '-8'],
            ['33', '33', '495', '165', '252', 'auto', '-5'],
            ['27', '27', '405', '135', '264', 'auto', '-3'],
            ['24', '24', '360', '120', '276', 'auto', undefined],
            ['22', '22', '330', '110', '300', 'auto', undefined],
            ['22', '22', '330', '110', '300', 'auto', undefined],
        ]);
    });

    test('inline code, links and captions are styled as the editor draws them', async () => {
        const all = await styles();
        const code = style(all, 'Code');
        expect(w(code, 'type')).toBe('character');
        expect(w(child(child(code, 'rPr'), 'rFonts'), 'ascii')).toBe('JetBrains Mono');
        expect(w(child(child(code, 'rPr'), 'color'), 'val')).toBe('DC2626');
        expect(w(child(child(code, 'rPr'), 'shd'), 'fill')).toBe('F3F4F6');
        expect(sizeOf(code)).toEqual(['20', '20']);

        const hyperlink = style(all, 'Hyperlink');
        expect(w(hyperlink, 'type')).toBe('character');
        expect(shape(child(hyperlink, 'rPr') ?? hyperlink)).toEqual(['color', 'u']);
        expect(w(child(child(hyperlink, 'rPr'), 'color'), 'val')).toBe('2563EB');
        expect(w(child(child(hyperlink, 'rPr'), 'u'), 'val')).toBe('single');

        const caption = style(all, 'Caption');
        expect(w(child(caption, 'name'), 'val')).toBe('caption');
        expect(spacingOf(caption)).toEqual(['23', '165', undefined, undefined]);
        expect(w(child(child(caption, 'pPr'), 'jc'), 'val')).toBe('center');
        expect(w(child(child(caption, 'rPr'), 'color'), 'val')).toBe('6B7280');
        expect(sizeOf(caption)).toEqual(['18', '18']);

        const spacer = style(all, 'Spacer');
        expect(spacingOf(spacer)).toEqual(['0', '0', '20', 'exact']);
        expect(sizeOf(spacer)).toEqual(['2', '2']);
    });

    test("Heading 5 and 6 take Google Docs' look: the body's size, grey and not bold, and 6 italic", async () => {
        const all = await styles();
        const look = (id: string) => {
            const rPr = child(style(all, id), 'rPr');
            return [w(child(rPr, 'color'), 'val'), !!child(rPr, 'i'), !!child(rPr, 'b'), w(child(rPr, 'sz'), 'val')];
        };
        expect(look('Heading5')).toEqual(['666666', false, false, '22']);
        expect(look('Heading6')).toEqual(['666666', true, false, '22']);
        expect(look('Heading4')).toEqual([undefined, false, false, expect.any(String)]);
    });

    // Google Docs' Title is 26 pt and its Subtitle 15 pt in grey, neither bold, with no margin above.
    test("the title and subtitle take Google Docs' look from the CSS", async () => {
        const all = await styles();
        const look = (id: string) => {
            const title = style(all, id);
            const rPr = child(title, 'rPr');
            return [...sizeOf(title), ...spacingOf(title), w(child(rPr, 'color'), 'val'), !!child(rPr, 'b')];
        };
        expect(look('Title')).toEqual(['52', '52', '0', '60', '240', 'auto', undefined, false]);
        expect(look('Subtitle')).toEqual(['30', '30', '0', '320', '264', 'auto', '666666', false]);
        // Inline code is 0.9em of the title's 26 pt.
        const body = await bodyOf(doc({ type: 'title', content: [text('x', { type: 'code' })] }));
        expect(w(only(descendants(body, W, 'sz')), 'val')).toBe('47');
    });

    test('every heading style is derived from the CSS values', async () => {
        // rem against the 16 px root, em against the heading's own size, as the CSS reads them.
        const pt = (length: string, emPt: number) => {
            const [, value, unit] = length.match(/^(-?[\d.]+)(rem|em|pt)$/) ?? [];
            if (value === undefined) throw new Error(`no oracle for ${length}`);
            return Number(value) * (unit === 'rem' ? 12 : unit === 'em' ? emPt : 1);
        };
        const bodyPt = pt(proseValue('.eigen-prose', 'font-size'), 12);
        const all = await styles();
        for (const level of [1, 2, 3, 4, 5, 6]) {
            const selector = `.eigen-prose h${level}`;
            const sizePt = pt(
                proseValueIfSet(selector, 'font-size') ?? proseValue('.eigen-prose', 'font-size'),
                bodyPt,
            );
            const tracking = proseValueIfSet(selector, 'letter-spacing');
            const heading = style(all, `Heading${level}`);
            const size = String(Math.round(sizePt * 2));
            const [before, after] = ['margin-top', 'margin-bottom'].map((side) =>
                String(Math.round(pt(proseValue(selector, side), sizePt) * 20)),
            );
            expect([...sizeOf(heading), ...spacingOf(heading).slice(0, 2)]).toEqual([size, size, before, after]);
            expect(w(child(child(heading, 'rPr'), 'spacing'), 'val')).toBe(
                tracking === undefined ? undefined : String(Math.round(pt(tracking, sizePt) * 20)),
            );
        }
        const h1Pt = pt(proseValue('.eigen-prose h1', 'font-size'), bodyPt);
        const body = await bodyOf(
            doc({ type: 'heading', attrs: { level: 1 }, content: [text('x', { type: 'code' })] }),
        );
        expect(w(only(descendants(body, W, 'sz')), 'val')).toBe(
            String(Math.round(pt(proseValue('.eigen-prose code', 'font-size'), h1Pt) * 2)),
        );
    });
});

describe('docx writer — fonts', () => {
    const SLOTS = ['Regular', 'Bold', 'Italic', 'BoldItalic'] as const;

    function embeds(font: XmlElement): XmlElement[] {
        return xmlElements(font).filter((element) => element.local.startsWith('embed'));
    }

    // The faces a doc embeds, `${family} ${slot}` in font table order.
    async function embeddedFaces(json: JSONContent): Promise<string[]> {
        const fonts = xmlChildren(await part(await unzip(json), 'word/fontTable.xml'), W, 'font');
        return fonts.flatMap((font) =>
            embeds(font).map((embed) => `${w(font, 'name')} ${embed.local.slice('embed'.length)}`),
        );
    }

    const serif = { type: 'textStyle', attrs: { fontFamily: 'Source Serif 4' } };
    const bold = { type: 'bold' };
    const italic = { type: 'italic' };

    test('a plain doc embeds Inter Regular only: a heading is medium, so no Bold without bold', async () => {
        expect(await embeddedFaces(doc(heading(1, text('Title')), p(text('x'))))).toEqual(['Inter Regular']);
    });

    test('each face a run draws in is embedded, its italic from a style too', async () => {
        const cases: [JSONContent, string[]][] = [
            [doc(p(text('x', bold))), ['Inter Regular', 'Inter Bold']],
            [doc(p(text('x', italic))), ['Inter Regular', 'Inter Italic']],
            [doc(p(text('x', bold, italic))), ['Inter Regular', 'Inter BoldItalic']],
            [doc(quote(p(text('x')))), ['Inter Regular', 'Inter Italic']],
            [doc(p(text('x', { type: 'code' }))), ['Inter Regular', 'JetBrains Mono Regular']],
            [doc(quote(p(text('x', { type: 'code' })))), ['Inter Regular', 'Inter Italic', 'JetBrains Mono Italic']],
            [
                doc(code('let a = 1;\n// says hello', 'javascript')),
                ['Inter Regular', 'JetBrains Mono Regular', 'JetBrains Mono Italic'],
            ],
            [
                doc(p(text('x', serif), text('y', serif, bold))),
                ['Inter Regular', 'Source Serif 4 Regular', 'Source Serif 4 Bold'],
            ],
        ];
        for (const [json, faces] of cases) expect(await embeddedFaces(json)).toEqual(faces);
    });

    test("a paragraph mark draws in its style's face, so an empty or comment-only code block and an empty quote embed it", async () => {
        const cases: [JSONContent, string[]][] = [
            [doc({ type: 'codeBlock', attrs: { language: null } }), ['Inter Regular', 'JetBrains Mono Regular']],
            [
                doc(code('// says hello', 'javascript')),
                ['Inter Regular', 'JetBrains Mono Regular', 'JetBrains Mono Italic'],
            ],
            [doc(quote(p())), ['Inter Regular', 'Inter Italic']],
            [
                doc(quote(ul(li(p(figure({ mediaName: 'chart.png', width: 100, layout: 'wrap-left' })))))),
                ['Inter Regular', 'Inter Italic'],
            ],
        ];
        for (const [json, faces] of cases) expect(await embeddedFaces(json)).toEqual(faces);
    });

    test('a slot a family has no file for is drawn from its Regular', async () => {
        const hand = { type: 'textStyle', attrs: { fontFamily: 'Excalifont' } };
        expect(await embeddedFaces(doc(p(text('x', hand, bold, italic))))).toEqual([
            'Inter Regular',
            'Excalifont Regular',
        ]);
    });

    test('the all-features doc embeds the faces its runs draw in', async () => {
        expect(await embeddedFaces(buildAllFeaturesDocJson())).toEqual([
            'Inter Regular',
            'Inter Bold',
            'Inter Italic',
            'Source Serif 4 Regular',
            'JetBrains Mono Regular',
            'JetBrains Mono Italic',
            'JetBrains Mono BoldItalic',
            'Excalifont Regular',
        ]);
    });

    test('an embedded face is its bundled file whole, obfuscated with the key its GUID spells', async () => {
        const zip = await unzip(buildAllFeaturesDocJson());
        const relationships = new Map(
            xmlChildren(await part(zip, 'word/_rels/fontTable.xml.rels'), RELS, 'Relationship').map((rel) => [
                xmlAttr(rel, '', 'Id'),
                rel,
            ]),
        );
        const keys: string[] = [];
        for (const font of xmlChildren(await part(zip, 'word/fontTable.xml'), W, 'font')) {
            const files = FONT_FILES.get(w(font, 'name') ?? '');
            for (const embed of embeds(font)) {
                const slot = SLOTS.find((name) => embed.local === `embed${name}`);
                const file = slot && files?.[slot];
                if (!file) throw new Error(`no file for ${embed.local}`);
                const rel = relationships.get(xmlAttr(embed, R, 'id'));
                expect(rel && xmlAttr(rel, '', 'Type')).toBe(`${R}/font`);
                const target = (rel && xmlAttr(rel, '', 'Target')) ?? '';
                expect(target).toMatch(/^fonts\/font\d+\.odttf$/);
                const key = w(embed, 'fontKey') ?? '';
                expect(key).toMatch(/^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/);
                keys.push(key);

                // ECMA-376 Part 1 § 17.8.1: the GUID's 32 hex digits read from the end, two at a time, XORed over the
                // first 32 bytes.
                const hex = key.replace(/[{}-]/g, '');
                const xor = Array.from({ length: 16 }, (_, i) =>
                    Number.parseInt(hex.slice(30 - 2 * i, 32 - 2 * i), 16),
                );
                const stored = Buffer.from(zip.read(`word/${target}`) ?? []);
                const original = fs.readFileSync(file);
                expect(stored.equals(original)).toBe(false);
                const restored = Buffer.from(stored.map((byte, i) => (i < 32 ? byte ^ (xor[i % 16] ?? 0) : byte)));
                expect(restored.equals(original)).toBe(true);
            }
        }
        expect(keys).toHaveLength(8);
        expect(new Set(keys).size).toBe(keys.length);
        // The key is SHA-256 of "Inter/Regular", pinned so the digest never drifts.
        expect(keys).toContain('{B390F7A1-9B9C-EF91-C9F2-B6EDED1D075F}');
    });

    test("each family's font table entry carries its Regular file's panose and signature", async () => {
        const fonts = xmlChildren(await part(await unzip(doc(p(text('x')))), 'word/fontTable.xml'), W, 'font');
        const inter = fonts.find((font) => w(font, 'name') === 'Inter');
        const sig = child(inter, 'sig');
        expect(w(child(inter, 'panose1'), 'val')).toBe('02000503000000020004');
        expect(['usb0', 'usb1', 'usb2', 'usb3', 'csb0', 'csb1'].map((name) => w(sig, name))).toEqual([
            'E0000AFF',
            '5200A1FF',
            '00000021',
            '00000000',
            '0000019F',
            '00000000',
        ]);
        for (const [family, files] of FONT_FILES) {
            const os2 = sfntTables(fs.readFileSync(files.Regular)).get('OS/2');
            if (!os2) throw new Error(`${family} has no OS/2 table`);
            const hex32 = (offset: number) => os2.readUInt32BE(offset).toString(16).toUpperCase().padStart(8, '0');
            const font = fonts.find((candidate) => w(candidate, 'name') === family);
            expect([w(child(font, 'panose1'), 'val'), w(child(font, 'charset'), 'val')]).toEqual([
                os2.subarray(32, 42).toString('hex').toUpperCase(),
                '00',
            ]);
            expect(['usb0', 'usb1', 'usb2', 'usb3', 'csb0', 'csb1'].map((name) => w(child(font, 'sig'), name))).toEqual(
                [42, 46, 50, 54, 78, 82].map(hex32),
            );
        }
    });
});

describe('docx writer — bounds', () => {
    async function xmlBytes(json: JSONContent): Promise<number> {
        const zip = await unzip(json);
        // The embedded fonts are whole files, the same for every doc.
        const parts = zip.names().filter((name) => !name.endsWith('.odttf'));
        return parts.reduce((sum, name) => sum + (entryText(zip, name)?.length ?? 0), 0);
    }

    // What the walk amplifies: a row of wide cells widens the grid every later row is filled to, and every list
    // registers its numbering.
    function hostile(rows: number): JSONContent {
        const cell = (attrs: Record<string, unknown>) => td(attrs, p(text('x')));
        return doc(
            table(
                tr(...Array.from({ length: rows }, () => cell({ colspan: 63 }))),
                ...Array.from({ length: rows }, () => tr(cell({}))),
            ),
            ...Array.from({ length: rows * 20 }, () => ul()),
        );
    }

    test('the output grows linearly with a hostile doc, within a bounded factor of its JSON', async () => {
        const [small, large] = await Promise.all([xmlBytes(hostile(50)), xmlBytes(hostile(100))]);
        expect(large / small).toBeLessThan(2.2);
        expect(large).toBeLessThan(25 * JSON.stringify(hostile(100)).length);
    });

    test('a block of more blocks than a call takes arguments exports', async () => {
        const lines = 'x\n'.repeat(1_100_000);
        const document = entryText(await unzip(doc(code(lines, 'plaintext'))), 'word/document.xml') ?? '';
        expect(document.split('w:val="CodeBlock-plaintext"').length - 1).toBe(1_100_001);
    });
});
