import { describe, expect, test } from 'bun:test';
import type { OdpParts } from '../../../fixtures/odp';
import { at, graphic, p, readParts } from '../../../fixtures/odp';

const text = (name: string, properties: string, family = 'text', attributes = '') =>
    `<style:style style:name="${name}" style:family="${family}" ${attributes}><style:text-properties ${properties}/></style:style>`;
const paragraph = (name: string, properties: string) =>
    `<style:style style:name="${name}" style:family="paragraph"><style:paragraph-properties ${properties}/></style:style>`;
const list = (name: string, level: string) => `<text:list-style style:name="${name}">${level}</text:list-style>`;

const AUTOMATIC = [
    graphic('Box', 'draw:fill="none" draw:stroke="none"'),
    text('B', 'fo:font-weight="bold"'),
    text('I', 'fo:font-style="italic"'),
    text('U', 'style:text-underline-style="solid"'),
    text('S', 'style:text-line-through-style="solid"'),
    text('Caps', 'fo:text-transform="uppercase"'),
    text('Typed', 'fo:text-transform="none"'),
    text('Small', 'fo:font-variant="small-caps"'),
    text('Big', 'fo:font-size="36pt" fo:color="#00ff00"'),
    list('Dots', '<text:list-level-style-bullet text:level="1" text:bullet-char="•"/>'),
    list('Numbers', '<text:list-level-style-number text:level="1" style:num-format="1"/>'),
    list('Plain', '<text:list-level-style-number text:level="1" style:num-format=""/>'),
].join('');
const span = (style: string, words: string) => `<text:span text:style-name="${style}">${words}</text:span>`;
const items = (style: string, ...inner: string[]) =>
    `<text:list text:style-name="${style}">${inner.map((item) => `<text:list-item>${item}</text:list-item>`).join('')}</text:list>`;

function read(inner: string, { style = 'draw:style-name="Box"', ...parts }: OdpParts & { style?: string } = {}) {
    const { slides, warnings } = readParts({
        shapes: `<draw:frame ${style} ${at(100, 50, 200, 100)}><draw:text-box>${inner}</draw:text-box></draw:frame>`,
        ...parts,
        automatic: `${AUTOMATIC}${parts.automatic ?? ''}`,
    });
    return { box: slides[0].elements[0], name: slides[0].name, warnings };
}

describe('the words', () => {
    test.each([
        ['two paragraphs', p('One') + p('Two'), '<p>One</p><p>Two</p>'],
        ['an empty line between', p('One') + p('') + p('Two'), '<p>One</p><p></p><p>Two</p>'],
        ['a break', p('One<text:line-break/>Two'), '<p>One<br>Two</p>'],
        [
            'bold, italic and both',
            p(`a ${span('B', 'b')} ${span('I', 'c')} ${span('B', span('I', 'd'))}`),
            '<p>a <strong>b</strong> <em>c</em> <strong><em>d</em></strong></p>',
        ],
        ['capitals of a style, and not of one inside it', p(span('Caps', `a ${span('Typed', 'b')}`)), '<p>A b</p>'],
        ['underline and strike', p(`a ${span('U', 'b')} ${span('S', 'c')}`), '<p>a <u>b</u> <s>c</s></p>'],
        [
            'a link',
            p('to <text:a xlink:href="https://eigen.test/?a=1&amp;b=2">here</text:a>'),
            '<p>to <a href="https://eigen.test/?a=1&amp;b=2">here</a></p>',
        ],
        ['a link to a script as its words', p('<text:a xlink:href="javascript:alert(1)">here</text:a>'), '<p>here</p>'],
        ['what looks like HTML', p('&lt;b&gt; &amp; co'), '<p>&lt;b&gt; &amp; co</p>'],
        ['bullets', items('Dots', p('a'), p('b')), '<ul><li><p>a</p></li><li><p>b</p></li></ul>'],
        ['numbers', items('Numbers', p('a')), '<ol><li><p>a</p></li></ol>'],
        [
            'one list in another',
            items('Dots', p('a') + items('Dots', p('b'))),
            '<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>',
        ],
        ['a list that draws no marker', items('Plain', p('a')), '<p>a</p>'],
        [
            "a list's header, which has no marker",
            `<text:list text:style-name="Dots"><text:list-header>${p('a')}</text:list-header><text:list-item>${p('b')}</text:list-item></text:list>`,
            '<p>a</p><ul><li><p>b</p></li></ul>',
        ],
    ])('%s', (_name, inner, html) => {
        expect(read(inner).box).toMatchObject({ html });
    });
});

