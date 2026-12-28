import { describe, expect, test } from 'bun:test';
import { parseXml } from '../../lib/core/xml';
import { odfChild } from '../../lib/odf/odf';
import { odfStyles } from '../../lib/odf/styles';
import type { TextPiece, TextProperties } from '../../lib/odf/text';
import {
    AUTO_COLOR,
    fontFacesXml,
    readText,
    readTextColor,
    readTextProperties,
    textPropertiesXml,
    textXml,
} from '../../lib/odf/text';
import { contentPart } from '../fixtures/odf';
import { withOdfWork } from '../fixtures/odf-work';
import { present } from '../wait-test-helpers';

const textStyle = (name: string, attributes: string) =>
    `<style:style style:name="${name}" style:family="text"><style:text-properties ${attributes}/></style:style>`;
const STYLES = [
    textStyle('Bold', 'fo:font-weight="bold"'),
    textStyle('Heavy', 'fo:font-weight="700"'),
    textStyle('Light', 'fo:font-weight="300"'),
    textStyle('Upright', 'fo:font-weight="normal"'),
    textStyle('Italic', 'fo:font-style="italic"'),
    textStyle('Hidden', 'text:display="none"'),
].join('');

function pieces(inline: string, whiteSpace?: 'kept', fields?: ReadonlyMap<string, string | null>): TextPiece[] {
    const root = present(parseXml(contentPart(`<text:p>${inline}</text:p>`, STYLES)), 'a root');
    const body = odfChild(root, 'office:body');
    const text = body && odfChild(body, 'office:text');
    const paragraph = present(text && odfChild(text, 'text:p'), 'a paragraph');
    return readText(paragraph, odfStyles(root, undefined), whiteSpace, fields);
}

test.each<[string, TextProperties]>([
    [
        'every property',
        {
            font: 'Inter',
            sizePt: 11.5,
            color: '#1f4e79',
            letterSpacingPt: -0.5,
            bold: true,
            italic: false,
            underline: true,
            strike: true,
            opacity: 0.4,
            caps: 'all',
            position: 'subscript',
            background: '#ffff00',
        },
    ],
    ['the color a program draws in its own', { color: AUTO_COLOR }],
])('%s of a look is read back as it was written', (_name, look) => {
    const xml = textPropertiesXml(look);
    const root = parseXml(contentPart('', `<style:style style:name="T" style:family="text">${xml}</style:style>`));
    expect(root && readTextProperties(odfStyles(root, undefined).chain('text', 'T'))).toEqual(look);
});

// LibreOffice holds the two as one property, which the last one decides.
test('capitals state last what they are', () => {
    expect(textPropertiesXml({ caps: 'all' })).toContain(' fo:font-variant="normal" fo:text-transform="uppercase"');
    expect(textPropertiesXml({ caps: 'small' })).toContain(' fo:text-transform="none" fo:font-variant="small-caps"');
});

test.each<[string, TextProperties]>([
    // Word states the line's type alone where it draws none, and LibreOffice its style.
    ['style:text-underline-type="none"', { underline: false }],
    ['style:text-underline-type="single" style:text-underline-style="solid"', { underline: true }],
    ['fo:font-variant="small-caps" fo:text-transform="none"', { caps: 'small' }],
    ['fo:font-variant="normal"', { caps: null }],
    ['style:text-position="super 58%"', { position: 'superscript' }],
    ['style:text-position="-33% 58%"', { position: 'subscript' }],
    ['style:text-position="0% 100%"', { position: null }],
    // Moved off the line at its full size, text is neither.
    ['style:text-position="4% 100%"', { position: null }],
    ['style:text-position="odd"', {}],
    ['fo:background-color="transparent"', { background: null }],
    ['fo:background-color="#C0C0C0"', { background: '#c0c0c0' }],
    ['fo:background-color="red;x:y"', {}],
])('%s reads as %p', (attributes, look) => {
    const root = parseXml(contentPart('', textStyle('T', attributes)));
    expect(root && readTextProperties(odfStyles(root, undefined).chain('text', 'T'))).toEqual(look);
});

