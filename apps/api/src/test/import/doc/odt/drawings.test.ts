import { describe, expect, test } from 'bun:test';
import { markedJpeg } from '../../../fixtures/marked-jpeg';
import type { OdtParts } from '../../../fixtures/odf';
import { readParts, shapeOf } from '../../../fixtures/odf';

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
    '<style:style style:name="Cut" style:family="graphic"><style:graphic-properties fo:clip="rect(0cm, 1cm, 0cm, 0cm)"/></style:style>',
    '<style:style style:name="Whole" style:family="graphic"><style:graphic-properties fo:clip="rect(0cm, 0cm, 0cm, 0cm)"/></style:style>',
].join('');
const image = (href: string) => `<draw:image xlink:href="${href}"/>`;
const frame = (content: string, attributes = 'svg:width="1in" svg:height="0.5in"') =>
    `<draw:frame ${attributes}>${content}</draw:frame>`;
const p = (content: string, style = '') => `<text:p text:style-name="${style}">${content}</text:p>`;

function read(body: string, parts: OdtParts = {}) {
    const { doc, media, warnings } = readParts({ body, automatic: AUTOMATIC, files, ...parts });
    return { shape: shapeOf(doc.toJSON()), media, warnings };
}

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
        ['uncropped', p(frame(image('Pictures/a.png'), 'svg:width="1in" draw:style-name="Whole"')), 'p[<left 96x?>]'],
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

    test('a crop is counted, as the whole picture shows', () => {
        const { warnings } = read(p(frame(image('Pictures/a.png'), 'svg:width="1in" draw:style-name="Cut"')));
        expect(warnings).toEqual([{ code: 'crops-dropped', count: 1 }]);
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
    test.each([
        [
            'a text box gives its paragraphs',
            p(`a${frame(`<draw:text-box>${p('b')}${p('c')}</draw:text-box>`)}`),
            'p[a] p[b] p[c]',
            'text-simplified',
        ],
        [
            'a paragraph that only held one goes',
            p(frame(`<draw:text-box>${p('b')}</draw:text-box>`)),
            'p[b]',
            'text-simplified',
        ],
        [
            'a shape gives its text',
            p(`a<draw:custom-shape>${p('b')}<draw:enhanced-geometry/></draw:custom-shape>`),
            'p[a] p[b]',
            'text-simplified',
        ],
        [
            'a chart is left out',
            p(`a${frame(`<draw:object xlink:href="./Object 1"/>${image('Pictures/a.png')}`)}`),
            'p[a]',
            'objects-dropped',
        ],
    ] as const)('%s', (_name, body, shape, code) => {
        const result = read(body);
        expect(result.shape).toBe(shape);
        expect(result.warnings).toEqual([{ code, count: 1 }]);
    });

    test('a shape without text leaves nothing and counts nothing', () => {
        const result = read(p('a<draw:line/>'));
        expect(result.shape).toBe('p[a]');
        expect(result.warnings).toEqual([]);
    });
});
