import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts } from '@workspace/lib/charts';
import type { BackgroundFill } from '@workspace/lib/types/background';
import type { NewVectorElement } from '@workspace/lib/vector';
import { serializeFill, solidFill } from '@workspace/lib/vector';
import type { XmlElement } from '../../../../lib/core/xml';
import { parseXml, xmlElements } from '../../../../lib/core/xml';
import { openZip } from '../../../../lib/core/zip';
import { toTransferableBuffer } from '../../../../lib/document/transform/protocol';
import type { PackageMedia } from '../../../../lib/export/export-image';
import type { OdfName } from '../../../../lib/odf/odf';
import { odfAttr, odfName } from '../../../../lib/odf/odf';
import { fileSample } from '../../../fixtures/odf-charts';
import { writtenDeck } from '../../../fixtures/odp';
import { PIXEL_PNG } from '../../../fixtures/pptx';
import { present } from '../../../wait-test-helpers';

// What an .odp says to the programs that open it. That Eigen reads its own file back is the round trip test's.

const AT = { x: 100, y: 100, width: 400, height: 200, angle: 0 };
const PIXEL = toTransferableBuffer(PIXEL_PNG);
const SVG = toTransferableBuffer(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'));

const parsed = (part: Uint8Array | undefined) => present(parseXml(present(part, 'the part')), 'its root');

function written(elements: NewVectorElement[], media: PackageMedia[] = [], background?: BackgroundFill) {
    const { odp, lost } = writtenDeck([elements], media, undefined, [{ background }]);
    const zip = openZip(Buffer.from(odp));
    const content = parsed(zip.read('content.xml'));
    return { zip, content, losses: lost.map((loss) => ('count' in loss ? `${loss.code} ${loss.count}` : loss.code)) };
}

const all = (root: XmlElement, name: string): XmlElement[] =>
    xmlElements(root).flatMap((child) => [...(odfName(child) === name ? [child] : []), ...all(child, name)]);
const only = (root: XmlElement, name: string) => {
    const [found, ...more] = all(root, name);
    expect(more.length).toBe(0);
    return present(found, name);
};
const shapesOf = (content: XmlElement) => xmlElements(only(content, 'draw:page')).map((shape) => odfName(shape));

// A property of the style a shape names.
function styled(content: XmlElement, shape: XmlElement, property: OdfName): string | undefined {
    const named = odfAttr(shape, 'draw:style-name') ?? odfAttr(shape, 'presentation:style-name');
    const style = all(content, 'style:style').find((style) => odfAttr(style, 'style:name') === named);
    return odfAttr(only(present(style, 'the style'), 'style:graphic-properties'), property);
}

test('the file says what it is before anything is unpacked, and names every part it holds', () => {
    const media = [{ name: 'a.png', contentType: 'image/png', data: PIXEL, width: 1, height: 1 }];
    const { zip } = written([{ ...AT, type: 'image', mediaName: 'a.png' }], media);
    expect(zip.names()[0]).toBe('mimetype');
    const manifest = parsed(zip.read('META-INF/manifest.xml'));
    const listed = xmlElements(manifest).map((entry) => odfAttr(entry, 'manifest:full-path'));
    expect(listed).toEqual(['/', ...zip.names().filter((name) => name !== 'mimetype' && !name.startsWith('META-INF'))]);
    expect(listed).toContain('Pictures/image1.png');
});

test('a deck with no slides is refused', () => {
    expect(() => writtenDeck([])).toThrow('The deck is empty');
});

test('two decks of the same slides are the same file', () => {
    const deck = () => writtenDeck([[{ ...AT, type: 'ellipse', html: '<p>Hi</p>' }]]).odp;
    expect(Buffer.from(deck()).equals(Buffer.from(deck()))).toBe(true);
});

// PowerPoint draws no background a slide states itself.
test('a slide has its background from its master page, one for each background of the deck', () => {
    const [blue, shout] = ['#22446f', '#22446f'.toUpperCase()].map((color) => ({ type: 'solid', color }) as const);
    const zip = openZip(
        Buffer.from(
            writtenDeck([[], [], [], []], [], undefined, [{ background: blue }, {}, { background: shout }]).odp,
        ),
    );
    const [content, styles] = ['content.xml', 'styles.xml'].map((part) => parsed(zip.read(part)));
    const fillOf = (root: XmlElement, page: XmlElement) => {
        const name = odfAttr(page, 'draw:style-name');
        const style = present(
            all(root, 'style:style').find((style) => odfAttr(style, 'style:name') === name),
            'the style',
        );
        return odfAttr(only(style, 'style:drawing-page-properties'), 'draw:fill-color');
    };
    const pages = all(content, 'draw:page');
    expect(pages.map((page) => fillOf(content, page))).toEqual([undefined, undefined, undefined, undefined]);
    const masters = new Map(
        all(styles, 'style:master-page').map((master) => [odfAttr(master, 'style:name'), fillOf(styles, master)]),
    );
    expect(masters.size).toBe(2);
    expect(pages.map((page) => masters.get(odfAttr(page, 'draw:master-page-name')))).toEqual([
        '#22446f',
        '#ffffff',
        '#22446f',
        '#ffffff',
    ]);
});

// Google Slides draws no gradient behind a slide, and PowerPoint none but its master's.
test('a gradient behind a slide is its own, over the color halfway on its master', () => {
    const background = { type: 'gradient', from: '#000000', to: '#ffffff', angle: 180 } as const;
    const zip = openZip(Buffer.from(writtenDeck([[]], [], undefined, [{ background }]).odp));
    const [own, master] = ['content.xml', 'styles.xml'].map((part) =>
        only(parsed(zip.read(part)), 'style:drawing-page-properties'),
    );
    expect(odfAttr(own, 'draw:fill')).toBe('gradient');
    expect([odfAttr(master, 'draw:fill'), odfAttr(master, 'draw:fill-color')]).toEqual(['solid', '#636363']);
});

// LibreOffice leaves a gradient where it is on the slide when its shape turns, and ours turns with it.
test('the gradient of a turned shape is at the angle the slide shows', () => {
    const fill = serializeFill({ type: 'gradient', from: '#ff0000', to: '#0000ff00', angle: 90, style: 'solid' });
    const shapes = [0, 30, 270].map((angle) => ({ ...AT, type: 'ellipse', angle, fill }) as const);
    const styles = parsed(written(shapes).zip.read('styles.xml'));
    for (const definition of ['draw:gradient', 'draw:opacity'])
        expect(all(styles, definition).map((ramp) => odfAttr(ramp, 'draw:angle'))).toEqual([
            '90deg',
            '60deg',
            '180deg',
        ]);
});

// PowerPoint takes the size of a picture that repeats alone, and only as a length. The slide is 960 by 540 pt.
test.each([
    ['one of the same shape is stretched', 'cover', { width: 320, height: 180 }, ['stretch', undefined, undefined]],
    ['a wide one that fills it', 'cover', { width: 900, height: 300 }, ['repeat', '1620pt', '540pt']],
    ['a wide one that fits in it', 'contain', { width: 900, height: 300 }, ['no-repeat', '960pt', '320pt']],
] as const)('a picture behind a slide: %s', (_name, fit, size, placed) => {
    const media = [{ name: 'a.png', contentType: 'image/png', data: PIXEL, ...size }];
    const { odp } = writtenDeck([[]], media, undefined, [{ background: { type: 'image', mediaName: 'a.png', fit } }]);
    const styles = parsed(openZip(Buffer.from(odp)).read('styles.xml'));
    const page = only(styles, 'style:drawing-page-properties');
    const names = ['style:repeat', 'draw:fill-image-width', 'draw:fill-image-height'] as const;
    expect(names.map((name) => odfAttr(page, name))).toEqual([...placed]);
});

// The notes page is 540 pt wide, and its text 432.
test.each([
    [595.28, 841.89, ['595.28pt', '841.89pt', 'portrait'], ['184.09pt', '90pt', '171.819pt', '243pt']],
    [1152, 288, ['1152pt', '288pt', 'landscape'], ['54pt', '90pt', '432pt', '108pt']],
])(
    'a %s by %s pt deck writes its own page, its picture held to the notes page',
    (slideWidth, slideHeight, page, box) => {
        const { odp } = writtenDeck([[]], [], { slideWidth, slideHeight }, [{ notes: '<p>Say</p>' }]);
        const zip = openZip(Buffer.from(odp));
        const layout = only(parsed(zip.read('styles.xml')), 'style:page-layout-properties');
        const sides = ['fo:page-width', 'fo:page-height', 'style:print-orientation'] as const;
        expect(sides.map((name) => odfAttr(layout, name))).toEqual(page);
        const picture = only(parsed(zip.read('content.xml')), 'draw:page-thumbnail');
        const placed = ['svg:x', 'svg:y', 'svg:width', 'svg:height'] as const;
        expect(placed.map((name) => odfAttr(picture, name))).toEqual(box);
    },
);

test('a slide with speaker notes has a page of them in it, with its picture and the text', () => {
    const { odp, lost } = writtenDeck([[], [], []], [], { slideWidth: 720 }, [
        {},
        { notes: '<p>Say <strong>hi</strong></p><ul><li><p>one</p></li></ul>' },
    ]);
    const content = parsed(openZip(Buffer.from(odp)).read('content.xml'));
    expect(all(content, 'draw:page').map((page) => all(page, 'presentation:notes').length)).toEqual([0, 1, 0]);
    const notes = only(content, 'presentation:notes');
    const picture = only(notes, 'draw:page-thumbnail');
    expect([odfAttr(picture, 'draw:page-number'), odfAttr(picture, 'svg:width')]).toEqual(['2', '432pt']);
    const frame = only(notes, 'draw:frame');
    expect(odfAttr(frame, 'presentation:class')).toBe('notes');
    // Google Slides shows no notes in a graphic style.
    const style = all(content, 'style:style').find((style) => odfAttr(style, 'style:family') === 'presentation');
    expect(odfAttr(frame, 'presentation:style-name')).toBe(odfAttr(present(style, 'the style'), 'style:name'));
    // LibreOffice gives a frame that says nothing a fill and a line.
    expect([styled(content, frame, 'draw:fill'), styled(content, frame, 'draw:stroke')]).toEqual(['none', 'none']);
    expect(all(frame, 'text:list').length).toBe(1);
    const sizes = all(content, 'style:style')
        .filter((style) => odfAttr(style, 'style:family') === 'text')
        .map((style) => odfAttr(only(style, 'style:text-properties'), 'fo:font-size'));
    expect(new Set(sizes)).toEqual(new Set(['12pt']));
    expect(lost).toEqual([]);
});

describe('a shape', () => {
    test.each<[NewVectorElement, string]>([
        [{ type: 'rectangle', corners: 'straight' }, 'rectangle'],
        [{ type: 'rectangle', corners: 'curved' }, 'round-rectangle'],
        [{ type: 'ellipse' }, 'ellipse'],
        [{ type: 'diamond', corners: 'straight' }, 'diamond'],
        [{ type: 'pie', startAngle: 0, sweepAngle: 90 }, 'ooxml-pie'],
        [{ type: 'pie', startAngle: 0, sweepAngle: 360 }, 'ellipse'],
        // A name LibreOffice knows with a path of ours would be drawn wrong.
        [{ type: 'diamond', corners: 'curved' }, 'non-primitive'],
        [{ type: 'path', path: 'M 0 0 L 1 1 L 0 1 Z', closed: true }, 'non-primitive'],
    ])('%o is known as %s', (kind, type) => {
        const { content } = written([{ ...AT, ...kind }]);
        expect(odfAttr(only(content, 'draw:enhanced-geometry'), 'draw:type')).toBe(type);
    });

    // Google Slides leaves out a shape with one of the arc commands in its path.
    test.each<[string, NewVectorElement]>([
        ['a diamond with curved corners', { type: 'diamond', corners: 'curved' }],
        ['one that is a circle', { type: 'diamond', corners: 'round', width: 200 }],
        ['a painted text box', { type: 'rectangle', autoFit: true, corners: 'curved', fill: solidFill('#ff0000') }],
    ])('%s is a path of lines and curves', (_name, kind) => {
        const { content } = written([{ ...AT, html: '<p>Hi</p>', ...kind }]);
        const path = odfAttr(only(content, 'draw:enhanced-geometry'), 'draw:enhanced-path') ?? '';
        expect(path.replace(/[^A-Z]/g, '')).toMatch(/^M(?:L?C+)+ZN$/);
    });

    test('with text keeps its size, where a text box grows with its words unless it is painted', () => {
        const text = { ...AT, html: '<p>Hi</p>', type: 'rectangle' } as const;
        const box = { ...text, autoFit: true, corners: 'straight' } as const;
        const { content } = written([
            text,
            box,
            { ...box, fill: solidFill('#ff0000') },
            { ...box, strokeColor: '#ff0000' },
        ]);
        expect(shapesOf(content)).toEqual(['draw:custom-shape', 'draw:frame', 'draw:frame', 'draw:frame']);
        expect(
            xmlElements(only(content, 'draw:page')).map((shape) => styled(content, shape, 'draw:auto-grow-height')),
        ).toEqual(['false', 'true', 'false', 'false']);
    });

    test('a slice too thin to see draws nothing but its text', () => {
        const thin = { ...AT, type: 'pie', startAngle: 0, sweepAngle: 0.000001, fill: solidFill('#ff0000') } as const;
        expect(shapesOf(written([thin]).content)).toEqual([]);
        const { content } = written([{ ...thin, html: '<p>Hi</p>' }]);
        const shape = only(content, 'draw:custom-shape');
        expect([styled(content, shape, 'draw:fill'), styled(content, shape, 'draw:stroke')]).toEqual(['none', 'none']);
    });
});

// ONLYOFFICE throws a draw:path off the slide, and LibreOffice one that is flat.
test.each<[string, Partial<NewVectorElement>]>([
    ['an elbow', { points: '[[0,0],[200,0],[200,200],[400,200]]', elbow: true, roundness: 'sharp' }],
    ['a curve', { points: '[[0,0],[200,200],[400,0]]', roundness: 'round' }],
    ['a flat line of three points', { points: '[[0,0],[200,0],[400,0]]', height: 0, roundness: 'sharp' }],
])('%s is a shape with an open path', (_name, line) => {
    const { content } = written([{ ...AT, ...line, type: 'arrow', endArrowhead: 'triangle' }]);
    const shape = only(content, 'draw:custom-shape');
    expect(shapesOf(content)).toEqual(['draw:custom-shape']);
    const path = odfAttr(only(shape, 'draw:enhanced-geometry'), 'draw:enhanced-path');
    expect(path).toMatch(/^F M [^Z]* N$/);
    expect(styled(content, shape, 'draw:fill')).toBe('none');
    expect(styled(content, shape, 'draw:marker-end')).toBe('msArrowEnd_20_9');
});

test('an arrow with a label is its line, a mask in the color of the slide and the words', () => {
    const arrow = { ...AT, type: 'arrow', points: '[[0,0],[400,200]]', text: 'to', endArrowhead: 'bar' } as const;
    // A bar is a line of its own, and a slide without a color gives none to mask with.
    expect(shapesOf(written([arrow]).content)).toEqual(['draw:line', 'draw:line', 'draw:frame']);
    const { content } = written([arrow], [], { type: 'solid', color: '#22446f' });
    expect(shapesOf(content)).toEqual(['draw:line', 'draw:line', 'draw:custom-shape', 'draw:frame']);
    expect(styled(content, only(content, 'draw:custom-shape'), 'draw:fill-color')).toBe('#22446f');
});

describe('text', () => {
    test('a link is inside its span, since LibreOffice loses the words of a span inside a link', () => {
        const html = '<p><a href="https://eigen.test/?a=1&amp;b=2">here</a></p>';
        const { content } = written([{ ...AT, type: 'rectangle', html }]);
        const spans = all(content, 'text:span').filter((span) => all(span, 'text:a').length > 0);
        expect(spans.length).toBe(1);
        expect(odfAttr(only(present(spans[0], 'the span'), 'text:a'), 'xlink:href')).toBe(
            'https://eigen.test/?a=1&b=2',
        );
        expect(all(content, 'text:a').every((link) => all(link, 'text:span').length === 0)).toBe(true);
    });

    test('a line break in a link stands beside it, since LibreOffice loses one inside', () => {
        const html = '<p><a href="https://eigen.test/">one<br>two</a></p>';
        const { content } = written([{ ...AT, type: 'rectangle', html }]);
        expect(all(content, 'text:a').map((link) => all(link, 'text:line-break').length)).toEqual([0, 0]);
        expect(all(content, 'text:line-break').length).toBe(1);
    });

    test('a list that goes on past another is one list, each level inside an item of the last', () => {
        const html = '<ul><li><p>a</p><ul><li><p>b</p></li></ul></li><li><p>c</p></li></ul><p>d</p>';
        const { content } = written([{ ...AT, type: 'rectangle', html }]);
        const box = only(content, 'draw:custom-shape');
        const [outer, inner] = all(box, 'text:list');
        expect(all(box, 'text:list').length).toBe(2);
        expect(xmlElements(outer).map((item) => xmlElements(item).map((child) => child.local))).toEqual([
            ['p', 'list'],
            ['p'],
        ]);
        expect(xmlElements(inner).length).toBe(1);
        expect(xmlElements(box).map((child) => child.local)).toEqual(['list', 'p', 'enhanced-geometry']);
    });

    // LibreOffice adds the level's lengths to the paragraph's own and PowerPoint reads the paragraph's alone, so the first
    // line hangs by a parent, which PowerPoint reads and LibreOffice doesn't add.
    test('the text of a list is indented by its paragraph, and its marker hangs by the level and by a parent', () => {
        const html = '<ul><li><p>a</p><ol><li><p>b</p><p>c</p></li></ol></li></ul><p>d</p>';
        const { zip, content } = written([
            { ...AT, type: 'rectangle', fontSize: 40, html },
            { ...AT, type: 'rectangle', fontSize: 40, color: '#ff0000', html: '<ul><li><p>e</p></li></ul>' },
        ]);
        const common = xmlElements(only(parsed(zip.read('styles.xml')), 'office:styles'));
        const parents = common.filter((style) => odfAttr(style, 'style:family') === 'paragraph');
        const indentOf = (style: XmlElement) => odfAttr(only(style, 'style:paragraph-properties'), 'fo:text-indent');
        const paragraphs = all(content, 'text:p').map((paragraph) => {
            const style = present(
                all(content, 'style:style').find(
                    (style) => odfAttr(style, 'style:name') === odfAttr(paragraph, 'text:style-name'),
                ),
                'the style',
            );
            const parent = parents.find(
                (parent) => odfAttr(parent, 'style:name') === odfAttr(style, 'style:parent-style-name'),
            );
            return [
                odfAttr(only(style, 'style:paragraph-properties'), 'fo:margin-left'),
                indentOf(style),
                parent && indentOf(parent),
            ];
        });
        // A px is half a point, and a level is one and a half times the text.
        expect(paragraphs).toEqual([
            ['30pt', undefined, '-15pt'],
            ['60pt', undefined, '-30pt'],
            ['60pt', '0pt', undefined],
            ['0pt', '0pt', undefined],
            ['30pt', undefined, '-15pt'],
        ]);
        // One for each length, whatever else differs.
        expect(parents.length).toBe(2);
        const hangs = all(content, 'text:list-style').map((list) => {
            const [level] = all(list, 'style:list-level-properties');
            return [odfAttr(level, 'text:space-before'), odfAttr(level, 'text:min-label-width')];
        });
        expect(hangs).toEqual([
            ['-15pt', '15pt'],
            ['-30pt', '30pt'],
            ['-15pt', '15pt'],
        ]);
    });

    test('a bullet is a character every font has, in the color and the size of its text', () => {
        const { content } = written([
            { ...AT, type: 'rectangle', color: '#336699', html: '<ul><li><p>a</p></li></ul>' },
        ]);
        const [level] = all(content, 'text:list-level-style-bullet');
        expect(odfAttr(level, 'text:bullet-char')).toBe('•');
        const look = only(level, 'style:text-properties');
        expect([odfAttr(look, 'fo:color'), odfAttr(look, 'fo:font-size'), odfAttr(look, 'fo:font-family')]).toEqual([
            '#336699',
            '100%',
            undefined,
        ]);
    });

    test('what somebody typed never becomes markup', () => {
        const hostile = 'a < b & "c" ]]>\u0001 d';
        const arrow = { ...AT, type: 'arrow', points: '[[0,0],[400,0]]', height: 0, text: hostile } as const;
        const { content } = written([arrow, { ...AT, type: 'ellipse', strokeColor: '"/><x>', color: '"/><x>' }]);
        expect(all(content, 'text:span').map((span) => span.children.join(''))).toEqual(['a < b & "c" ]]> d']);
        expect(all(content, 'x').length).toBe(0);
    });
});

describe('a picture', () => {
    const svg: PackageMedia = {
        name: 'a.svg',
        contentType: 'image/svg+xml',
        data: SVG,
        png: PIXEL,
        width: 10,
        height: 10,
    };

    test('that is a drawing comes with its picture, best first', () => {
        const { content, zip } = written([{ ...AT, type: 'image', mediaName: 'a.svg', corners: 'straight' }], [svg]);
        const frame = only(content, 'draw:frame');
        const links = all(frame, 'draw:image').map((image) => odfAttr(image, 'xlink:href'));
        expect(links).toEqual(['Pictures/image1.svg', 'Pictures/image1.png']);
        expect(zip.names()).toEqual(expect.arrayContaining(links.map(String)));
    });

    test('whose crop has no size to count in is whole, and only one that cuts something is a loss', () => {
        const image = { ...AT, type: 'image', mediaName: 'a.svg', corners: 'straight' } as const;
        const { content, losses } = written(
            [
                { ...image, crop: '0.25 0 0 0' },
                { ...image, objectFit: 'cover' },
                { ...image, width: 100, height: 100 },
            ],
            [svg],
        );
        expect(all(content, 'draw:frame').map((frame) => styled(content, frame, 'fo:clip'))).toEqual([
            undefined,
            undefined,
            undefined,
        ]);
        expect(losses).toEqual(['crops-dropped 2']);
    });

    test('is mirrored across alone, as LibreOffice mirrors no other way', () => {
        const image = { ...AT, type: 'image', mediaName: 'a.svg', corners: 'straight' } as const;
        const flips = [
            { flipH: true, flipV: false },
            { flipH: false, flipV: true },
            { flipH: true, flipV: true },
        ];
        const { content } = written(
            flips.map((flip) => ({ ...image, ...flip })),
            [svg],
        );
        const frames = all(content, 'draw:frame');
        expect(frames.map((frame) => styled(content, frame, 'style:mirror'))).toEqual([
            'horizontal',
            'horizontal',
            undefined,
        ]);
        expect(frames.map((frame) => odfAttr(frame, 'draw:transform') !== undefined)).toEqual([false, true, true]);
    });

    test('that is gone keeps its border', () => {
        const gone = { ...AT, type: 'image', mediaName: 'gone.png', corners: 'straight' } as const;
        const { content, losses } = written([gone, { ...gone, strokeColor: '#ff0000' }, { ...gone, mediaName: '' }]);
        expect(shapesOf(content)).toEqual(['draw:custom-shape']);
        expect(losses).toEqual(['images-dropped 2']);
    });
});

test('a chart stands upright and opaque in a frame that draws nothing itself, and says so once', () => {
    const chart = { ...AT, type: 'chart', ...newChartSpecParts(fileSample('pie')), ...FLAT_CHART_LOOK } as const;
    const { zip, content, losses } = written([chart, { ...chart, angle: 30, opacity: 50 }]);
    const frames = all(content, 'draw:frame');
    expect(frames.map((frame) => odfAttr(frame, 'draw:transform'))).toEqual([undefined, undefined]);
    expect(frames.map((frame) => styled(content, frame, 'draw:stroke'))).toEqual(['none', 'none']);
    expect(zip.names().filter((name) => /^Object.*content.xml$/.test(name))).toEqual([
        'Object 1/content.xml',
        'Object 2/content.xml',
    ]);
    expect(losses).toEqual(['charts-simplified 1']);
});

test('what a drawing holds simpler or not at all is counted, once for each element', () => {
    const media: PackageMedia = { name: 'a.png', contentType: 'image/png', data: PIXEL, width: 1, height: 1 };
    const { losses } = written(
        [
            { ...AT, type: 'image', mediaName: 'a.png', corners: 'curved' },
            { ...AT, type: 'rectangle', html: '<blockquote><p>a</p><p>b</p></blockquote>' },
            { ...AT, type: 'chart', specData: '{' },
        ],
        [media],
    );
    expect(losses).toEqual(['shapes-simplified 1', 'text-simplified 1', 'charts-dropped 1']);
});
