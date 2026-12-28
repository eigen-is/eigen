import { describe, expect, test } from 'bun:test';
import { readParts, shapeOf, shapeOfParts } from '../../../fixtures/odf';
import { chartContent, chartEntry, chartFile } from '../../../fixtures/odf-charts';

const style = (name: string, attributes: string, properties = '') =>
    `<style:style style:name="${name}" style:family="paragraph" ${attributes}>${properties}</style:style>`;
const BOLD = '<style:text-properties fo:font-weight="bold"/>';
const ITALIC = '<style:text-properties fo:font-style="italic"/>';
const COMMON = [
    style('Heading_20_1', 'style:display-name="Heading 1" style:default-outline-level="1"', BOLD),
    style('Heading_20_6', 'style:display-name="Heading 6"', ITALIC),
    style('Kop2', 'style:display-name="Kop 2" style:default-outline-level="2"'),
    style('Quotations', '', ITALIC),
    style('Quotations_20_2', ''),
    style('Citaat', ''),
    style('Intensives_20_Zitat', ''),
    style('Quotations_20_12', ''),
    style('Strong', '', BOLD),
].join('');
const AUTOMATIC = [
    style('P1', 'style:parent-style-name="Heading_20_1"'),
    style('P2', 'style:parent-style-name="Heading_20_1" style:default-outline-level=""'),
    style('P3', 'style:parent-style-name="Quotations"', BOLD),
    style('P4', 'style:parent-style-name="Quotations"', ITALIC),
    style('P5', '', '<style:text-properties text:display="none"/>'),
    '<style:style style:name="B" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>',
    '<style:style style:name="W500" style:family="text"><style:text-properties fo:font-weight="500"/></style:style>',
    '<style:style style:name="W600" style:family="text"><style:text-properties fo:font-weight="600"/></style:style>',
    '<style:style style:name="Slanted" style:family="text"><style:text-properties fo:font-style="oblique"/></style:style>',
    '<style:style style:name="I" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>',
    '<style:style style:name="U" style:family="text"><style:text-properties fo:font-style="normal"/></style:style>',
].join('');
const p = (name: string, text: string) => `<text:p text:style-name="${name}">${text}</text:p>`;
const h = (level: number, text: string) => `<text:h text:outline-level="${level}">${text}</text:h>`;
const span = (name: string, text: string) => `<text:span text:style-name="${name}">${text}</text:span>`;
const link = (href: string, text: string) => `<text:a xlink:href="${href}">${text}</text:a>`;

describe('paragraphs and headings', () => {
    test.each([
        ['a heading takes its level, and one past the last is the last', h(2, 'a') + h(9, 'b'), 'h2[a] h6[b]'],
        ['a paragraph in a heading style is one', p('P1', 'a') + p('Kop2', 'b'), 'h1[a] h2[b]'],
        ['a style that takes the level back is none', p('P2', 'a'), 'p[b{a}]'],
        ['an empty heading is an empty line', h(1, ' '), 'p[]'],
        ['a hidden paragraph is left out', `${p('P5', 'a')}<text:p>b</text:p>`, 'p[b]'],
        ['an empty body is one empty line', '', 'p[]'],
        ['a break and a tab stay', '<text:p>a<text:line-break/>b<text:tab/>c</text:p>', 'p[a/b\tc]'],
        ['a section is its blocks', `<text:section>${h(1, 'a')}<text:p>b</text:p></text:section>`, 'h1[a] p[b]'],
        ['a hidden section is left out', '<text:section text:display="none"><text:p>a</text:p></text:section>', 'p[]'],
        [
            'a section is left out where the file says its condition hides it',
            '<text:section text:display="condition" text:is-hidden="true"><text:p>a</text:p></text:section><text:section text:display="condition"><text:p>b</text:p></text:section>',
            'p[b]',
        ],
        [
            'a paragraph is left out where the file says its field hides it',
            '<text:p>a<text:hidden-paragraph text:is-hidden="true"/></text:p><text:p>b<text:hidden-paragraph/></text:p>',
            'p[b]',
        ],
        [
            'such a field hides its paragraph from inside a span or a link too',
            '<text:p>a<text:a><text:span><text:hidden-paragraph text:is-hidden="true"/></text:span></text:a></text:p><text:p>b</text:p>',
            'p[b]',
        ],
        [
            'a tracked insertion is its text, and a comment is none',
            '<text:p>a<text:change-start text:change-id="c"/>b<text:change-end text:change-id="c"/><office:annotation office:name="n"><text:p>note</text:p></office:annotation>c<office:annotation-end office:name="n"/></text:p>',
            'p[abc]',
        ],
        [
            'a tracked deletion is left out',
            '<text:tracked-changes><text:changed-region><text:deletion><text:p>gone</text:p></text:deletion></text:changed-region></text:tracked-changes><text:p>a</text:p>',
            'p[a]',
        ],
    ])('%s', (_name, body, shape) => {
        expect(shapeOfParts({ body, automatic: AUTOMATIC, common: COMMON })).toBe(shape);
    });
});

