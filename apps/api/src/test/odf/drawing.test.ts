import { describe, expect, test } from 'bun:test';
import type { Arrowhead, StrokeStyle } from '@workspace/lib/vector';
import type { XmlElement } from '../../lib/core/xml';
import { parseXml, xmlElements } from '../../lib/core/xml';
import {
    boxAttributes,
    clipAttribute,
    fillAttributes,
    gradientAttributes,
    mirroredCrop,
    placedBox,
    placedPoint,
    readArrowhead,
    readClip,
    readFill,
    readStroke,
    rectangleCorners,
    strokeAttributes,
    strokeResourcesXml,
} from '../../lib/odf/drawing';
import type { OdfName } from '../../lib/odf/odf';
import { odfAttr } from '../../lib/odf/odf';
import { stylePool } from '../../lib/odf/style-pool';
import { odfStyles } from '../../lib/odf/styles';
import { contentPart, stylesPart } from '../fixtures/odf';
import { present } from '../wait-test-helpers';

function drawing(attributes: string): XmlElement {
    const root = present(parseXml(contentPart(`<draw:frame ${attributes}/>`)), 'the part');
    const body = present(xmlElements(root).at(-1), 'the body');
    return present(xmlElements(present(xmlElements(body)[0], 'the text'))[0], 'the drawing');
}

// A graphic style of these properties, beside what the file defines to draw with.
function graphic(properties: string, resources = '') {
    const root = present(
        parseXml(
            contentPart(
                '',
                `<style:style style:name="g" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`,
            ),
        ),
        'the part',
    );
    const styles = odfStyles(root, parseXml(stylesPart(resources)) ?? undefined);
    const chain = styles.chain('graphic', 'g');
    const property = (...names: OdfName[]) => chain.property('style:graphic-properties', ...names);
    return { styles, chain, property };
}

const SIZE = 'svg:width="4in" svg:height="2in"';
const QUARTER = 'rotate (-1.5707963)';

describe('where a drawing lies', () => {
    test.each([
        ['its own place', `${SIZE} svg:x="1in" svg:y="1in"`, { x: 72, y: 72, angle: 0 }],
        // About its corner, against the clock where the angle is positive, and moved after.
        ['a turn and a move', `${SIZE} draw:transform="${QUARTER} translate (5in 1in)"`, { x: 144, y: 144, angle: 90 }],
        [
            'PowerPoint, about its center',
            `${SIZE} draw:transform="translate(-2in -1in) ${QUARTER} translate(4in 3in)"`,
            { x: 144, y: 144, angle: 90 },
        ],
        ['a matrix', `${SIZE} draw:transform="matrix(1 0 0 1 1in 1in)"`, { x: 72, y: 72, angle: 0 }],
        [
            'no transform it can read',
            `${SIZE} svg:x="1in" draw:transform="rotate(NaN) wobble(3)"`,
            { x: 72, y: 0, angle: 0 },
        ],
    ])('%s', (_name, attributes, { x, y, angle }) => {
        const placed = present(placedBox(drawing(attributes)), 'the box');
        expect(placed.mirrored || placed.skewed).toBe(false);
        expect(placed.box.x).toBeCloseTo(x, 3);
        expect(placed.box.y).toBeCloseTo(y, 3);
        expect(placed.box.angle).toBeCloseTo(angle, 3);
        expect([placed.box.width, placed.box.height].map(Math.round)).toEqual([288, 144]);
    });

    test('a scale makes it larger, and one below zero mirrors it', () => {
        const placed = present(placedBox(drawing(`${SIZE} draw:transform="scale(-2 1)"`)), 'the box');
        expect(placed.mirrored).toBe(true);
        expect([placed.box.x, placed.box.width, placed.box.angle].map(Math.round)).toEqual([-576, 576, 0]);
    });

    test('a skew is told, but not what rounding makes of none', () => {
        const skewed = (value: string) => placedBox(drawing(`${SIZE} draw:transform="${value}"`))?.skewed;
        expect(skewed('skewX (0.5) rotate (0.3)')).toBe(true);
        expect(skewed('skewX (-3.7E-017) rotate (0.3)')).toBe(false);
    });

    test.each([
        ['no width', 'svg:height="2in"'],
        ['a width below zero', 'svg:width="-1in" svg:height="2in"'],
        ['no length', 'svg:width="NaNin" svg:height="INF"'],
        ['a scale to nothing', `${SIZE} draw:transform="scale(0 1)"`],
    ])('%s is nowhere', (_name, attributes) => {
        expect(placedBox(drawing(attributes))).toBeUndefined();
    });

    test('a side the frame leaves out is what holds its text says', () => {
        expect(placedBox(drawing('svg:width="1in"'), { height: 36 })?.box.height).toBe(36);
    });

    test('a transform moves the ends of a line', () => {
        const { x, y } = placedPoint(drawing('draw:transform="translate (1in 0in)"'), { x: 10, y: 20 });
        expect([x, y]).toEqual([82, 20]);
    });

    test.each([0, 30, 90, 180, 211.5, 359])('a box at %d degrees is read back as it was written', (angle) => {
        const box = { x: 100, y: 50.5, width: 200, height: 80, angle };
        const read = present(placedBox(drawing(boxAttributes(box))), 'the box').box;
        for (const side of ['x', 'y', 'width', 'height', 'angle'] as const)
            expect(read[side]).toBeCloseTo(box[side], 1);
    });
});