test.each([
    ['fo:color="#1f4e79"', '#1f4e79'],
    ['fo:color="#1f4e79" style:use-window-font-color="true"', undefined],
    ['fo:color="#1f4e79" style:use-window-font-color="false"', '#1f4e79'],
    ['fo:color="red;x:y"', undefined],
    ['', undefined],
])('the text color of %s', (attributes, color) => {
    const root = parseXml(contentPart('', textStyle('T', attributes)));
    expect(root && readTextColor(odfStyles(root, undefined).chain('text', 'T'))).toBe(color);
});

const plain = (inline: string) =>
    pieces(inline)
        .map((piece) => (piece.kind === 'text' ? piece.text : piece.kind === 'break' ? '\n' : '#'))
        .join('');

describe('reading text', () => {
    test.each([
        ['  a \n  b ', 'a b '],
        ['a <text:span> b</text:span>', 'a b'],
        ['a<text:s/>b<text:s text:c="3"/>c', 'a b   c'],
        ['<text:s text:c="2"/>a', '  a'],
        ['a<text:tab/> b<text:line-break/> c', 'a\t b\n c'],
        ['a<office:annotation><text:p>note</text:p></office:annotation>b', 'ab'],
        ['<text:ruby><text:ruby-base>a</text:ruby-base><text:ruby-text>x</text:ruby-text></text:ruby>', 'a'],
        ['page <text:page-number>4</text:page-number>', 'page 4'],
        ['a<text:span text:style-name="Hidden">secret</text:span>b', 'ab'],
        ['a <text:variable-set text:display="none">secret</text:variable-set>b', 'a b'],
        ['a<text:hidden-text text:is-hidden="true">shown</text:hidden-text>b', 'ashownb'],
        ['a<text:hidden-text text:string-value="secret"/>b', 'ab'],
        ['a<text:chapter text:display="name">One</text:chapter>b', 'aOneb'],
        ['a<text:bookmark-start text:name="x"/>b<x:odd xmlns:x="urn:x">c</x:odd>', 'abc'],
        ['a<draw:frame/>b<text:note/>', 'a#b#'],
    ])('%p reads as %p', (inline, text) => {
        expect(plain(inline)).toBe(text);
    });

    test('a span keeps what is around it but for what it states', () => {
        const read = pieces(
            '<text:span text:style-name="Bold">a<text:span text:style-name="Italic">b<text:span text:style-name="Upright">c</text:span></text:span></text:span>d<text:span text:style-name="Heavy">e</text:span><text:span text:style-name="Light">f</text:span>',
        );
        expect(read.map((piece) => piece.kind === 'text' && piece.properties)).toEqual([
            { bold: true },
            { bold: true, italic: true },
            { bold: false, italic: true },
            {},
            { bold: true },
            { bold: false },
        ]);
    });

    test('text knows the styles of the spans around it', () => {
        const read = pieces(
            '<text:span text:style-name="Bold">a<text:span text:style-name="Italic">b</text:span></text:span>c',
        );
        const names = read.map((piece) =>
            piece.kind === 'text' ? piece.spans.map((chain) => chain.styles[0]?.name) : [],
        );
        expect(names).toEqual([['Bold'], ['Bold', 'Italic'], []]);
    });

    test('white space a spreadsheet writes raw is kept where it is asked for', () => {
        expect(pieces('  a \n b<text:s/> c  ', 'kept')).toMatchObject([{ text: '  a \n b  c  ' }]);
    });

    test('what cuts the text of one place leaves it one piece', () => {
        const cut = 'a<text:tab/><text:tab/>b<text:s/><!-- c -->d<text:bookmark text:name="x"/>e';
        expect(pieces(cut)).toMatchObject([{ text: 'a\t\tb de' }]);
        // A link of its own, or a span, ends it.
        const link = '<text:a xlink:href="https://eigen.is">c</text:a>';
        const read = pieces(`a<text:span>b</text:span>${link}${link}d`);
        expect(read.map((piece) => piece.kind === 'text' && piece.text)).toEqual(['a', 'b', 'c', 'c', 'd']);
    });

    test('a field shows what this place says, and any other the text it holds', () => {
        const fields = new Map([['text:page-number', '7']]);
        const inline = '<text:page-number>&lt;number&gt;</text:page-number> of <text:page-count>9</text:page-count>';
        const shown = (read: TextPiece[]) => read.map((piece) => (piece.kind === 'text' ? piece.text : '#')).join('');
        expect(shown(pieces(inline, undefined, fields))).toBe('7 of 9');
        expect(shown(pieces(inline))).toBe('<number> of 9');
        // The reader makes something of its own of this one.
        const own = new Map([['text:page-count', null]]);
        expect(shown(pieces(inline, undefined, own))).toBe('<number> of #');
    });

    test('a link reaches the text inside its spans', () => {
        const read = pieces('<text:a xlink:href="https://eigen.is"><text:span>a</text:span></text:a>b');
        expect(read.map((piece) => piece.kind === 'text' && piece.link?.href)).toEqual(['https://eigen.is', undefined]);
    });

    test.each(['20000', '4000000000', '9'.repeat(400)])('%s spaces are as many as any real text has', (count) => {
        expect(plain(`<text:s text:c="${count}"/>`)).toBe(' '.repeat(10_000));
    });

    const link = `<text:a xlink:href="https://eigen.is/${'a'.repeat(1000)}">${'a<text:line-break/>'.repeat(100)}</text:a>`;
    const field = '<text:page-number/>'.repeat(100);
    test.each<[string, string]>([
        ['spaces, a few at a time', '<text:s text:c="1000"/>'.repeat(100)],
        ['a link every word spells out', link],
        ['a field that shows a long text', field],
        ['a span in many others', '<text:span>'.repeat(400) + '</text:span>'.repeat(400)],
    ])('%s are charged each time they are made', (_name, inline) => {
        const fields = new Map([['text:page-number', 'x'.repeat(1000)]]);
        expect(() => withOdfWork(90_000, () => pieces(inline, undefined, fields))).toThrow('Too much work');
    });
});