test('tracked changes are accepted and counted, a deletion inside an insertion as one of each', () => {
    const region = (changes: string) => `<text:changed-region>${changes}</text:changed-region>`;
    const deletion = '<text:deletion><text:p>gone</text:p></text:deletion>';
    const { doc, warnings } = readParts({
        body: `<text:tracked-changes>${region('<text:insertion/>')}${region(`${deletion}<text:insertion/>`)}${region('<text:format-change/>')}</text:tracked-changes><text:p>a</text:p>`,
    });
    expect(shapeOf(doc.toJSON())).toBe('p[a]');
    expect(warnings).toEqual([
        { code: 'insertions-accepted', count: 2 },
        { code: 'deletions-accepted', count: 1 },
    ]);
});

describe('bold and italic', () => {
    test.each([
        ['a span marks its text', `<text:p>a${span('B', 'b')}${span('B', span('I', 'c'))}</text:p>`, 'p[ab{b}b{i{c}}]'],
        ['a weight from semibold up is bold', `<text:p>${span('W500', 'a')}${span('W600', 'b')}</text:p>`, 'p[ab{b}]'],
        ['an oblique face is italic', `<text:p>${span('Slanted', 'a')}</text:p>`, 'p[i{a}]'],
        ['neighbours in one look are one text', `<text:p>${span('B', 'a')}${span('B', 'b')}</text:p>`, 'p[b{ab}]'],
        ['a named style gives its look to all its text', p('Strong', `a${span('I', 'b')}`), 'p[b{a}b{i{b}}]'],
        ["a heading's style is its own look", p('Heading_20_1', `a${span('B', 'b')}`), 'h1[ab{b}]'],
        ['upright text in a heading Eigen draws italic', p('Heading_20_6', `a${span('U', 'b')}`), 'h6[ai{b}]'],
        ['a quote deeper than the doc nests one', p('Quotations_20_12', 'a'), `${'q['.repeat(8)}p[a]${']'.repeat(8)}`],
        ["a quote's style is its own look", p('Quotations', `a${span('I', 'b')}`), 'q[p[ai{b}]]'],
        ['what somebody gave a quote is not', p('P3', 'a') + p('P4', 'b'), 'q[p[b{a}] p[i{b}]]'],
    ])('%s', (_name, body, shape) => {
        expect(shapeOfParts({ body, automatic: AUTOMATIC, common: COMMON })).toBe(shape);
    });
});

describe('links', () => {
    test.each([
        ['https://example.com/?a=1&amp;b=2', 'p[a(https://example.com/?a=1&b=2){x}]'],
        ['mailto:a@example.com', 'p[a(mailto:a@example.com){x}]'],
        ['https://eigen.test/drive/1', 'p[a(/drive/1){x}]'],
        ['https://eigen.test//evil.example', 'p[a(https://eigen.test//evil.example){x}]'],
        ['#Chapter 2|outline', 'p[x]'],
        ['javascript:alert(1)', 'p[x]'],
        [' java\nscript:alert(1)', 'p[x]'],
        ['data:text/html,x', 'p[x]'],
        ['', 'p[x]'],
    ])('a link to %p', (href, shape) => {
        expect(shapeOfParts({ body: `<text:p>${link(href, 'x')}</text:p>` })).toBe(shape);
    });

    test('a link keeps its title and the look inside it', () => {
        const body = `<text:p><text:a xlink:href="https://eigen.is" office:title="Home">${span('B', 'x')}</text:a></text:p>`;
        expect(shapeOfParts({ body, automatic: AUTOMATIC })).toBe('p[a(https://eigen.is|Home){b{x}}]');
    });
});

describe('quotes', () => {
    test("Word's two quote styles are quotes in the language Word ran in", () => {
        const body = p('Citaat', 'a') + p('Intensives_20_Zitat', 'b');
        expect(shapeOfParts({ body, common: COMMON })).toBe('q[p[a] p[b]]');
    });

    test('paragraphs of a quote style share one quote, and a deeper style nests', () => {
        const body = [p('Quotations', 'a'), p('Quotations', 'b'), p('Quotations_20_2', 'c'), '<text:p>d</text:p>'];
        expect(shapeOfParts({ body: body.join(''), common: COMMON })).toBe('q[p[a] p[b] q[p[c]]] p[d]');
    });
});

