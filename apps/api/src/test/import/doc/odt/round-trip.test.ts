import { expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { FLAT_CHART_LOOK, newChartSpecParts } from '@workspace/lib/charts';
import type { PageSetup } from '@workspace/lib/docs/eigendoc';
import { DEFAULT_NORMAL_STYLE, DEFAULT_PAGE_SETUP } from '@workspace/lib/docs/eigendoc';
import type { ChartPresetName } from '@workspace/lib/types/chart';
import { solidFill } from '@workspace/lib/vector';
import type { MathNode, MathRow } from '@workspace/math';
import { writeMathml } from '@workspace/math';
import { MAX_DECOMPRESSED_BYTES } from '../../../../lib/core/zip';
import type { EigendocBands } from '../../../../lib/document/doc';
import { docSchema } from '../../../../lib/document/doc-schema';
import { lossCounter } from '../../../../lib/document/transform/protocol';
import { writeOdt } from '../../../../lib/export/doc/odt/to-odt';
import { readOdt } from '../../../../lib/import/doc/odt/from-odt';
import { byPlace, expected, sourceNames, stored, withSourceNames } from '../../../fixtures/doc-round-trip';
import { buildAllFeaturesDocJson, buildAllFeaturesDocMedia } from '../../../fixtures/golden-documents';
import { fileSample } from '../../../fixtures/odf-charts';

const ORIGIN = 'https://eigen.test';

// Eigen → odt → Eigen loses nothing of what the odt carries so far, whatever stands in whatever.

const text = (value: string, ...marks: ('bold' | 'italic')[]): JSONContent => ({
    type: 'text',
    text: value,
    marks: marks.map((type) => ({ type })),
});
const marked = (value: string, ...types: string[]): JSONContent => ({
    type: 'text',
    text: value,
    marks: types.map((type) => ({ type })),
});
const styled = (value: string, attrs: JSONContent['attrs']): JSONContent => ({
    type: 'text',
    text: value,
    marks: [{ type: 'textStyle', attrs }],
});
const link = (value: string, title: string | null, ...marks: ('bold' | 'italic')[]): JSONContent => ({
    ...text(value),
    marks: [{ type: 'link', attrs: { href: 'https://eigen.is/a?b=1&c=2', title } }, ...marks.map((type) => ({ type }))],
});
const p = (...content: (string | JSONContent)[]): JSONContent => ({
    type: 'paragraph',
    content: content.map((item) => (typeof item === 'string' ? text(item) : item)),
});
const code = (value: string, language: string | null): JSONContent => ({
    type: 'codeBlock',
    attrs: { language },
    content: value ? [text(value)] : [],
});
const tasks = (...content: JSONContent[]): JSONContent => ({ type: 'taskList', content });
const task = (checked: boolean, ...content: JSONContent[]): JSONContent => ({
    type: 'taskItem',
    attrs: { checked },
    content,
});
const BREAK: JSONContent = { type: 'pageBreak' };
const formatted = (attrs: JSONContent['attrs'], value: string): JSONContent => ({ ...p(value), attrs });
const h = (level: number, ...content: JSONContent[]): JSONContent => ({ type: 'heading', attrs: { level }, content });
const li = (...content: JSONContent[]): JSONContent => ({ type: 'listItem', content });
const ul = (...content: JSONContent[]): JSONContent => ({ type: 'bulletList', content });
const ol = (attrs: JSONContent['attrs'], ...content: JSONContent[]): JSONContent => ({
    type: 'orderedList',
    attrs,
    content,
});
const quote = (...content: JSONContent[]): JSONContent => ({ type: 'blockquote', content });
const th = (...content: JSONContent[]): JSONContent => ({ type: 'tableHeader', content });
const td = (...content: JSONContent[]): JSONContent => ({ type: 'tableCell', content });
const spanning = (attrs: JSONContent['attrs'], cell: JSONContent): JSONContent => ({ ...cell, attrs });
const table = (...rows: JSONContent[][]): JSONContent => ({
    type: 'table',
    content: rows.map((content) => ({ type: 'tableRow', content })),
});
const TABLE = table([th(p('a'))], [td(p('b'))]);
const chart = (preset: ChartPresetName, attrs: JSONContent['attrs']): JSONContent => ({
    type: 'paragraph',
    content: [
        {
            type: 'chart',
            attrs: {
                ...newChartSpecParts(fileSample(preset)),
                ...FLAT_CHART_LOOK,
                seed: null,
                width: 480,
                height: 300,
                ...attrs,
            },
        },
    ],
});
const figure = (attrs: JSONContent['attrs']): JSONContent => ({
    type: 'paragraph',
    content: [{ type: 'figure', attrs: { mediaName: 'image1.png', width: 200, height: 100, ...attrs } }],
});

const layer = (attrs: JSONContent['attrs'], ...content: JSONContent[]): JSONContent => ({
    type: 'textBox',
    attrs: { id: 'a', width: 180, ...attrs },
    content,
});

const note = (...content: JSONContent[]): JSONContent => ({ type: 'footnote', attrs: { id: 'a' }, content });

// As the reader writes it again: without the LaTeX, which no odt holds.
const equation = (display = false): JSONContent => ({
    type: 'equation',
    attrs: {
        mathml: writeMathml([
            { kind: 'scripts', base: [{ kind: 'identifier', text: 'x' }], sup: [{ kind: 'number', text: '2' }] },
        ]),
        display,
    },
});

const toc = (attrs: JSONContent['attrs'] = {}): JSONContent => ({ type: 'tableOfContents', attrs });

const doc = (...content: JSONContent[]): JSONContent => {
    const node = docSchema().nodeFromJSON({ type: 'doc', content });
    node.check();
    return node.toJSON();
};
// A length in mm goes through points.
const near = (length: number) => expect.closeTo(length, 2);
const number = (kind: 'page' | 'pages'): JSONContent => ({ type: 'pageNumber', attrs: { kind } });

function roundTrip(json: JSONContent, bands: EigendocBands = {}, page: PageSetup = DEFAULT_PAGE_SETUP) {
    const { lost, warnings } = lossCounter();
    // The start of a PNG of 400 by 200, which is all a crop needs.
    const png = Uint8Array.from(
        Buffer.from('89504e470d0a1a0a0000000d4948445200000190000000c80806000000', 'hex'),
    ).buffer;
    const file = writeOdt(
        { json, bands, page, style: DEFAULT_NORMAL_STYLE },
        {
            title: 'A doc',
            media: [{ name: 'image1.png', contentType: 'image/png', data: png, width: 400, height: 200 }],
            lost,
        },
    );
    const read = readOdt(Buffer.from(file), { publicOrigin: undefined, maxMediaBytes: MAX_DECOMPRESSED_BYTES });
    // The import names a picture itself.
    const names = new Map(read.media.map(({ name }) => [name, 'image1.png']));
    const named = (node: { toJSON: () => JSONContent }): JSONContent =>
        JSON.parse(
            JSON.stringify(node.toJSON(), (key, value) => (key === 'id' && value ? 'a' : (names.get(value) ?? value))),
        );
    return {
        doc: named(read.doc),
        bands: Object.fromEntries(Object.entries(read.bands).map(([root, band]) => [root, named(band)])),
        page: read.page,
        lost: [...warnings(), ...read.warnings],
    };
}

test.each<[string, JSONContent[]]>([
    ['paragraphs, an empty one among them', [p('one'), { type: 'paragraph' }, p('two')]],
    ['every heading', [1, 2, 3, 4, 5, 6].map((level) => h(level, text('plain '), text('sloped', 'italic')))],
    [
        'bold and italic, alone, together and in a link',
        [p(text('a', 'bold'), text('b', 'italic'), text('c', 'bold', 'italic'), link('d', null, 'bold'), 'e')],
    ],
    [
        'every other mark, alone and together',
        [
            p(marked('a', 'underline'), marked('b', 'strike'), marked('c', 'superscript'), marked('d', 'subscript')),
            p('see ', marked('code', 'code'), ' and ', marked('all', 'underline', 'strike', 'bold', 'italic')),
        ],
    ],
    [
        'fonts, sizes, colors and capitals',
        [
            p(
                styled('a', { fontFamily: 'Source Serif 4' }),
                styled('b', { fontSize: 18.5 }),
                styled('c', { color: '#c00000' }),
                styled('d', { caps: 'all' }),
                styled('e', { caps: 'small', color: '#00aa00', fontSize: 8, fontFamily: 'JetBrains Mono' }),
            ),
            h(2, styled('sized', { fontSize: 30 }), marked('code', 'code')),
        ],
    ],
    [
        'highlights, in the default color and another',
        [
            p(
                { ...text('a'), marks: [{ type: 'highlight', attrs: { color: null } }] },
                { ...text('b'), marks: [{ type: 'highlight', attrs: { color: '#aabbcc' } }] },
            ),
        ],
    ],
    [
        'a title and a subtitle, also in a quote',
        [
            { type: 'title', content: [text('One')] },
            { type: 'subtitle', content: [text('two '), text('sloped', 'italic')] },
            quote({ type: 'title', content: [text('Three')] }, { type: 'subtitle', content: [text('four')] }),
        ],
    ],
    [
        'alignments, of a title and in a cell too',
        [
            ...['center', 'right', 'justify'].map((textAlign) => formatted({ textAlign }, 'a')),
            { type: 'title', attrs: { textAlign: 'center' }, content: [text('b')] },
            table([td(formatted({ textAlign: 'center' }, 'c'), formatted({ textAlign: 'right' }, 'd'))]),
        ],
    ],
    [
        "a paragraph's lines, spaces and indents",
        [
            formatted({ lineSpacing: 2, spaceBefore: 6, spaceAfter: 0 }, 'a'),
            formatted({ indentLeft: 36, indentRight: 18.5, indentFirstLine: -18 }, 'b'),
            formatted({ indentFirstLine: 20 }, 'c'),
            {
                type: 'heading',
                attrs: { level: 2, spaceBefore: 0, spaceAfter: 30, lineSpacing: 1 },
                content: [text('d')],
            },
        ],
    ],
    [
        'lines in a list, a quote and a cell, and an indent past an item',
        [
            ul(li(formatted({ lineSpacing: 2 }, 'a'), formatted({ indentLeft: 20 }, 'b'))),
            quote(formatted({ lineSpacing: 1 }, 'c')),
            table([td(formatted({ lineSpacing: 3, indentLeft: 12 }, 'd'))]),
        ],
    ],
    [
        'code blocks, touching, with a language, in a list and in a quote',
        [
            code('let a = 1;\n\n\tlet  b;\n// end', 'javascript'),
            code('x\ny', null),
            code('', null),
            code('no\nlanguage', null),
            ul(li(p('a'), code('b', 'css'), p('c'))),
            quote(p('a'), code('b\n c', 'css')),
        ],
    ],
    [
        'tasks, nested, in a cell and beside other lists',
        [
            tasks(
                task(true, p('done ', text('bold', 'bold')), p('more')),
                task(false, p('open'), tasks(task(true, p('in')))),
            ),
            ul(li(p('a'), tasks(task(false, p('b')), task(true, { type: 'paragraph' })))),
            tasks(task(true, p('a'), ul(li(p('b'))))),
            table([td(tasks(task(false, p('a'))), p('b')), td(tasks(task(true, p('a'))))]),
        ],
    ],
    [
        'page breaks before every kind of block',
        [
            p('a'),
            BREAK,
            p('b'),
            BREAK,
            h(1, text('c')),
            BREAK,
            quote(p('d'), BREAK, p('e')),
            BREAK,
            code('f { }', 'css'),
            BREAK,
            { type: 'horizontalRule' },
            BREAK,
            TABLE,
            BREAK,
            table([td(BREAK, p('a'), BREAK, TABLE)]),
            quote(p('a'), BREAK, TABLE, p('b')),
            ul(li(p('a'), BREAK, TABLE, BREAK, p('b'))),
            BREAK,
            ul(li(p('g'), BREAK), li(p('h'), BREAK, p('i'))),
            BREAK,
            ol({}, li(p('j'))),
            BREAK,
            { type: 'paragraph' },
            BREAK,
            p('k'),
            BREAK,
        ],
    ],
    [
        'page breaks before a figure, a chart and a text box',
        [
            p('a'),
            BREAK,
            figure({ caption: 'A caption' }),
            BREAK,
            figure({ alignment: 'left' }),
            BREAK,
            p(layer({}, p('b'), p('c'))),
            BREAK,
            p('d', layer({ layout: 'wrap-right' }, p('e'))),
            BREAK,
            chart('pie', {}),
        ],
    ],
    [
        'rules, also in a list and a quote',
        [
            { type: 'horizontalRule' },
            ul(li(p('a'), { type: 'horizontalRule' })),
            quote(p('b'), { type: 'horizontalRule' }, p('c')),
        ],
    ],
    [
        'quotes and code blocks that touch',
        [
            quote(p('a')),
            quote(p('b'), quote(p('c')), quote(code('d', 'css'), code('e', 'css'))),
            code('f', 'css'),
            quote(ul(li(p('g'), code('h', 'css'), code('i', 'css')))),
        ],
    ],
    ['links that touch, apart by their title', [p(link('a', null), link('b', 'T & "t"'), link('c', null))]],
    [
        'spaces, tabs and breaks',
        [p('  two  in  a  row  '), p('a\t\tb', { type: 'hardBreak' }, ' after a break'), p(text('a ', 'bold'), ' b')],
    ],
    ['characters XML spells its own way', [p('a < b && c > "d" ]]>')]],
    ['lists in lists', [ul(li(p('a'), ul(li(p('b'), ol({ start: 1 }, li(p('c')))))), li(p('d')))]],
    [
        'numbered lists that store no type, whose depth decides it',
        [ol({}, li(p('a'), ol({}, li(p('b'), ol({}, li(p('c')))))))],
    ],
    [
        'numbers from another start and in another format',
        [ol({ start: 4 }, li(p('a')), li(p('b'), ol({ start: 0, type: 'I' }, li(p('c')))))],
    ],
    ['two lists of one kind that touch', [ul(li(p('a'))), ul(li(p('b'))), ol({}, li(p('c'))), ol({}, li(p('d')))]],
    ['several blocks in an item', [ol({}, li(p('a'), p('b'), ul(li(p('c'))), p('d')), li(p('e')))]],
    [
        'a table in an item, with more after it',
        [ol({}, li(p('a'), TABLE, p('b')), li(p('c'), ul(li(p('d'), TABLE), li(p('e')))), li(p('f')))],
    ],
    ['a table of a set width in an item', [ul(li(p('a'), table([spanning({ colwidth: [80] }, td(p('b')))]), p('c')))]],
    ['two lists after a table in an item', [ul(li(p('a'), TABLE, ul(li(p('b'))), ul(li(p('c')))))]],
    ['a list that goes on after a table as a new one', [ul(li(p('a'), ol({}, li(p('b'))), TABLE, ol({}, li(p('c')))))]],
    [
        'quotes in quotes, with a heading, a list and a table',
        [quote(p('a'), quote(p('b'), h(2, text('c'))), ul(li(p('d')), li(p('e'))), TABLE, p('f')), p('g')],
    ],
    ['a quote in an item', [ul(li(p('a'), quote(p('b')), p('c')), li(p('d')))]],
    [
        'a table with header cells down its side, and cells that span',
        [
            table(
                [th(p('a')), spanning({ colspan: 2 }, th(p('b')))],
                [spanning({ rowspan: 2 }, th(p('c'))), td(p('d')), td(p('e'))],
                [td(p('f')), td(p('g'), p('h'))],
            ),
        ],
    ],
    [
        'the widths of columns',
        [table([spanning({ colwidth: [80] }, td(p('a'))), spanning({ colwidth: [133] }, td(p('b')))])],
    ],
    [
        'a column of no width beside one of a width',
        [table([spanning({ colwidth: [80] }, td(p('a'))), td(p('b')), spanning({ colwidth: [133] }, td(p('c')))])],
    ],
    [
        'the fill of a cell, with light text and a table on it',
        [
            table(
                [
                    spanning({ backgroundColor: '#1f3864' }, th(p(styled('a', { color: '#ffffff' })))),
                    spanning({ backgroundColor: '#ffe699', rowspan: 2 }, td(p('b'), TABLE)),
                ],
                [td(p('c'))],
            ),
        ],
    ],
    [
        'the sides of a cell',
        [
            table([
                spanning({ borderTop: '3px solid #c00000', borderLeft: 'none' }, td(p('a'))),
                spanning({ borderRight: '0.67px dashed #00aa00', borderBottom: '2px dotted #000000' }, td(p('b'))),
                spanning({ colspan: 2, borderTop: 'none', borderBottom: '4px double #0000ff' }, th(p('c'))),
            ]),
        ],
    ],
    [
        'the alignment of a cell, with one paragraph and with more, and in a header',
        [
            table(
                [spanning({ align: 'center' }, th(p('a'))), spanning({ align: 'justify' }, th(p('b')))],
                [spanning({ align: 'right' }, td(p('c'), h(2, text('d')))), spanning({ align: 'center' }, td(p()))],
            ),
        ],
    ],
    ['a table and a list in a cell', [table([td(p('a'), TABLE, ul(li(p('b')))), td(p('c'))])]],
    [
        'pictures at every side, with their alternative text',
        [figure({ alt: 'A <b> & "c"' }), figure({ alignment: 'left' }), figure({ alignment: 'right', width: 90 })],
    ],
    [
        'a picture cropped and mirrored each way',
        [
            figure({ crop: '0.25 0 0.1 0.5' }),
            figure({ flipH: true, crop: '0.25 0 0.1 0.5' }),
            figure({ flipV: true, crop: '0.25 0 0.1 0.5' }),
            figure({ flipH: true, flipV: true }),
        ],
    ],
    [
        'captions, in the flow and beside the text',
        [
            figure({ caption: 'One\ntwo', alignment: 'left' }),
            figure({ caption: 'Three' }),
            p(
                {
                    type: 'figure',
                    attrs: { mediaName: 'image1.png', width: 90, height: 45, layout: 'wrap-right', caption: 'c' },
                },
                'a',
            ),
            ul(li(figure({ caption: 'd', width: 90, height: 45, alignment: 'right' }))),
        ],
    ],
    [
        'what floats beside, over and under the text, in a heading, a list and a quote',
        [
            ...['wrap-left', 'wrap-right'].map((layout) => {
                const [picture] = figure({ layout, width: 90, height: 45 }).content ?? [];
                return p({ ...picture }, 'a');
            }),
            {
                ...p({ ...figure({ layout: 'front', offsetX: 300, offsetY: -20 }).content?.[0] }, 'a'),
                attrs: { spaceBefore: 30, indentLeft: 36 },
            },
            h(1, { ...figure({ layout: 'behind', offsetX: -30, offsetY: 12 }).content?.[0] }, text('b')),
            ul(
                li(p({ ...figure({ layout: 'front', offsetX: 40, offsetY: 5 }).content?.[0] }, 'c')),
                li(p({ ...figure({ layout: 'wrap-left' }).content?.[0] }, 'd')),
            ),
            quote(p({ ...figure({ layout: 'behind', offsetX: 0, offsetY: 0 }).content?.[0] }, 'e')),
        ],
    ],
    [
        'text boxes of every look, in every place',
        [
            p(
                layer(
                    {
                        alignment: 'left',
                        height: 90,
                        fill: '#ffeedd',
                        outline: '2px dashed #c00000',
                        verticalAlign: 'middle',
                    },
                    p('a'),
                    p(),
                ),
            ),
            p(layer({ rounded: true, fill: '#ffeedd', height: 200, alignment: 'right' }, p('b', text('c', 'bold')))),
            p(layer({ layout: 'wrap-right', outline: '3px double #00aa00', paddingX: 20, paddingY: 0 }, p('d')), 'e'),
            p(layer({ layout: 'front', offsetX: 330, offsetY: 60 }, figure({ width: 90, height: 45 }), p('f')), 'g'),
            table([td(p(layer({ outline: '1px solid #000000' }, p('h'))))]),
        ],
    ],
    [
        'notes, wherever their reference stands',
        [
            h(1, text('a'), note(p('one'))),
            p(
                'b',
                note(p('two ', text('bold', 'bold'), link('c', null)), p('its second')),
                ' goes on',
                note(p('three')),
            ),
            quote(p('d', note(p('four')))),
            ul(li(p('e', note(p('five'))))),
            tasks(task(true, p('f', note(p('six'))))),
            table([td(p('g', note(p(), p('seven'))))]),
            p(note(p('eight'))),
        ],
    ],
    [
        'the formats, sizes and pictures of a note',
        [
            p(
                'a',
                note(
                    formatted({ spaceBefore: 4, spaceAfter: 9, lineSpacing: 1.5, textAlign: 'center' }, 'b'),
                    formatted({ indentLeft: 20, indentFirstLine: 10 }, 'c'),
                    p(styled('large', { fontSize: 14 }), styled('as the text', { fontSize: 11 })),
                    figure({ alignment: 'center' }),
                ),
            ),
            table([td(p('a', note(figure({ width: 500, height: 250 })))), td(p('b')), td(p('c'))]),
        ],
    ],
    [
        'tables of contents, each at its depth and with its page numbers and leader',
        [
            p('Contents'),
            toc({ level1: { font: 'Source Serif 4', size: 14, bold: true } }),
            BREAK,
            toc({ levels: 1, leader: 'none', level1: { font: 'Source Serif 4', size: 14, bold: true } }),
            h(1, text('One  '), text('sloped', 'italic'), note(p('of a heading'))),
            h(3, text('Three')),
            quote(h(2, text('Two'))),
            table([td(h(1, text('In a cell')))]),
        ],
    ],
    [
        'one without page numbers',
        [
            toc({ levels: 6, pageNumbers: false }),
            h(6, text('Six')),
            h(1, text('a'), figure({ layout: 'wrap-left' }).content?.[0] ?? {}, text('b')),
        ],
    ],
    ['one without page numbers or a leader', [toc({ pageNumbers: false, leader: 'none' }), h(1, text('One'))]],
    ['one that lists nothing', [p('a'), BREAK, toc(), p('b')]],
    [
        'a quote in a task, before its text and after it',
        [tasks(task(false, p('a'), quote(p('b')), p('c')), task(true, p('d'), quote(p('e'), p('f'))))],
    ],
    [
        'the numbers of lists in a task and in a table of an item',
        [
            tasks(task(false, p('a'), ol({ start: 1, type: 'a' }, li(p('b')), li(p('c'), ol({}, li(p('d'))))))),
            tasks(task(false, p('a'), ol({}, li(p('b'))))),
            ol(
                {},
                li(
                    p('a'),
                    table([
                        td(ol({ start: 1, type: '1' }, li(p('b'), ol({}, li(p('c')))))),
                        td(ol({}, li(p('d')))),
                        td(ol({ start: 1, type: 'I' }, li(p('e')))),
                    ]),
                ),
            ),
        ],
    ],
    [
        'header cells that hold a list or tasks beside a body cell',
        [table([th(ul(li(p('a'), ul(li(p('b')))))), th(tasks(task(false, p('c')))), td(p('d'))])],
    ],
    [
        'equations in a line, on their own and displayed, beside a chart',
        [
            p(' a ', equation(), equation(), ' b '),
            chart('line', {}),
            p(equation()),
            { ...p(equation()), attrs: { textAlign: 'center' } },
            p(equation(true)),
            ul(li(p(equation(true)), p('a'))),
            quote(p('a ', equation())),
            table([td(p(equation(true)))]),
            p('a', note(p('b ', equation()), p(equation(true)))),
            p('a', layer({ layout: 'wrap-right' }, p('c ', equation()))),
            p(layer({ layout: 'wrap-right' }, p('beside')), equation(true)),
        ],
    ],
    [
        'charts at every side',
        [
            chart('combo', { fill: solidFill('#ffeedd'), strokeColor: '#112233', strokeWidth: 2 }),
            chart('pie', { alignment: 'left' }),
            chart('bar', { alignment: 'right', width: 90 }),
        ],
    ],
    ['a chart in a quote and one in a cell', [quote(p('a'), chart('line', {})), table([td(chart('area', {}))])]],
])('%s', (_name, content) => {
    const json = doc(...content);
    const read = roundTrip(json);
    expect(read.doc).toEqual(json);
    expect(read.lost).toEqual([]);
});

// U+0311 stands for the accents Eigen has no spacing character for.
const ACCENTS = [
    ...'\u0300\u0301\u0302\u0303\u0304\u0305\u0306\u0307\u0308\u030A\u030B\u030C\u0311',
    ...'\u20D0\u20D1\u20D6\u20D7\u20E1',
];
const X: MathRow = [{ kind: 'identifier', text: 'x' }];
const SUM: MathRow = [{ kind: 'operator', text: '∑' }];
const LOW_LINE: MathRow = [{ kind: 'operator', text: '_' }];
const HAT: MathNode = { kind: 'accent', accent: '\u0302', body: X };

test.each<[string, MathNode]>([
    ...ACCENTS.map((accent): [string, MathNode] => [
        `the accent U+${accent.charCodeAt(0).toString(16)}`,
        { kind: 'accent', accent, body: X },
    ]),
    ['a line over', { kind: 'line', position: 'over', body: X }],
    ['a line under', { kind: 'line', position: 'under', body: X }],
    ['an accent over a large operator', { kind: 'accent', accent: '\u0302', body: SUM }],
    ['an accent in an accent', { kind: 'accent', accent: '\u20D7', body: [HAT, HAT] }],
    ['a line under an accent', { kind: 'line', position: 'under', body: [HAT] }],
    ['a brace over an accent', { kind: 'brace', char: '⏞', position: 'over', body: [HAT] }],
    [
        'a limit that looks like an accent',
        { kind: 'limit', position: 'over', base: X, limit: [{ kind: 'operator', text: '→' }] },
    ],
    ['an accent in a script', { kind: 'scripts', base: X, sup: [HAT] }],
    [
        'a sum over an accent, of two parts',
        { kind: 'nary', operator: '∑', limits: 'under', sub: [HAT], body: [HAT, { kind: 'operator', text: '+' }, HAT] },
    ],
    ['a sum over a low line', { kind: 'nary', operator: '∑', limits: 'under', sub: LOW_LINE, body: [HAT] }],
])('an equation of %s', (_name, node) => {
    const json = doc(p({ type: 'equation', attrs: { mathml: writeMathml([node]), display: true } }));
    expect(roundTrip(json).doc).toEqual(json);
});

// OpenDocument has a header's distance from the edge, and a page 1 of its own, only beside a header.
test.each<[string, Partial<PageSetup>, EigendocBands]>([
    [
        'a page without headers',
        { width: 300.5, height: 210, margin: { top: 15, right: 0, bottom: 33.3, left: 42 } },
        {},
    ],
    ['no pages', { pageless: true }, {}],
    [
        'a header and a footer at their distances',
        { headerDistance: 5, footerDistance: 25.4, margin: { top: 5.5, right: 20, bottom: 25.4, left: 20 } },
        {
            header: doc(p('a'), TABLE, figure({ alignment: 'right' }), quote(p('b')), ul(li(p('c')))),
            footer: doc(p('Page ', number('page'), ' of ', number('pages'))),
        },
    ],
    [
        "page 1's own beside the others'",
        { differentFirstPage: true },
        {
            header: doc(formatted({ textAlign: 'right', spaceAfter: 6 }, 'a'), p('b')),
            footer: doc(p(styled('c', { color: '#ff0000' }))),
            headerFirst: doc(table([td(p('d')), td(p('e'))])),
            footerFirst: doc(ol({ start: 3 }, li(p('f')))),
        },
    ],
    [
        'a header on every page but the first',
        { differentFirstPage: true, footerDistance: 12.7 },
        { header: doc(p('a')) },
    ],
    ['a footer on the first page alone', { differentFirstPage: true }, { footerFirst: doc(p('a')) }],
])('the page: %s', (_name, setup, bands) => {
    const page = { ...DEFAULT_PAGE_SETUP, ...setup };
    const json = doc(p('x', number('page')));
    const read = roundTrip(json, bands, page);
    const { margin, ...rest } = page;
    for (const [side, length] of Object.entries(margin)) expect(read.page.margin).toHaveProperty(side, near(length));
    for (const [name, value] of Object.entries(rest))
        expect(read.page).toHaveProperty(name, typeof value === 'number' ? near(value) : value);
    expect([read.doc, read.bands, read.lost]).toEqual([json, bands, []]);
});

test('the all-features doc comes back as it was written, but for the differences a docx has too', () => {
    const { lost, warnings } = lossCounter();
    const file = writeOdt(
        { json: buildAllFeaturesDocJson(), bands: {}, page: DEFAULT_PAGE_SETUP, style: DEFAULT_NORMAL_STYLE },
        { title: 'All features', media: buildAllFeaturesDocMedia(), publicOrigin: ORIGIN, lost },
    );
    const read = readOdt(file, { publicOrigin: ORIGIN, maxMediaBytes: MAX_DECOMPRESSED_BYTES });
    const source = docSchema().nodeFromJSON(buildAllFeaturesDocJson()).toJSON();
    const imported = withSourceNames(read.doc.toJSON(), sourceNames(read.media));
    expect(stored(byPlace(imported))).toEqual(stored(byPlace(expected(source, imported, 'odt'))));
    expect([warnings(), read.warnings]).toEqual([[], []]);
});