describe('writing text', () => {
    test.each([
        ['a b', false, 'a b'],
        ['a   b', false, 'a <text:s text:c="2"/>b'],
        [' a', false, ' a'],
        [' a', true, '<text:s text:c="1"/>a'],
        ['  ', true, '<text:s text:c="2"/>'],
        ['a\tb\n c', false, 'a<text:tab/>b<text:line-break/><text:s text:c="1"/>c'],
        ['<&>', false, '&lt;&amp;&gt;'],
    ])('%p is written as elements', (text, collapsing, xml) => {
        expect(textXml(text, collapsing)).toBe(xml);
    });

    test.each(['a  b\tc \n d', '   lead', 'trail  ', '\t tab', 'a & b < c'])('%p reads back as it was', (text) => {
        expect(plain(textXml(text, true))).toBe(text);
    });

    test('a font names its kind, for a computer without it', () => {
        const kinds = fontFacesXml(['Inter', 'Source Serif 4', "A & B's"]).matchAll(
            /svg:font-family="([^"]*)".*?generic="(\w+)"/g,
        );
        expect([...kinds].map(([, name, kind]) => [name, kind])).toEqual([
            ["'Inter'", 'swiss'],
            ["'Source Serif 4'", 'roman'],
            ["'A &amp; B&apos;s'", 'swiss'],
        ]);
    });

    test('a font the package carries names its files', () => {
        const faces = fontFacesXml(['Inter', 'Excalifont'], new Map([['Inter', ['Fonts/a.ttf', 'Fonts/b.ttf']]]));
        expect([...faces.matchAll(/xlink:href="([^"]*)"/g)].map(([, path]) => path)).toEqual([
            'Fonts/a.ttf',
            'Fonts/b.ttf',
        ]);
        expect(faces).toContain(
            'style:name="Excalifont" svg:font-family="\'Excalifont\'" style:font-family-generic="script"/>',
        );
    });

    test('a font is named and its family stated, which is all a chart in LibreOffice reads', () => {
        expect(textPropertiesXml({ font: "A & B's" })).toBe(
            '<style:text-properties style:font-name="A &amp; B&apos;s" style:font-name-asian="A &amp; B&apos;s" style:font-name-complex="A &amp; B&apos;s" fo:font-family="\'A &amp; B&apos;s\'"/>',
        );
    });

    test('a look is written for all three scripts', () => {
        expect(textPropertiesXml({ bold: true, italic: false, sizePt: 11 })).toBe(
            '<style:text-properties fo:font-size="11pt" style:font-size-asian="11pt" style:font-size-complex="11pt" fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold" fo:font-style="normal" style:font-style-asian="normal" style:font-style-complex="normal"/>',
        );
        expect(textPropertiesXml({})).toBe('');
    });
});