describe('what a quoted paragraph anchors stands in its quote', () => {
    const LINES = '<text:list><text:list-item><text:p>n</text:p></text:list-item></text:list>';
    const frame = (body: string) => `<draw:frame>${body}</draw:frame>`;
    const item = (content: string) => `<text:list-item>${content}</text:list-item>`;

    test.each([
        [
            'a list in a grouped box',
            `<draw:g>${frame(`<draw:text-box>${LINES}</draw:text-box>`)}<draw:line/></draw:g>`,
            'ul[li[p[n]]]',
        ],
        [
            'the text of a grouped box',
            `<draw:g>${frame('<draw:text-box><text:p>n</text:p></draw:text-box>')}<draw:line/></draw:g>`,
            'p[n]',
        ],
        ['the line a missing picture leaves', frame('<draw:image xlink:href="gone.png"/>'), 'p[Picture not imported]'],
    ])('%s', (_name, anchored, shape) => {
        const body = p('Quotations', `a${anchored}`) + p('Quotations', 'b');
        expect(shapeOfParts({ body, common: COMMON })).toBe(`q[p[a] ${shape} p[b]]`);
        const list = `<text:list>${item(p('Quotations', `a${anchored}`))}${item(p('Quotations', 'b'))}</text:list>`;
        expect(shapeOfParts({ body: list, common: COMMON })).toBe(`q[ul[li[p[a] ${shape}] li[p[b]]]]`);
    });
});

describe('notes', () => {
    const note = (body: string, kind = 'footnote') =>
        `<text:note text:note-class="${kind}"><text:note-citation>1</text:note-citation><text:note-body>${body}</text:note-body></text:note>`;
    const COMMON_NOTE = `${COMMON}<style:style style:name="Footnote" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-bottom="2pt" fo:line-height="100%"/><style:text-properties fo:font-size="10pt"/></style:style>`;
    const lines = '<text:list><text:list-item><text:p>n</text:p></text:list-item></text:list>';

    test.each([
        ['a footnote stands where its reference does', `a${note('<text:p>b</text:p>')}c`, 'p[a(p[b])c]'],
        ['an endnote is a footnote', `a${note('<text:p>b</text:p>', 'endnote')}`, 'p[a(p[b])]'],
        ['it holds each of its paragraphs', note('<text:p> b</text:p><text:p>c</text:p>'), 'p[(p[b] p[c])]'],
        ['one without text is an empty one', `a${note('')}`, 'p[a(p[])]'],
        ['a heading and a list in it are paragraphs', note(`<text:h>h</text:h>${lines}`), 'p[(p[h] p[n])]'],
        [
            'a note in it is a paragraph more',
            note(`<text:p>b${note('<text:p>c</text:p>')}d</text:p>`),
            'p[(p[bd] p[c])]',
        ],
        [
            'so is a text box in it',
            note('<text:p>b<draw:frame><draw:text-box><text:p>c</text:p></draw:text-box></draw:frame></text:p>'),
            'p[(p[b] p[c])]',
        ],
    ])('%s', (_name, content, shape) => {
        expect(shapeOfParts({ body: `<text:p>${content}</text:p>` })).toBe(shape);
    });

    test('its paragraphs are set apart from the style of a note, not from the text', () => {
        const styled = note('<text:p text:style-name="Footnote">a</text:p><text:p text:style-name="Far">b</text:p>');
        const far =
            '<style:style style:name="Far" style:family="paragraph" style:parent-style-name="Footnote"><style:paragraph-properties fo:margin-bottom="9pt"/><style:text-properties fo:font-size="14pt"/></style:style>';
        const { doc } = readParts({ body: `<text:p>${styled}</text:p>`, common: COMMON_NOTE, automatic: far });
        const [near, apart] = doc.toJSON().content[0].content[0].content;
        expect(near.attrs).toMatchObject({ spaceAfter: null, lineSpacing: null });
        expect(near.content).toEqual([{ type: 'text', text: 'a' }]);
        expect(apart.attrs).toMatchObject({ spaceAfter: 9 });
        expect(apart.content[0].marks).toMatchObject([{ type: 'textStyle', attrs: { fontSize: 14 } }]);
    });

    test('a list in a note counts on its own', () => {
        const list = (text: string, attributes = '') =>
            `<text:list text:style-name="Numbers"${attributes}><text:list-item><text:p>${text}</text:p></text:list-item></text:list>`;
        const automatic =
            '<text:list-style style:name="Numbers"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style>';
        const body = `${list('a')}<text:p>b${note(list('c'))}</text:p>${list('d', ' text:continue-numbering="true"')}`;
        expect(shapeOfParts({ body, automatic })).toBe('ol[li[p[a]]] p[b(p[c])] ol2[li[p[d]]]');
    });

    test('a chart in one is left out and counted, as a note takes none', () => {
        const chart = '<draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>';
        const { doc, warnings } = readParts({
            body: `<text:p>a${note(`<text:p>b${chart}</text:p>`)}</text:p>`,
            manifest: chartEntry(),
            files: [chartFile(chartContent())],
        });
        expect(shapeOf(doc.toJSON())).toBe('p[a(p[b])]');
        expect(warnings).toEqual([{ code: 'charts-dropped', count: 1 }]);
    });
});