test.each<[string, string, string, string, 'straight' | 'curved' | undefined]>([
    ['of a name', 'ooxml-roundRect', '', '', 'curved'],
    ['of an empty button', 'ooxml-actionButtonBlank', '0 0 0 0', 'M 0 0 L ?f0 0 ?f0 ?f3 0 ?f3 Z N', 'straight'],
    ['of a path', 'non-primitive', '0 0 40 30', 'M 0 0 L 40 0 40 30 0 30 Z N', 'straight'],
    ['with an L for each point', 'non-primitive', '0 0 40 30', 'M 0 0 L 40 0 L 40 30 L 0 30 Z N', 'straight'],
    [
        'Office rounds apart from its view box',
        'non-primitive',
        '0 0 397274 323909',
        'M 0 0 L 397274 0 397274 323910 0 323910 Z N',
        'straight',
    ],
    ['that fills half its view box', 'non-primitive', '0 0 40 30', 'M 0 0 L 20 0 20 30 0 30 Z N', undefined],
    ['with a slanted side', 'non-primitive', '0 0 40 30', 'M 0 0 L 40 0 30 30 0 30 Z N', undefined],
])('the corners of a rectangle %s', (_name, type, viewBox, path, corners) => {
    const geometry = drawing(`draw:type="${type}" svg:viewBox="${viewBox}" draw:enhanced-path="${path}"`);
    expect(rectangleCorners(geometry)).toBe(corners);
});

describe('a crop', () => {
    const natural = { width: 200, height: 100 };

    test('is lengths of the natural size, from the top on clockwise', () => {
        expect(readClip('rect(10pt, 20pt, 30pt, 40pt)', natural)).toEqual({ t: 0.1, r: 0.1, b: 0.3, l: 0.2 });
        expect(readClip('rect(10pt 20pt 30pt 40pt)', natural)).toEqual({ t: 0.1, r: 0.1, b: 0.3, l: 0.2 });
        expect(readClip('rect(auto, 20pt, auto, auto)', natural)).toEqual({ t: 0, r: 0.1, b: 0, l: 0 });
        expect(readClip('none', natural)).toBeUndefined();
    });

    test('is read back as it was written, a side past the picture too', () => {
        const crop = { l: 0.1, t: -0.25, r: 0.05, b: 0.5 };
        const [, clip] = clipAttribute(crop, natural).match(/fo:clip="([^"]*)"/) ?? [];
        expect(readClip(clip, natural)).toEqual(crop);
        expect(clipAttribute(null, natural)).toBe('');
    });

    test('of a mirrored picture swaps the sides it is mirrored across', () => {
        const crop = { l: 0.1, t: 0.2, r: 0.3, b: 0.4 };
        expect(mirroredCrop(crop, { flipH: true, flipV: false })).toEqual({ l: 0.3, t: 0.2, r: 0.1, b: 0.4 });
        expect(mirroredCrop(crop, { flipH: false, flipV: true })).toEqual({ l: 0.1, t: 0.4, r: 0.3, b: 0.2 });
    });
});

