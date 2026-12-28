import { describe, expect, test } from 'bun:test';
import { budget } from '../../lib/core/budget';
import { parseXml } from '../../lib/core/xml';
import { odfChild } from '../../lib/odf/odf';
import { odfStyles } from '../../lib/odf/styles';
import type { TextPiece, TextProperties } from '../../lib/odf/text';
import {
    fontFacesXml,
    readText,
    readTextColor,
    readTextProperties,
    textPropertiesXml,
    textXml,
} from '../../lib/odf/text';
import { contentPart } from '../fixtures/odf';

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

function pieces(inline: string, spaces = 1000, whiteSpace?: 'kept', fields?: ReadonlyMap<string, string>): TextPiece[] {
    const root = parseXml(contentPart(`<text:p>${inline}</text:p>`, STYLES));
    const body = root && odfChild(root, 'office:body');
    const text = body && odfChild(body, 'office:text');
    const paragraph = text && odfChild(text, 'text:p');
    if (!root || !paragraph) throw new Error('no paragraph');
    return readText(paragraph, odfStyles(root, undefined), budget(spaces, 'Too much text'), whiteSpace, fields);
}

test('every property of a look is read back as it was written', () => {
    const look: TextProperties = {
        font: 'Inter',
        sizePt: 11.5,
        color: '#1f4e79',
        letterSpacingPt: -0.5,
        bold: true,
        italic: false,
        underline: true,
        strike: true,
        opacity: 0.4,
    };
    const xml = textPropertiesXml(look);
    const root = parseXml(contentPart('', `<style:style style:name="T" style:family="text">${xml}</style:style>`));
    expect(root && readTextProperties(odfStyles(root, undefined).chain('text', 'T'))).toEqual(look);
});

test.each([
    ['fo:color="#1f4e79"', '#1F4E79'],
    ['fo:color="#1f4e79" style:use-window-font-color="true"', undefined],
    ['fo:color="#1f4e79" style:use-window-font-color="false"', '#1F4E79'],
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

    test('white space a spreadsheet writes raw is kept where it is asked for', () => {
        expect(pieces('  a \n b<text:s/> c  ', 1000, 'kept')).toMatchObject([
            { text: '  a \n b' },
            { text: ' ' },
            { text: ' c  ' },
        ]);
    });

    test('a field shows what this place says, and any other the text it holds', () => {
        const fields = new Map([['text:page-number', '7']]);
        const inline = '<text:page-number>&lt;number&gt;</text:page-number> of <text:page-count>9</text:page-count>';
        const shown = (read: TextPiece[]) => read.map((piece) => (piece.kind === 'text' ? piece.text : '#')).join('');
        expect(shown(pieces(inline, 1000, undefined, fields))).toBe('7 of 9');
        expect(shown(pieces(inline))).toBe('<number> of 9');
    });

    test('a link reaches the text inside its spans', () => {
        const read = pieces('<text:a xlink:href="https://eigen.is"><text:span>a</text:span></text:a>b');
        expect(read.map((piece) => piece.kind === 'text' && piece.link?.href)).toEqual(['https://eigen.is', undefined]);
    });

    test.each(['1001', '4000000000', '9'.repeat(400)])(
        '%s spaces past the limit are refused before they are made',
        (count) => {
            expect(() => pieces(`<text:s text:c="${count}"/>`)).toThrow('Too much text');
        },
    );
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

    test('a look is written for all three scripts', () => {
        expect(textPropertiesXml({ bold: true, italic: false, sizePt: 11 })).toBe(
            '<style:text-properties fo:font-size="11pt" style:font-size-asian="11pt" style:font-size-complex="11pt" fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold" fo:font-style="normal" style:font-style-asian="normal" style:font-style-complex="normal"/>',
        );
        expect(textPropertiesXml({})).toBe('');
    });
});