describe('the look', () => {
    test('is the paragraph style, then the style of the box, then its parent', () => {
        const automatic = [
            graphic('Own', 'draw:fill="none" draw:stroke="none"').replace(
                '<style:style ',
                '<style:style style:parent-style-name="Parent" ',
            ),
            text('Para', 'fo:font-size="24pt"', 'paragraph'),
        ].join('');
        const common = text('Parent', 'fo:font-size="10pt" fo:color="#ff0000" fo:font-weight="bold"', 'graphic');
        const { box } = read(p('Hi', 'text:style-name="Para"'), {
            style: 'draw:style-name="Own"',
            automatic,
            common,
        });
        expect(box).toMatchObject({ html: '<p>Hi</p>', fontSize: 48, color: '#ff0000', fontWeight: 'bold' });
    });

    test('a text of two sizes takes one for all, and is counted', () => {
        const { box, warnings } = read(p(`${span('Big', 'most of the text')} few`));
        expect(box).toMatchObject({ html: '<p>most of the text few</p>', fontSize: 72, color: '#00ff00' });
        expect(warnings).toEqual([{ code: 'text-simplified', count: 1 }]);
    });

    test('small capitals stay as typed, and are counted', () => {
        const { box, warnings } = read(p(span('Small', 'Hi')));
        expect(box.html).toBe('<p>Hi</p>');
        expect(warnings).toEqual([{ code: 'text-simplified', count: 1 }]);
    });

    test.each([
        ['start', 'left'],
        ['center', 'center'],
        ['end', 'right'],
        ['justify', 'justify'],
    ])('a paragraph set to %s', (stated, textAlign) => {
        const automatic = paragraph('Para', `fo:text-align="${stated}" fo:line-height="200%"`);
        const { box } = read(p('Hi', 'text:style-name="Para"'), { automatic });
        expect(box).toMatchObject({ textAlign, lineHeight: 2.4 });
    });

    // As LibreOffice draws each.
    test.each([
        ['fo:text-align="start"', '', 'right'],
        ['fo:text-align="end"', '', 'left'],
        ['fo:text-align="left"', '', 'left'],
        ['', '', 'right'],
        ['', 'justify', 'right'],
        ['', 'left', 'left'],
        ['', 'center', 'center'],
        ['fo:text-align="start"', 'center', 'center'],
    ])('text from the right, its paragraph %j and its box %j', (stated, boxed, textAlign) => {
        const automatic =
            paragraph('Para', `${stated} style:writing-mode="rl-tb"`) +
            graphic('Side', boxed ? `draw:textarea-horizontal-align="${boxed}"` : '');
        const { box } = read(p('مرحبا', 'text:style-name="Para"'), { automatic, style: 'draw:style-name="Side"' });
        expect(box).toMatchObject({ textAlign });
    });

    test('an exact line height, the inset and where the text stands', () => {
        const automatic =
            paragraph('Para', 'fo:line-height="27pt"') +
            graphic(
                'Low',
                'draw:stroke="none" draw:fill="none" fo:padding-left="3pt" fo:padding-right="5pt" draw:textarea-vertical-align="bottom"',
            );
        const { box } = read(p('Hi', 'text:style-name="Para"'), { automatic, style: 'draw:style-name="Low"' });
        // 18 pt text, 27 pt apart.
        expect(box).toMatchObject({ lineHeight: 1.5, padding: 8, verticalAlign: 'bottom' });
    });

    test('a color nobody chose is the one that shows on the slide', () => {
        const automatic =
            '<style:style style:name="Dark" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#101010"/></style:style>';
        const { slides } = readParts({
            pages: `<draw:page draw:style-name="Dark"><draw:frame draw:style-name="Box" ${at(0, 0, 9, 9)}><draw:text-box>${p('Hi')}</draw:text-box></draw:frame></draw:page>`,
            automatic: AUTOMATIC + automatic,
        });
        expect(slides[0].elements).toMatchObject([{ color: '#ffffff' }]);
    });

    test('text that runs down the page is a box a quarter turned', () => {
        const automatic = graphic('Down', 'draw:stroke="none" draw:fill="none" loext:writing-mode="tb-rl90"');
        const { box } = read(p('Hi'), { automatic, style: 'draw:style-name="Down"' });
        // The box is 400 by 200 px about (400, 200), its text along the shorter side.
        expect(box).toMatchObject({ x: 300, y: 0, width: 200, height: 400, angle: 90 });
    });
});

test("an outline's text takes the size its master gives each level", () => {
    const outline = (level: number, size: number) =>
        text(`M-outline${level}`, `fo:font-size="${size}pt"`, 'presentation');
    const { box, warnings } = read(items('Dots', items('Dots', p('deep'))), {
        style: 'presentation:style-name="pr" presentation:class="outline"',
        automatic:
            '<style:style style:name="pr" style:family="presentation" style:parent-style-name="M-outline1"><style:graphic-properties draw:stroke="none" draw:fill="none"/></style:style>',
        common: outline(1, 32) + outline(2, 28),
    });
    expect(box).toMatchObject({ fontSize: 56 });
    expect(warnings).toEqual([]);
});

test('a title names its slide, before the name the file gives', () => {
    const style = 'draw:style-name="Box" presentation:class="title"';
    expect(read(p('Our  plan') + p('for you'), { style }).name).toBe('Our plan for you');
});