describe('a fill', () => {
    const RESOURCES =
        '<draw:gradient draw:name="G" draw:style="linear" draw:angle="900" draw:start-color="#112233" draw:end-color="#445566"/><draw:gradient draw:name="R" draw:style="radial" draw:angle="30deg" draw:start-color="#112233" draw:end-color="#445566"/><draw:opacity draw:name="O" draw:start="100%" draw:end="0%"/><draw:hatch draw:name="H" draw:color="#778899"/>';

    test.each([
        ['a color', 'draw:fill="solid" draw:fill-color="#AABBCC"', { kind: 'solid', color: '#aabbcc' }],
        [
            'a color that lets half through',
            'draw:fill="solid" draw:fill-color="#aabbcc" draw:opacity="50%"',
            { kind: 'solid', color: '#aabbcc80' },
        ],
        [
            'one nobody can see',
            'draw:fill="solid" draw:fill-color="#aabbcc" draw:opacity="0%"',
            { kind: 'none', color: '#aabbcc00' },
        ],
        [
            'a gradient at an angle in tenths of a degree',
            'draw:fill="gradient" draw:fill-gradient-name="G" draw:opacity="50%"',
            {
                kind: 'gradient',
                color: '#11223380',
                gradient: { shape: 'linear', from: '#11223380', to: '#44556680', angle: 90 },
            },
        ],
        [
            'a gradient that fades as it goes',
            'draw:fill="gradient" draw:fill-gradient-name="R" draw:opacity="0%" draw:opacity-name="O"',
            {
                kind: 'gradient',
                color: '#11223300',
                gradient: { shape: 'radial', from: '#112233', to: '#44556600', angle: 150 },
            },
        ],
        [
            'a gradient nobody defined',
            'draw:fill="gradient" draw:fill-gradient-name="X" draw:fill-color="#aabbcc"',
            { kind: 'gradient', color: '#aabbcc' },
        ],
        [
            'a hatch',
            'draw:fill="hatch" draw:fill-hatch-name="H" draw:fill-color="#000000"',
            { kind: 'hatch', color: '#778899' },
        ],
        [
            'a hatch on a color',
            'draw:fill="hatch" draw:fill-hatch-name="H" draw:fill-hatch-solid="true" draw:fill-color="#000000"',
            { kind: 'hatch', color: '#000000' },
        ],
        [
            'a picture nobody defined',
            'draw:fill="bitmap" draw:fill-image-name="X"',
            { kind: 'bitmap', color: undefined },
        ],
        ['nothing', '', { kind: undefined, color: undefined }],
    ])('%s', (_name, properties, fill) => {
        const { property, styles } = graphic(properties, RESOURCES);
        expect(readFill(property, styles)).toEqual(fill);
    });

    test('a picture is the definition that links it', () => {
        const { property, styles } = graphic(
            'draw:fill="bitmap" draw:fill-image-name="P"',
            '<draw:fill-image draw:name="P" xlink:href="Pictures/a.png"/>',
        );
        const picture = present(readFill(property, styles).picture, 'the picture');
        expect(odfAttr(picture, 'xlink:href')).toBe('Pictures/a.png');
    });

    test.each([
        ['#abc', 1, { kind: 'solid', color: '#aabbcc' }],
        ['#aabbcc80', 1, { kind: 'solid', color: '#aabbcc80' }],
        ['#aabbcc', 0.5, { kind: 'solid', color: '#aabbcc80' }],
        ['transparent', 1, { kind: 'none', color: undefined }],
    ])('%s at %d is read back', (color, opacity, fill) => {
        const { property, styles } = graphic(fillAttributes(color, opacity));
        expect(readFill(property, styles)).toEqual(fill);
    });

    test('in capitals is the same fill, so the two share a style', () => {
        expect(fillAttributes('#AABBCC')).toBe(fillAttributes('#aabbcc'));
    });

    test.each([
        ['#112233', '#445566', 1, ['#112233', '#445566']],
        ['#112233', '#445566', 0.4, ['#11223366', '#44556666']],
        ['#112233', 'transparent', 1, ['#112233', '#11223300']],
        ['#11223366', '#445566', 1, ['#11223366', '#445566']],
    ])('a gradient from %s to %s at %d is read back', (from, to, opacity, ends) => {
        const common = stylePool();
        const attributes = gradientAttributes(common, { from, to, angle: 100 }, opacity);
        const { property, styles } = graphic(attributes, common.xml());
        expect(readFill(property, styles).gradient).toEqual({
            shape: 'linear',
            from: ends[0],
            to: ends[1],
            angle: 100,
        });
        expect(common.xml().match(/<loext:gradient-stop/g)?.length).toBe(9);
    });
});

