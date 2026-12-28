import { describe, expect, test } from 'bun:test';
import type { JSONContent } from '@tiptap/core';
import { CHART_DEFAULT_SIZE, CHART_MAX_SIDE, readChartSpec } from '@workspace/lib/charts';
import { markedJpeg } from '../../../fixtures/marked-jpeg';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts, shapeOf, shapeOfParts } from '../../../fixtures/odf';
import { cell, chartContent, chartEntry, chartFile, chartTable, row, series } from '../../../fixtures/odf-charts';

const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);
const files = [
    { name: 'Pictures/a.png', data: PNG },
    { name: 'Pictures/b.svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
];
const AUTOMATIC = [
    '<style:style style:name="Middle" style:family="paragraph"><style:paragraph-properties fo:text-align="center"/></style:style>',
    '<style:style style:name="Low" style:family="paragraph"><style:paragraph-properties fo:margin-top="30pt"/></style:style>',
    '<style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="8pt"/></style:style>',
].join('');
const COMMON = [
    '<style:style style:name="Caption" style:family="paragraph"/>',
    '<style:style style:name="Drawing" style:family="paragraph" style:parent-style-name="Caption"/>',
].join('');
const styled = (properties: string, name = 'S') =>
    `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`;
const image = (href: string) => `<draw:image xlink:href="${href}"/>`;
const frame = (content: string, attributes = 'svg:width="1in" svg:height="0.5in"') =>
    `<draw:frame ${attributes}>${content}</draw:frame>`;
const p = (content: string, style = '') => `<text:p text:style-name="${style}">${content}</text:p>`;

function read(body: string, parts: OdtParts = {}) {
    const { doc, media, warnings } = readParts({ body, automatic: AUTOMATIC, common: COMMON, files, ...parts });
    return { shape: shapeOf(doc.toJSON()), media, warnings };
}

// The figures, charts and text boxes in document order.
function nodesOf(body: string, own: string) {
    const { doc, warnings } = readParts({ body, automatic: AUTOMATIC + own, files });
    const nodes: JSONContent[] = [];
    doc.descendants((node) => {
        if (['figure', 'chart', 'textBox'].includes(node.type.name)) nodes.push(node.toJSON());
    });
    return { nodes, warnings };
}

// Without what is unset.
const set = (attrs: Record<string, unknown>) =>
    Object.fromEntries(
        Object.entries(attrs).filter(([, value]) => value !== null && value !== undefined && value !== ''),
    );

describe('pictures', () => {
    test.each([
        ['alone in its paragraph', p(frame(image('Pictures/a.png'))), 'p[<left 96x48>]'],
        ['alone in a centered one', p(frame(image('./Pictures/a.png')), 'Middle'), 'p[<center 96x48>]'],
        ['in a line of text', p(`a${frame(image('Pictures/a.png'))}b`), 'p[a<center 96x48>b]'],
        [
            'with an alt text',
            p(frame(`${image('Pictures/a.png')}<svg:title>T</svg:title><svg:desc>D</svg:desc>`)),
            'p[<left 96x48 D>]',
        ],
        ['of no known size', p(frame(image('Pictures/a.png'), 'svg:width="0cm" svg:height="NaNcm"')), 'p[<left ?x?>]'],
        ['anchored to the page', frame(image('Pictures/a.png')) + p('a'), 'p[<left 96x48>] p[a]'],
        [
            'in a group and a link',
            p(`<draw:g><draw:a xlink:href="https://eigen.is">${frame(image('Pictures/a.png'))}</draw:a></draw:g>`),
            'p[<left 96x48>]',
        ],
    ])('%s', (_name, body, shape) => {
        const result = read(body);
        expect(result.shape).toBe(shape);
        expect(result.media.map(({ contentType, data }) => [contentType, data.equals(PNG)])).toEqual([
            ['image/png', true],
        ]);
        expect(result.warnings).toEqual([]);
    });

    test('of several formats the first one Eigen keeps is taken', () => {
        const { media } = read(p(frame(image('Pictures/x.svm') + image('Pictures/b.svg') + image('Pictures/a.png'))));
        expect(media.map(({ contentType }) => contentType)).toEqual(['image/svg+xml']);
    });

    test('a photo keeps the mark that turns it a quarter, as a doc has no such turn', () => {
        const photo = (mark: number) => {
            const file = { name: 'Pictures/photo.jpg', data: markedJpeg(mark) };
            return read(p(frame(image(file.name))), { files: [file] }).media.map(({ data }) => data);
        };
        expect(photo(6)).toEqual([markedJpeg(6)]);
        expect(photo(3)).toEqual([markedJpeg(1)]);
    });

    test('one part shown twice is stored once', () => {
        expect(read(p(frame(image('Pictures/a.png'))).repeat(2)).media.length).toBe(1);
    });

    // The picture is a point each way. A frame turned half around draws both flips, and only a mirror goes before the cut.
    test.each<[string, string, string, Record<string, unknown>]>([
        ['no cut', 'fo:clip="rect(0cm, 0cm, 0cm, 0cm)"', '', {}],
        ['a cut', 'fo:clip="rect(0pt, 0.1875pt, 0pt, 0.375pt)"', '', { crop: '0.5 0 0.25 0' }],
        ['a side left alone', 'fo:clip="rect(auto, 0.1875pt, auto, auto)"', '', { crop: '0 0 0.25 0' }],
        ['a mirror', 'style:mirror="horizontal"', '', { flipH: true }],
        ['a mirror upside down', 'style:mirror="vertical"', '', { flipV: true }],
        ['both mirrors', 'style:mirror="horizontal vertical"', '', { flipH: true, flipV: true }],
        [
            'a cut on what a mirror draws',
            'style:mirror="horizontal" fo:clip="rect(0pt, 0.1875pt, 0pt, 0.375pt)"',
            '',
            { crop: '0.25 0 0.5 0', flipH: true },
        ],
        [
            'half a turn',
            'fo:clip="rect(0pt, 0.1875pt, 0pt, 0.375pt)"',
            'draw:transform="rotate (3.14159265358979) translate (2in 2in)"',
            { crop: '0.5 0 0.25 0', flipH: true, flipV: true },
        ],
    ])('%s', (_name, properties, transform, expected) => {
        const attributes = `svg:width="1in" svg:height="0.5in" draw:style-name="S" text:anchor-type="as-char" ${transform}`;
        const result = nodesOf(p(frame(image('Pictures/a.png'), attributes)), styled(properties));
        const { crop, flipH, flipV } = result.nodes[0]?.attrs ?? {};
        expect(set({ crop, flipH, flipV })).toEqual(expected);
        expect(result.warnings).toEqual([]);
    });

    test.each([
        ['on a frame of no known height', 'rect(0pt, 0.1875pt, 0pt, 0pt)', 'svg:width="1in"'],
        ['that leaves nothing', 'rect(0pt, 9in, 0pt, 0pt)', 'svg:width="1in" svg:height="1in"'],
    ])('a cut %s is counted, as the whole picture shows', (_name, clip, size) => {
        const body = p(frame(image('Pictures/a.png'), `${size} draw:style-name="S"`));
        const { nodes, warnings } = nodesOf(body, styled(`fo:clip="${clip}"`));
        expect(nodes.map(({ type, attrs }) => [type, attrs?.['crop']])).toEqual([['figure', null]]);
        expect(warnings).toEqual([{ code: 'crops-dropped', count: 1 }]);
    });
});

describe('where a drawing stands', () => {
    const wrap = (value: string, rest = '') => `style:wrap="${value}" ${rest}`;
    const from = (x: string) => `style:horizontal-pos="${x}" style:horizontal-rel="paragraph"`;
    // The 20 mm of a page without styles, in px.
    const MARGIN = 76;
    const over = `${wrap('run-through')} ${from('from-left')} style:vertical-pos="from-top"`;
    const hung = (properties: string, place = 'svg:x="1in" svg:y="1in"', style = '') => {
        const attributes = `svg:width="1in" svg:height="0.5in" draw:style-name="S" ${place}`;
        const anchor = place.includes('anchor-type') ? '' : ' text:anchor-type="paragraph"';
        return nodesOf(p(`a${frame(image('Pictures/a.png'), attributes + anchor)}`, style), styled(properties));
    };

    test.each<[string, string, Record<string, unknown>]>([
        ['text on its right', wrap('right'), { layout: 'wrap-left' }],
        ['text on its left', wrap('left'), { layout: 'wrap-right' }],
        ['text around it, at the right', wrap('parallel', from('right')), { layout: 'wrap-right' }],
        ['text around it, on the first half', wrap('dynamic', from('from-left')), { layout: 'wrap-left' }],
        ['none beside it, in the middle', wrap('none', from('center')), { alignment: 'center' }],
        ['none beside it, on the first half', wrap('none', from('from-left')), { alignment: 'left' }],
        [
            'text under it',
            `${over} style:vertical-rel="paragraph-content"`,
            { layout: 'front', offsetX: 96, offsetY: 96 },
        ],
        [
            'text over it',
            `${over} style:vertical-rel="line" style:run-through="background"`,
            { layout: 'behind', offsetX: 96, offsetY: 96 },
        ],
        [
            'a place on the page across, and none down',
            `${over} style:horizontal-rel="page" style:vertical-rel="page"`.replace(from('from-left'), ''),
            { layout: 'front', offsetX: 96 - MARGIN, offsetY: 0 },
        ],
    ])('%s', (_name, properties, expected) => {
        const [{ attrs = {} } = {}] = hung(properties).nodes;
        const { layout, alignment, offsetX, offsetY } = attrs;
        // An alignment beside a layout is the default one.
        const place = expected['alignment'] ? { alignment } : { layout: layout === 'block' ? null : layout };
        expect(set({ ...place, offsetX, offsetY })).toEqual(expected);
    });

    test('one counted from the space above its paragraph stands that much higher', () => {
        const down = (relative: string) =>
            hung(`${over} style:vertical-rel="${relative}"`, undefined, 'Low').nodes[0]?.attrs?.['offsetY'];
        // The doc counts from the paragraph's box, which holds its 40 px of space.
        expect([down('paragraph'), down('paragraph-content')]).toEqual([96, 136]);
    });

    test('one past the paper is held to it', () => {
        const across = (x: string) =>
            hung(`${over} style:vertical-rel="line"`, `svg:x="${x}" svg:y="0in"`).nodes[0]?.attrs?.['offsetX'];
        const [first, last] = [across('-900in'), across('900in')].map(Number);
        expect(first).toBeLessThan(0);
        // A4 at 96 px an inch, less the picture's own.
        expect(last - first).toBeCloseTo(794 - 96, -1);
    });

    test.each([
        [
            'a table',
            `<table:table><table:table-row><table:table-cell>`,
            '</table:table-cell></table:table-row></table:table>',
        ],
        ['a text box', '<text:p>a<draw:frame><draw:text-box>', '</draw:text-box></draw:frame></text:p>'],
    ])('nothing in %s is over the text', (_name, open, close) => {
        const inner = p(
            `a${frame(image('Pictures/a.png'), 'draw:style-name="S" text:anchor-type="paragraph" svg:width="1in" svg:height="1in"')}`,
        );
        const { nodes } = nodesOf(open + inner + close, styled(over));
        expect(nodes.find(({ type }) => type === 'figure')?.attrs).toMatchObject({ layout: 'block', offsetX: null });
    });

    test('the pictures of a group, which would stack, stand in the line', () => {
        const picture = frame(image('Pictures/a.png'));
        const group = `<draw:g draw:style-name="S" text:anchor-type="paragraph">${picture}${picture}</draw:g>`;
        const { nodes } = nodesOf(p(`a${group}`), styled(over));
        expect(nodes.map(({ attrs }) => attrs?.['layout'])).toEqual(['block', 'block']);
    });

    test('one of the first page counts from its text, and one of a later page stands in the line', () => {
        const paged = (number: number) => {
            const place = `text:anchor-type="page" text:anchor-page-number="${number}" draw:style-name="S" svg:x="2in" svg:y="3in" svg:width="1in" svg:height="1in"`;
            const { nodes } = nodesOf(frame(image('Pictures/a.png'), place) + p('a'), styled(wrap('run-through')));
            return nodes[0]?.attrs;
        };
        expect(paged(1)).toMatchObject({ layout: 'front', offsetX: 192 - MARGIN, offsetY: 288 - MARGIN });
        expect(paged(3)).toMatchObject({ layout: 'block' });
    });
});

describe('captions', () => {
    const boxed = (content: string, attributes = '') =>
        frame(`<draw:text-box>${content}</draw:text-box>`, `svg:width="1in" ${attributes}`);
    const picture = frame(image('Pictures/a.png'), 'text:anchor-type="as-char" svg:width="1in" svg:height="0.5in"');
    const small = '<text:span text:style-name="Small">b</text:span>';

    test.each([
        ['in a frame, beside it', p(boxed(p(`${picture}b`, 'Drawing'))), 'p[<left 96x48 "b">]'],
        ['in a frame, below it', p(boxed(p(picture) + p('b', 'Caption'))), 'p[<left 96x48 "b">]'],
        [
            'in a frame, in small print of two lines',
            p(boxed(p(picture) + p(small).repeat(2))),
            'p[<left 96x48 "b\nb">]',
        ],
        ['none in its frame', p(boxed(p(picture)), 'Middle'), 'p[<center 96x48>]'],
        ['in the next paragraph', p(picture) + p('b', 'Drawing'), 'p[<left 96x48 "b">]'],
        ['in a group', p(`<draw:g>${picture}${boxed(p('b', 'Caption'))}</draw:g>`), 'p[<left 96x48 "b">]'],
        ['in the next paragraph, which is no caption', p(picture) + p('b'), 'p[<left 96x48>] p[b]'],
        ['two in a row', p(picture) + p('b', 'Caption').repeat(2), 'p[<left 96x48 "b">] p[b]'],
        ['one that holds a picture', p(picture) + p(`b${picture}`, 'Caption'), 'p[<left 96x48>] p[b<center 96x48>]'],
        [
            'a picture in the caption of a frame',
            p(boxed(p(picture) + p(`b${picture}`, 'Caption'))),
            'p[textBox[p[<left 96x48>] p[b<center 96x48>]]]',
        ],
        ['after a table', `<table:table/>${p('b', 'Caption')}`, 'p[b]'],
        [
            'one that counts pages, which a caption can’t',
            p(boxed(p(picture) + p('b<text:page-number/>', 'Caption'))),
            'p[textBox[p[<left 96x48>] p[bpageNumber[]]]]',
        ],
        ['text in a frame that is no caption', p(boxed(p(picture) + p('b'))), 'p[textBox[p[<left 96x48>] p[b]]]'],
    ])('%s', (_name, body, shape) => {
        const result = read(body);
        expect(result.shape).toBe(shape);
        expect(result.warnings).toEqual([]);
    });

    test('a frame as wide as the column leaves its picture where its own paragraph puts it', () => {
        const wide = frame(`<draw:text-box>${p(picture, 'Middle')}</draw:text-box>`, 'svg:width="20in"');
        expect([read(p(wide)).shape, read(p(boxed(p(picture, 'Middle')))).shape]).toEqual([
            'p[<center 96x48>]',
            'p[<left 96x48>]',
        ]);
    });

    test.each([
        ['a border on one side', 'fo:border-top="1pt solid #000000"', ''],
        ['a turn', '', 'draw:transform="rotate (0.5)"'],
    ])('a frame around a picture loses %s, and is counted', (_name, properties, attributes) => {
        const { nodes, warnings } = nodesOf(
            p(boxed(p(picture), `draw:style-name="S" ${attributes}`)),
            styled(properties),
        );
        expect(nodes.map(({ type }) => type)).toEqual(['figure']);
        expect(warnings).toEqual([{ code: 'text-simplified', count: 1 }]);
    });

    test('a painted frame around a picture is a box', () => {
        const { shape } = read(p(boxed(p(picture), 'draw:style-name="S"')), {
            automatic: AUTOMATIC + styled('fo:border="1pt solid #ff0000"'),
        });
        expect(shape).toBe('p[textBox[p[<left 96x48>]]]');
    });
});

describe('text boxes', () => {
    const FRAME = `<draw:text-box fo:min-height="1in">${p('b')}</draw:text-box>`;
    const OFFICE_RECTANGLE = 'M 0 0 L 21600 0 21600 21600 0 21600 Z N';
    const custom = (type: string) => `${p('b')}<draw:enhanced-geometry draw:type="${type}"/>`;
    const looks = ({ attrs = {} }: JSONContent) => {
        const { width, height, fill, outline, paddingX, paddingY, verticalAlign, rounded } = attrs;
        return set({ width, height, fill, outline, paddingX, paddingY, verticalAlign, rounded: rounded || null });
    };

    test.each<[string, string, string, Record<string, unknown>, boolean]>([
        [
            'a frame, whose border and fill are its own',
            FRAME,
            'fo:border="1.5pt dashed #ff0000" fo:background-color="#00ff00" fo:padding="3pt" draw:textarea-vertical-align="middle"',
            {
                height: 96,
                fill: '#00ff00',
                outline: '2px dashed #ff0000',
                paddingX: 4,
                paddingY: 4,
                verticalAlign: 'middle',
            },
            false,
        ],
        [
            'a frame of no border, padding or height',
            FRAME.replace('1in', '0pt'),
            'fo:border="none" draw:fill="none"',
            { paddingX: 0, paddingY: 0 },
            false,
        ],
        [
            'a frame whose sides differ',
            FRAME,
            'fo:border-top="1pt solid #ff0000" fo:padding="0.1in 0.1in"',
            { height: 96, paddingX: 0, paddingY: 0 },
            true,
        ],
        [
            'a rounded shape',
            custom('round-rectangle'),
            'draw:fill="solid" draw:fill-color="#00ff00" svg:stroke-color="#ff0000" svg:stroke-width="1.5pt"',
            { height: 48, fill: '#00ff00', outline: '2px solid #ff0000', rounded: true },
            false,
        ],
        [
            'a shape that grows with its text',
            custom('ooxml-rect'),
            'draw:stroke="none" draw:auto-grow-height="true"',
            {},
            false,
        ],
        [
            'a rectangle Word names no preset of',
            custom(`non-primitive" svg:viewBox="0 0 21600 21600" draw:enhanced-path="${OFFICE_RECTANGLE}`),
            'draw:stroke="none"',
            { height: 48 },
            false,
        ],
        ['a star', custom('star5'), 'draw:stroke="none"', { height: 48 }, true],
        [
            'a shape whose text is turned by an angle of its own',
            custom('ooxml-rect" draw:text-rotate-angle="-270'),
            'draw:stroke="none"',
            { height: 48 },
            true,
        ],
    ])('%s', (_name, content, properties, expected, simplified) => {
        const element = content.includes('enhanced') ? 'custom-shape' : 'frame';
        const attributes = 'draw:style-name="S" svg:width="2in" svg:height="0.5in"';
        const body = p(`a<draw:${element} ${attributes}>${content}</draw:${element}>`);
        const { nodes, warnings } = nodesOf(body, styled(properties));
        expect(nodes.map(looks)).toEqual([{ width: 192, ...expected }]);
        expect(warnings).toEqual(simplified ? [{ code: 'text-simplified', count: 1 }] : []);
    });

    // Word's odt states the fill of its shapes for every drawing of the file.
    test('a frame takes its background over the fill all drawings have', () => {
        const common =
            '<style:default-style style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#4472c4"/></style:default-style>';
        const fillOf = (properties: string) => {
            const body = p(`${frame(FRAME, 'draw:style-name="S"')}`);
            const { doc } = readParts({ body, common, automatic: styled(properties) });
            return doc.firstChild?.firstChild?.attrs['fill'];
        };
        expect(fillOf('fo:background-color="#ffffff"')).toBe('#ffffff');
        expect(fillOf('fo:background-color="transparent"')).toBe(null);
        expect(fillOf('fo:background-color="transparent" draw:fill="solid" draw:fill-color="#00ff00"')).toBe('#00ff00');
    });

    test.each([
        ['turned', 'draw:transform="rotate (0.5)"', '', FRAME],
        ['with its text turned', '', 'style:writing-mode="tb-rl"', FRAME],
        ["with its text turned in LibreOffice's own way", '', 'loext:writing-mode="bt-lr"', FRAME],
        [
            'that hands its text on',
            '',
            '',
            FRAME.replace('<draw:text-box', '<draw:text-box draw:chain-next-name="next"'),
        ],
    ])('one %s is a plain box, and is counted', (_name, attributes, properties, content) => {
        const body = p(frame(content, `svg:width="1in" svg:height="1in" draw:style-name="S" ${attributes}`));
        const { nodes, warnings } = nodesOf(body, styled(properties));
        expect(nodes.length).toBe(1);
        expect(warnings).toEqual([{ code: 'text-simplified', count: 1 }]);
    });

    test('one in another is its text, and the ones of a group follow its line', () => {
        const nested = p(frame(`<draw:text-box>${p(`a${frame(FRAME)}`)}</draw:text-box>`));
        const result = read(nested);
        expect(result.shape).toBe('p[textBox[p[a] p[b]]]');
        expect(result.warnings).toEqual([{ code: 'text-simplified', count: 1 }]);
        expect(shapeOfParts({ body: p(`x<draw:g>${frame(FRAME)}${frame(FRAME)}</draw:g>`) })).toBe('p[x] p[b] p[b]');
    });

    test('a table in a shape is its text, and is counted', () => {
        const cell = (text: string) => `<loext:table-cell>${p(text)}</loext:table-cell>`;
        const table = `<loext:table><loext:table-column table:number-columns-repeated="2"/><loext:table-row>${cell('b')}${cell('c')}</loext:table-row><loext:table-row><loext:table-cell table:number-columns-spanned="2">${p('d')}</loext:table-cell><loext:covered-table-cell/></loext:table-row></loext:table>`;
        const result = read(p(`<draw:custom-shape>${p('a')}${table}${p('e')}</draw:custom-shape>`));
        expect(result.shape).toBe('p[textBox[p[a] p[b] p[c] p[d] p[e]]]');
        expect(result.warnings).toEqual([{ code: 'text-simplified', count: 1 }]);
    });

    test('its text is light on a dark fill of the box, not of what is around it', () => {
        const body = p(frame(FRAME, 'draw:style-name="S"'));
        const { nodes } = nodesOf(body, styled('draw:fill="solid" draw:fill-color="#000000"'));
        expect(JSON.stringify(nodes[0]?.content)).toContain('"color":"#ffffff"');
    });
});

describe('a picture left out leaves a line and is counted', () => {
    test.each([
        ['outside the file', 'http://example.com/a.png', 'p[a] p[Picture not imported/Alt]'],
        ['on the server', '/etc/hosts.png', 'p[a] p[Picture not imported/Alt]'],
        ['next to the file', '../a.png', 'p[a] p[Picture not imported/Alt]'],
        ['missing from the file', 'Pictures/gone.png', 'p[a] p[Picture not imported]'],
        ['of a type Eigen has no name for', 'content.xml', 'p[a] p[Picture not imported]'],
    ])('%s', (_name, href, shape) => {
        const result = read(p(`a${frame(`${image(href)}<svg:desc>Alt</svg:desc>`)}`));
        expect(result.shape).toBe(shape);
        expect(result.media).toEqual([]);
        expect(result.warnings).toEqual([{ code: 'images-dropped', count: 1 }]);
    });
});

describe('other drawings', () => {
    test('an object the file does not hold is left out, with the picture of it', () => {
        const object = `<draw:object xlink:href="./Object 1"/>${image('Pictures/a.png')}`;
        const { shape, warnings } = read(p(`a${frame(object)}`));
        expect(shape).toBe('p[a]');
        expect(warnings).toEqual([{ code: 'objects-dropped', count: 1 }]);
    });

    test.each([
        ['one that states no paint', '<draw:line/>', '', 1],
        ['one with a line alone', '<draw:rect draw:style-name="S"/>', 'draw:fill="none"', 1],
        ['one filled with a picture', '<draw:rect draw:style-name="S"/>', 'draw:fill="bitmap" draw:stroke="none"', 1],
        ['one that shows nothing', '<draw:rect draw:style-name="S"/>', 'draw:fill="none" draw:stroke="none"', 0],
    ])('a shape without text leaves nothing, and is counted where it shows: %s', (_name, shape, paint, count) => {
        const result = read(p(`a${shape}`), { automatic: AUTOMATIC + styled(paint) });
        expect(result.shape).toBe('p[a]');
        expect(result.warnings).toEqual(count ? [{ code: 'shapes-dropped', count }] : []);
    });

    test('an empty box in a group is counted where its border shows', () => {
        const empty = `<draw:frame draw:style-name="S"><draw:text-box>${p('')}</draw:text-box></draw:frame>`;
        const automatic = AUTOMATIC + styled('fo:border="1pt solid #ff0000"');
        expect(read(p(`a<draw:g>${empty}${empty}</draw:g>`), { automatic }).warnings).toEqual([
            { code: 'shapes-dropped', count: 2 },
        ]);
    });
});

describe('charts', () => {
    const object = '<draw:object xlink:href="./Object 1"/><draw:image xlink:href="./ObjectReplacements/Object 1"/>';
    const chartParts = (content = chartContent()): OdtParts => ({
        manifest: chartEntry(),
        files: [chartFile(content)],
    });
    const chartsOf = (body: string, parts = chartParts()) => {
        const { doc } = readParts({ body, automatic: AUTOMATIC, ...parts });
        const charts: Record<string, unknown>[] = [];
        doc.descendants((node) => {
            if (node.type.name === 'chart') charts.push(node.attrs);
        });
        return charts;
    };

    test('stand where they stood, with the numbers they keep and the place of their paragraph', () => {
        const { shape, warnings } = read(p(`a${frame(object)}b`) + p(frame(object), 'Middle'), chartParts());
        expect(shape).toBe('p[achart[]b] p[chart[]]');
        expect(warnings).toEqual([]);
        const [inLine, alone] = chartsOf(p(`a${frame(object)}b`) + p(frame(object)));
        expect(inLine).toMatchObject({ width: 96, height: 48 });
        expect(readChartSpec(inLine).spec?.data).toMatchObject({ categories: ['a', 'b'] });
        expect(alone['alignment']).toBe('left');
    });

    test.each([
        ['wider than the text', 'svg:width="1000in" svg:height="500in"', 0.5],
        ['taller than any chart', 'svg:width="10in" svg:height="1000in"', 100],
        ['of no known size', '', CHART_DEFAULT_SIZE.height / CHART_DEFAULT_SIZE.width],
    ])('one %s keeps its shape and fits', (_name, size, ratio) => {
        const [{ width, height }] = chartsOf(p(frame(object, size)));
        expect(Number(width)).toBeLessThanOrEqual(CHART_DEFAULT_SIZE.width * 2);
        expect(Number(height)).toBeLessThanOrEqual(CHART_MAX_SIDE);
        expect(Number(height) / Number(width) / ratio).toBeCloseTo(1, 1);
    });

    test.each<[string, OdtParts, string]>([
        [
            'of a kind Eigen has none of',
            chartParts(chartContent({ kind: 'chart:radar', title: 'Skills' })),
            'Radar chart not imported/Skills',
        ],
        ['that is damaged', chartParts('<office:document-content'), 'Chart not imported'],
        ['that is missing', { manifest: chartEntry(), files: [] }, 'Chart not imported'],
    ])('one %s leaves a line that says so', (_name, parts, line) => {
        const { shape, warnings } = read(p(`a${frame(object)}b`), parts);
        expect(shape).toBe(`p[ab] p[${line}]`);
        expect(warnings).toEqual([{ code: 'charts-dropped', count: 1 }]);
    });

    test('an object the manifest calls no chart is another program’s', () => {
        const { shape, warnings } = read(p(`a${frame(object)}`), { files: [chartFile(chartContent())] });
        expect(shape).toBe('p[a]');
        expect(warnings).toEqual([{ code: 'objects-dropped', count: 1 }]);
    });

    test('one object in many frames is a chart in each, and more copies than a doc holds refuse it', () => {
        const labels = Array.from({ length: 250 }, () => row(cell('a'.repeat(200)))).join('');
        const parts = chartParts(chartContent({ plot: series(), table: chartTable(row(cell('')) + labels) }));
        const { doc, warnings } = readParts({ body: p(frame(object)).repeat(100), ...parts });
        expect(JSON.stringify(doc.toJSON()).split('"type":"chart"').length - 1).toBe(100);
        expect(warnings).toEqual([]);
        expect(() => readParts({ body: p(frame(object)).repeat(600), ...parts })).toThrow('too large');
    });
});

describe('equations', () => {
    const X = '<mi>x</mi>';
    const math = (content: string, attributes = '') =>
        `<math xmlns="http://www.w3.org/1998/Math/MathML"${attributes}>${content}</math>`;
    const formula = frame('<draw:object xlink:href="./Object 1"/>');
    const partsOf = (content: string): OdtParts => ({
        manifest: chartEntry('Object 1/', 'formula'),
        files: [chartFile(content)],
    });
    // Each paragraph's inline nodes: its text, and an equation as its MathML, in brackets where it is displayed.
    const shown = (body: string, content = math(X)) => {
        const { doc, warnings } = readParts({ body, automatic: AUTOMATIC, ...partsOf(content) });
        const json: JSONContent = doc.toJSON();
        const lines = (json.content ?? []).map(({ content = [] }) =>
            content.map(({ text, attrs }) => {
                const mathml = String(attrs?.['mathml']).replace(/<math[^>]*>|<\/math>/g, '');
                return text ?? (attrs?.['display'] ? `[${mathml}]` : mathml);
            }),
        );
        return { lines, attrs: json.content?.[0]?.attrs, warnings };
    };

    test.each([
        ['a prefix of its own', '<m:math xmlns:m="http://www.w3.org/1998/Math/MathML"><m:mi>x</m:mi></m:math>'],
        [
            "LibreOffice's own notation beside it",
            math(`<semantics>${X}<annotation encoding="StarMath 5.0">x</annotation></semantics>`),
        ],
    ])('one stands in its line: %s', (_name, content) => {
        expect(shown(p(`a ${formula} b`), content)).toMatchObject({ lines: [['a ', X, ' b']], warnings: [] });
    });

    test('one called displayed is so where it is alone in its paragraph, which centers it', () => {
        const displayed = math(X, ' display="block"');
        expect(shown(p(` ${formula}`, 'Middle'), displayed)).toMatchObject({
            lines: [[`[${X}]`]],
            attrs: { textAlign: null },
        });
        expect(shown(p(`a ${formula}`), displayed).lines).toEqual([['a ', X]]);
        expect(shown(p(formula + formula), displayed).lines).toEqual([[X, X]]);
        expect(shown(p(formula, 'Middle'))).toMatchObject({ lines: [[X]], attrs: { textAlign: 'center' } });
    });

    test('one of more parts than an equation holds is its text', () => {
        const content = math(
            `<semantics><mrow>${'<mi>xy</mi> '.repeat(2001)}</mrow><annotation>gone</annotation></semantics>`,
        );
        const { lines, warnings } = shown(p(`a ${formula} b`), content);
        expect([lines, warnings]).toEqual([[[`a ${'xy '.repeat(2001)}b`]], []]);
    });

    test.each([
        ['that is damaged', '<math'],
        ['that holds something else', chartContent()],
        ['nested past what an equation holds, without text', math('<mrow>'.repeat(40) + '</mrow>'.repeat(40))],
    ])('one %s is left out and counted', (_name, content) => {
        const { lines, warnings } = shown(p(`a${formula}b`), content);
        expect([lines, warnings]).toEqual([[['ab']], [{ code: 'objects-dropped', count: 1 }]]);
    });

    test.each([
        ['a large one', math(X.repeat(3000)), 1500],
        ['one with a long attribute', math(`<mi mathcolor="${'A'.repeat(100_000)}">x</mi>`), 1500],
        ['one of parts nobody shows', math(`<mrow>${'<none/>'.repeat(100_000)}</mrow>`), 1500],
    ])('%s in many frames refuses the file before each is read', (_name, content, frames) => {
        const body = p(formula.repeat(100)).repeat(frames / 100);
        expect(() => readParts({ body, ...partsOf(content) })).toThrow('too large');
    });
});
