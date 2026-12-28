import { expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { FLAT_CHART_LOOK, newChartSpecParts } from '@workspace/lib/charts';
import { DEFAULT_NORMAL_STYLE } from '@workspace/lib/docs/eigendoc';
import type { ChartPresetName } from '@workspace/lib/types/chart';
import { solidFill } from '@workspace/lib/vector';
import { MAX_DECOMPRESSED_BYTES } from '../../../../lib/core/zip';
import { docSchema } from '../../../../lib/document/doc-schema';
import { lossCounter, toTransferableText } from '../../../../lib/document/transform/protocol';
import { writeOdt } from '../../../../lib/export/doc/odt/to-odt';
import { readOdt } from '../../../../lib/import/doc/odt/from-odt';
import { fileSample } from '../../../fixtures/odf-charts';

// Eigen → odt → Eigen loses nothing of what the odt carries so far, whatever stands in whatever.

const text = (value: string, ...marks: ('bold' | 'italic')[]): JSONContent => ({
    type: 'text',
    text: value,
    marks: marks.map((type) => ({ type })),
});
const link = (value: string, title: string | null, ...marks: ('bold' | 'italic')[]): JSONContent => ({
    ...text(value),
    marks: [{ type: 'link', attrs: { href: 'https://eigen.is/a?b=1&c=2', title } }, ...marks.map((type) => ({ type }))],
});
const p = (...content: (string | JSONContent)[]): JSONContent => ({
    type: 'paragraph',
    content: content.map((item) => (typeof item === 'string' ? text(item) : item)),
});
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

test.each<[string, JSONContent[]]>([
    ['paragraphs, an empty one among them', [p('one'), { type: 'paragraph' }, p('two')]],
    ['every heading', [1, 2, 3, 4, 5, 6].map((level) => h(level, text('plain '), text('sloped', 'italic')))],
    [
        'bold and italic, alone, together and in a link',
        [p(text('a', 'bold'), text('b', 'italic'), text('c', 'bold', 'italic'), link('d', null, 'bold'), 'e')],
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
    ['a table and a list in a cell', [table([td(p('a'), TABLE, ul(li(p('b')))), td(p('c'))])]],
    [
        'pictures at every side, with their alternative text',
        [figure({ alt: 'A <b> & "c"' }), figure({ alignment: 'left' }), figure({ alignment: 'right', width: 90 })],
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
    const doc = docSchema().nodeFromJSON({ type: 'doc', content });
    doc.check();
    const { lost, warnings } = lossCounter();
    const png = toTransferableText('png');
    const file = writeOdt(
        { json: doc.toJSON(), style: DEFAULT_NORMAL_STYLE },
        {
            title: 'A doc',
            media: [{ name: 'image1.png', contentType: 'image/png', data: png, width: 400, height: 200 }],
            lost,
        },
    );
    const read = readOdt(Buffer.from(file), { publicOrigin: undefined, maxMediaBytes: MAX_DECOMPRESSED_BYTES });
    // The import names a picture itself.
    const names = new Map(read.media.map(({ name }) => [name, 'image1.png']));
    const renamed = JSON.stringify(read.doc.toJSON(), (_key, value) => names.get(value) ?? value);
    expect(JSON.parse(renamed)).toEqual(doc.toJSON());
    expect([warnings(), read.warnings]).toEqual([[], []]);
});
