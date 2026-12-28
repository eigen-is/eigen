import { describe, expect, test } from 'bun:test';
import type { NewVectorElement, Textual } from '@workspace/lib/vector';
import { DEFAULT_SHAPE_TEXT_PROPS, solidFill, TRANSPARENT_COLOR } from '@workspace/lib/vector';
import type { DrawnShape } from '../../../lib/import/slides/elements';
import { NO_FILL, NO_STROKE, shapeElements } from '../../../lib/import/slides/elements';
import type { GeometryPath } from '../../../lib/import/slides/geometry';

// A shape as a deck's reader found it → the canvas elements that draw it and its text.

const BOX = { x: 10, y: 20, width: 200, height: 100, angle: 30 };
const ELSEWHERE = { x: 60, y: -30, width: 100, height: 200, angle: 120 };
const RED = solidFill('#ff0000');
const LINE = { strokeColor: '#0000ff', strokeWidth: 4, strokeStyle: 'solid' } as const;
const BARE = { fill: NO_FILL, ...NO_STROKE };
const PAINTED = { fill: RED, ...LINE };
const TEXT: Textual = {
    ...DEFAULT_SHAPE_TEXT_PROPS,
    html: '<p>Hi</p>',
    fontFamily: 'Inter',
    fontSize: 36,
    fontWeight: 'normal',
    fontStyle: 'normal',
    textDecoration: 'none',
    color: '#000000',
    letterSpacing: 0,
    padding: 20,
};

const TRIANGLE: GeometryPath = { path: 'M 0.5 0 L 1 1 L 0 1 Z', closed: true, filled: true, stroked: true };
const CORNER: GeometryPath = { path: 'M 0 0 L 1 0 L 1 1', closed: false, filled: false, stroked: true };

const read = (shape: Partial<DrawnShape>) =>
    shapeElements({
        figure: { kind: { type: 'ellipse' } },
        box: BOX,
        paint: PAINTED,
        ends: ['none', 'none'],
        ...shape,
    });
const drawn = (outline: GeometryPath[], shape: Partial<DrawnShape> = {}) => read({ figure: { outline }, ...shape });

// Each element's kind, a text box as 'text', and whether it has the text.
const kindsOf = ({ elements }: { elements: NewVectorElement[] }) =>
    elements.map(({ type, autoFit, html }) => `${autoFit ? 'text' : type}${html ? ' with words' : ''}`);

describe('text', () => {
    const TEXT_BOX = { kind: { type: 'rectangle', corners: 'straight', autoFit: true } } as const;

    test.each<[string, Partial<DrawnShape>, string[]]>([
        ['is held by a kind', {}, ['ellipse with words']],
        ['is held by a kind that paints nothing', { paint: BARE }, ['ellipse with words']],
        ['that stands elsewhere lies over a kind', { textBox: ELSEWHERE }, ['ellipse', 'text with words']],
        [
            'that stands elsewhere is all there is of a bare one',
            { textBox: ELSEWHERE, paint: BARE },
            ['text with words'],
        ],
        ['is held by a text box, wherever it stands', { figure: TEXT_BOX, textBox: ELSEWHERE }, ['text with words']],
        ['is held by one closed path', { figure: { outline: [TRIANGLE] } }, ['path with words']],
        ['is held by one that paints nothing', { figure: { outline: [TRIANGLE] }, paint: BARE }, ['path with words']],
        [
            'is held by the only one of two that paints',
            { figure: { outline: [TRIANGLE, CORNER] }, paint: { fill: RED, ...NO_STROKE } },
            ['path with words'],
        ],
        [
            'is held by an open one that only fills, as it fills closed',
            { figure: { outline: [{ ...CORNER, filled: true }] }, paint: { fill: RED, ...NO_STROKE } },
            ['path with words'],
        ],
        ['lies over several paths', { figure: { outline: [TRIANGLE, TRIANGLE] } }, ['path', 'path', 'text with words']],
        ['lies over an open path', { figure: { outline: [CORNER] } }, ['path', 'text with words']],
        ['of an open path that paints nothing', { figure: { outline: [CORNER] }, paint: BARE }, ['text with words']],
        ['lies over a line', { figure: { line: [BOX, ELSEWHERE] } }, ['line', 'text with words']],
    ])('%s', (_name, shape, kinds) => {
        expect(kindsOf(read({ text: TEXT, ...shape }))).toEqual(kinds);
    });

    test('on top is an unpainted box where the text stands, its inset as it was', () => {
        const [, box] = read({ text: TEXT, textBox: ELSEWHERE }).elements;
        expect(box).toMatchObject({ ...ELSEWHERE, ...BARE, type: 'rectangle', corners: 'straight', padding: 20 });
        expect(drawn([CORNER], { text: TEXT }).elements[1]).toMatchObject(BOX);
    });

    test('takes its text box along, paint and all', () => {
        const { elements } = read({ figure: TEXT_BOX, text: TEXT, textBox: ELSEWHERE });
        expect(elements).toMatchObject([{ ...ELSEWHERE, ...PAINTED }]);
    });

    // The canvas adds the border to the inset, where a file's runs from the shape's edge.
    test.each<[string, Partial<DrawnShape>, number]>([
        ['less the border of a kind', {}, 16],
        ['less the border of a text box', { figure: TEXT_BOX }, 16],
        ['less the border of a path', { figure: { outline: [TRIANGLE] } }, 16],
        ['whole without a border', { paint: BARE }, 20],
        ['whole in a path that draws no line', { figure: { outline: [{ ...TRIANGLE, stroked: false }] } }, 20],
        [
            'whole in a path that draws neither its fill nor its line',
            { figure: { outline: [{ ...TRIANGLE, filled: false, stroked: false }] } },
            20,
        ],
        ['none under a border as wide', { paint: { ...PAINTED, strokeWidth: 30 } }, 0],
    ])('is inset %s', (_name, shape, padding) => {
        expect(read({ text: TEXT, ...shape }).elements).toMatchObject([{ html: '<p>Hi</p>', padding }]);
    });
});