describe('a line', () => {
    const lineOf = (properties: string, resources = '') => {
        const { chain, styles } = graphic(properties, resources);
        return readStroke(chain, styles, 'none');
    };
    const dash = (attributes: string) => `<draw:stroke-dash draw:name="D" ${attributes}/>`;
    const DASHED = 'draw:stroke="dash" draw:stroke-dash="D" svg:stroke-width="2pt" svg:stroke-color="#112233"';

    test.each<[string, string, StrokeStyle]>([
        ['dots', 'draw:dots1="1" draw:dots1-length="2pt" draw:distance="4pt"', 'dotted'],
        ['dots of a share of the width', 'draw:dots1="1" draw:dots1-length="100%"', 'dotted'],
        ['dots of no length', 'draw:dots1="1"', 'dotted'],
        ['dashes', 'draw:dots1="1" draw:dots1-length="300%"', 'dashed'],
        ['dots and dashes', 'draw:dots1="1" draw:dots1-length="100%" draw:dots2="1" draw:dots2-length="4in"', 'dashed'],
    ])('of %s', (_name, attributes, style) => {
        expect(lineOf(DASHED, dash(attributes))).toEqual({ color: '#112233', widthPt: 2, style });
    });

    test('is black where no color is stated, and none where nothing is', () => {
        expect(lineOf('draw:stroke="solid"')).toEqual({ color: '#000000', widthPt: 0, style: 'solid' });
        expect(lineOf('')).toBeUndefined();
        expect(lineOf('draw:stroke="solid" svg:stroke-opacity="0%"')).toBeUndefined();
    });

    test('takes its head by the name of its marker, and none the file does not define', () => {
        const markers = ['Pfeil', 'Arrow open', 'Circle'].map((name) => `<draw:marker draw:name="${name}"/>`).join('');
        const headOf = (name: string) => {
            const { chain, styles } = graphic(`draw:marker-end="${name}"`, markers);
            return readArrowhead(chain, styles, 'end');
        };
        expect(['Pfeil', 'Arrow open', 'Circle', 'Gone', ''].map(headOf)).toEqual([
            'triangle',
            'arrow',
            'circle',
            'none',
            'none',
        ]);
    });

    test('of less than 2 points has the head of one that wide', () => {
        const headOf = (widthPt: number) =>
            strokeAttributes({ color: '#112233', widthPt, style: 'solid' }, 1, ['none', 'triangle']).match(
                / draw:marker-end-width="[^"]+"/,
            )?.[0];
        expect(headOf(0.5)).toBe(headOf(2));
        expect(headOf(2)).not.toBe(headOf(4));
    });

    const HEADS: Arrowhead[] = ['none', 'arrow', 'triangle', 'circle'];
    test.each(['solid', 'dashed', 'dotted'] as const)('%s is read back as it was written, with every head', (style) => {
        for (const [i, start] of HEADS.entries()) {
            const end = HEADS[HEADS.length - 1 - i];
            const stroke = { color: '#112233', widthPt: 3, style };
            const { chain, styles } = graphic(strokeAttributes(stroke, 1, [start, end]), strokeResourcesXml());
            expect(readStroke(chain, styles, 'none')).toEqual(stroke);
            expect([readArrowhead(chain, styles, 'start'), readArrowhead(chain, styles, 'end')]).toEqual([start, end]);
        }
    });
});