test.each<[string, DrawnShape['figure']]>([
    ['a kind', { kind: { type: 'ellipse' } }],
    ['a text box', { kind: { type: 'rectangle', corners: 'straight', autoFit: true } }],
    ['a path', { outline: [TRIANGLE] }],
    ['a line', { line: [BOX, ELSEWHERE] }],
    ['an outline past the caps', { outline: undefined }],
])('%s with no paint and no text is nothing, and loses nothing', (_name, figure) => {
    expect(read({ figure, paint: BARE, ends: ['none', 'arrow'] })).toEqual({ elements: [], simplified: false });
});

test('an outline past the caps leaves its text, and counts once it would have painted', () => {
    const outline = undefined;
    const lost = read({ figure: { outline }, text: TEXT });
    expect([kindsOf(lost), lost.simplified]).toEqual([['text with words'], true]);
    expect(read({ figure: { outline }, text: TEXT, paint: BARE }).simplified).toBe(false);
});

describe('a path', () => {
    test('filled but left open fills closed and strokes open beside, and unfilled only strokes', () => {
        const open = { ...CORNER, filled: true };
        const stroke: NewVectorElement = {
            ...BOX,
            type: 'path',
            path: 'M 0 0 L 1 0 L 1 1',
            closed: false,
            fill: NO_FILL,
            ...LINE,
        };
        expect(drawn([open]).elements).toEqual([
            { ...BOX, type: 'path', path: 'M 0 0 L 1 0 L 1 1 Z', closed: true, fill: RED, ...NO_STROKE },
            stroke,
        ]);
        expect(drawn([open], { paint: { fill: NO_FILL, ...LINE } }).elements).toEqual([stroke]);
    });

    test("that shades fills in the shape's fill blended toward black or white, its alpha kept", () => {
        const shaded = [-0.4, 0.2].map((shade) => ({ ...TRIANGLE, stroked: false, shade }));
        const { elements } = drawn([...shaded, { ...TRIANGLE, filled: false }], {
            paint: { fill: solidFill('#ff000080'), ...LINE },
        });
        expect(elements.map(({ fill, strokeColor }) => [fill, strokeColor])).toEqual([
            [solidFill('#99000080'), TRANSPARENT_COLOR],
            [solidFill('#ff333380'), TRANSPARENT_COLOR],
            [NO_FILL, '#0000ff'],
        ]);
    });
});

describe('a head', () => {
    const CURVED: GeometryPath = { ...CORNER, path: 'M 0 0 C 0.5 0 0.5 1 1 1' };
    const MIXED: GeometryPath = { ...CORNER, path: 'M 0 0 L 0.5 0 C 1 0 1 0.5 1 1' };
    const headed = (figure: DrawnShape['figure'], shape: Partial<DrawnShape> = {}) => {
        const { elements, simplified } = read({ figure, ends: ['none', 'arrow'], ...shape });
        return [elements.map(({ type }) => type).join(), simplified];
    };

    test.each<[string, DrawnShape['figure'], string]>([
        ['a line', { line: [BOX, ELSEWHERE] }, 'arrow'],
        ['a bent connector', { outline: [CORNER], route: 'bent' }, 'arrow'],
        ['a curved connector', { outline: [CURVED], route: 'curved' }, 'arrow'],
        ['a freeform of lines', { outline: [CORNER], route: 'freeform' }, 'arrow'],
        ['a freeform of curves', { outline: [CURVED], route: 'freeform' }, 'arrow'],
        // Office and LibreOffice draw none on a closed path.
        ['a closed freeform', { outline: [TRIANGLE], route: 'freeform' }, 'path'],
    ])('on %s loses nothing', (_name, figure, type) => {
        expect(headed(figure)).toEqual([type, false]);
    });

    test.each<[string, DrawnShape['figure'], string]>([
        ['a freeform of lines and curves', { outline: [MIXED], route: 'freeform' }, 'path'],
        ['a filled freeform', { outline: [{ ...CORNER, filled: true }], route: 'freeform' }, 'path,path'],
        ['one of several paths', { outline: [CORNER, CURVED], route: 'freeform' }, 'path,path'],
        ['a shape that is no route', { outline: [CORNER] }, 'path'],
    ])('on %s is lost, and counted', (_name, figure, types) => {
        expect(headed(figure)).toEqual([types, true]);
    });

    test.each(['bent', 'curved'] as const)('that is none leaves a %s connector its path', (route) => {
        expect(headed({ outline: [CORNER], route }, { ends: ['none', 'none'] })).toEqual(['path', false]);
    });

    test('on a line nobody sees is no loss', () => {
        const unstroked = { paint: { fill: RED, ...NO_STROKE } };
        expect(headed({ outline: [TRIANGLE, CORNER], route: 'freeform' }, unstroked)).toEqual(['path', false]);
    });

    test('stays at its own end, and an arrow keeps its text beside it', () => {
        const [arrow, text] = read({
            figure: { outline: [CORNER], route: 'freeform' },
            ends: ['circle', 'none'],
            text: TEXT,
        }).elements;
        expect(arrow).toMatchObject({ ...LINE, type: 'arrow', startArrowhead: 'circle', endArrowhead: 'none' });
        expect(text).toMatchObject({ ...BOX, html: '<p>Hi</p>' });
    });
});
