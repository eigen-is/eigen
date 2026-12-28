import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts } from '@workspace/lib/charts';
import type { NewVectorElement, OutlineShape, Point, VectorElement } from '@workspace/lib/vector';
import {
    boxCenter,
    cornerRadius,
    diamondOutline,
    outlineDistance,
    parseCrop,
    parseFill,
    rectOutline,
    scaledPathCommands,
    serializeFill,
    solidFill,
} from '@workspace/lib/vector';
import sharp from 'sharp';
import { MAX_DECOMPRESSED_BYTES, openZip } from '../../../../lib/core/zip';
import { toTransferableBuffer } from '../../../../lib/document/transform/protocol';
import type { PackageMedia } from '../../../../lib/export/export-image';
import { readOdp } from '../../../../lib/import/slides/odp/from-odp';
import { fileSample } from '../../../fixtures/odf-charts';
import { writtenDeck } from '../../../fixtures/odp';

// A deck written as .odp and read back: what the writer states, the reader reads the same.

const media = async (name: string, width: number, height: number, density?: number): Promise<PackageMedia> => {
    const blank = sharp({ create: { width, height, channels: 3, background: '#ff0000' } }).png();
    const png = await (density === undefined ? blank : blank.withMetadata({ density })).toBuffer();
    return { name, contentType: 'image/png', data: toTransferableBuffer(png), width, height };
};
const PICTURES = [await media('plain.png', 80, 40), await media('dense.png', 80, 40, 200)];

const SHAPE = { x: 200, y: 100, width: 400, height: 200, angle: 0 };

const read = (odp: Uint8Array) => readOdp(odp, { maxMediaBytes: MAX_DECOMPRESSED_BYTES });

// What a deck stores of the element, and what it stores after a trip through a file.
function trip(element: NewVectorElement): {
    stated: string[];
    before: VectorElement;
    after: NewVectorElement;
    lost: string[];
} {
    const { odp, stored, lost } = writtenDeck([[element]], PICTURES);
    const { slides } = read(odp);
    expect(slides[0].elements.length).toBe(1);
    return {
        stated: Object.keys(element),
        before: stored[0][0],
        after: slides[0].elements[0],
        lost: lost.map(({ code }) => code),
    };
}

const PLACE = ['x', 'y', 'width', 'height'] as const;

function expectSamePlace(before: VectorElement, after: NewVectorElement): void {
    for (const side of PLACE) expect(after[side]).toBeCloseTo(before[side], 1);
    // 359.99 degrees and 0 are one angle.
    expect(Math.cos(((Number(after.angle) - before.angle) * Math.PI) / 180)).toBeCloseTo(1, 6);
}

// The reader leaves out what a kind has no use for, so what it says is compared, and all the test's element states.
function expectSame({ stated, before, after }: ReturnType<typeof trip>, except: string[] = []): void {
    expectSamePlace(before, after);
    const skipped = new Set<string>([...PLACE, 'angle', ...except]);
    const said = Object.entries(after).filter(([key]) => !skipped.has(key));
    expect(before).toMatchObject(Object.fromEntries(said));
    expect(stated.filter((key) => !skipped.has(key) && !(key in after))).toEqual([]);
}

const middleOf = ({ x = 0, y = 0, width = 0, height = 0 }: NewVectorElement) =>
    boxCenter({ x, y, width, height, angle: 0 });

const text = {
    html: '<p>Hi</p>',
    fontFamily: 'Source Serif 4',
    fontSize: 40,
    color: '#336699',
    lineHeight: 1.5,
    padding: 12,
} satisfies Partial<NewVectorElement>;

describe('a shape is the same after it', () => {
    test.each<[string, Omit<NewVectorElement, 'x'>]>([
        ['a rectangle', { type: 'rectangle', corners: 'straight' }],
        ['a rounded one', { type: 'rectangle', corners: 'curved' }],
        ['an ellipse', { type: 'ellipse' }],
        ['a diamond', { type: 'diamond', corners: 'straight' }],
        ['a slice', { type: 'pie', startAngle: 30, sweepAngle: 120 }],
        ['a slice that is most of the disc', { type: 'pie', startAngle: 200, sweepAngle: 300 }],
        ['a path', { type: 'path', path: 'M 0 0 L 1 0.25 C 0.5 0.5 0.5 1 0 1 Z', closed: true }],
        ['an open path', { type: 'path', path: 'M 0 0 C 0.5 0 0.5 1 1 1', closed: false }],
        ['a text box', { type: 'rectangle', autoFit: true, corners: 'straight' }],
    ])('%s', (_name, kind) => {
        for (const look of [
            { fill: solidFill('#ff880080'), strokeColor: '#112233', strokeWidth: 6, strokeStyle: 'dashed' as const },
            { fill: solidFill('#ff8800'), strokeColor: '#112233', angle: 30 },
        ]) {
            const holdsText = kind.type !== 'path' || kind.closed;
            const made = trip({ ...SHAPE, ...kind, ...look, ...(holdsText && text) });
            const { after, lost } = made;
            // Angles go through whole sixty-thousandths of a degree.
            expectSame(made, ['startAngle', 'sweepAngle', ...(kind.closed === false ? ['fill'] : [])]);
            for (const key of ['startAngle', 'sweepAngle'] as const)
                if (key in kind) expect(Number(after[key])).toBeCloseTo(Number(kind[key]), 2);
            expect(lost).toEqual([]);
        }
    });

    test.each([
        ['#ff8800', '#112233', ['#ff8800', '#112233']],
        ['#ff8800', 'transparent', ['#ff8800', '#ff880000']],
    ])('a gradient from %s to %s', (from, to, ends) => {
        const gradient = { type: 'gradient', angle: 60, style: 'solid' } as const;
        const { after, lost } = trip({ ...SHAPE, type: 'ellipse', fill: serializeFill({ ...gradient, from, to }) });
        const back = parseFill(after.fill ?? '');
        expect(back).toMatchObject({ type: 'gradient', from: ends[0], to: ends[1] });
        expect('angle' in back && back.angle).toBeCloseTo(60, 1);
        expect(lost).toEqual([]);
    });

    test.each([0, 30, 90, 200])('a gradient in a shape turned by %d degrees', (angle) => {
        const fill = serializeFill({ type: 'gradient', from: '#ff8800', to: '#112233', angle: 60, style: 'solid' });
        const back = parseFill(trip({ ...SHAPE, type: 'ellipse', angle, fill }).after.fill ?? '');
        expect('angle' in back && back.angle).toBeCloseTo(60, 1);
    });

    // How far the points the path goes through, and the middles of its curves, are from the outline the canvas draws.
    function offOutline(after: NewVectorElement, before: VectorElement, outline: OutlineShape): number {
        if (after.type !== 'path') throw new Error(`a ${after.type}`);
        const { x: left, y: top, width, height } = after;
        const commands = scaledPathCommands(after.path ?? '', Number(width), Number(height)).map(({ op, points }) => ({
            op,
            points: points.map(({ x, y }) => ({ x: x + Number(left) - before.x, y: y + Number(top) - before.y })),
        }));
        let from: Point = { x: 0, y: 0 };
        return Math.max(
            ...commands.flatMap(({ op, points }) => {
                const end = points.at(-1);
                if (!end) return [];
                const drawn = [end];
                if (op === 'C') {
                    const [c1, c2] = points;
                    const middle = (axis: 'x' | 'y') => (from[axis] + 3 * c1[axis] + 3 * c2[axis] + end[axis]) / 8;
                    drawn.push({ x: middle('x'), y: middle('y') });
                }
                from = end;
                return drawn.map((point) => outlineDistance(outline, point));
            }),
        );
    }

    test.each([
        ['round', SHAPE],
        ['curved', SHAPE],
        ['round', { ...SHAPE, width: 200 }],
        ['curved', { ...SHAPE, width: 30 }],
    ] as const)('a diamond with %s corners in %o, as a path of the same outline', (corners, box) => {
        const { before, after } = trip({ ...box, type: 'diamond', corners, fill: solidFill('#ff8800') });
        expect(after).toMatchObject({ type: 'path', closed: true, fill: solidFill('#ff8800') });
        const outline = diamondOutline({ ...before, x: 0, y: 0 }, cornerRadius({ ...before, corners }, 'diamond'), 0);
        expect(outline.kind).toBe('rounded');
        expect(offOutline(after, before, outline)).toBeLessThan(0.1);
    });

    test('a painted text box with curved corners, as a path of the same outline', () => {
        const { before, after } = trip({
            ...SHAPE,
            ...text,
            type: 'rectangle',
            autoFit: true,
            corners: 'curved',
            fill: solidFill('#ff8800'),
        });
        const outline = rectOutline({ ...before, x: 0, y: 0 }, cornerRadius({ ...before, corners: 'curved' }), 0);
        expect(offOutline(after, before, outline)).toBeLessThan(0.1);
    });

    test('a border and an opacity of the whole element are colors that let through as much', () => {
        const { after } = trip({
            ...SHAPE,
            type: 'ellipse',
            fill: solidFill('#ff8800'),
            strokeColor: '#112233',
            strokeWidth: 3,
            opacity: 50,
        });
        expect(after).toMatchObject({ fill: solidFill('#ff880080'), strokeColor: '#11223380' });
    });
});

describe('a line is the same after it', () => {
    const points = JSON.stringify([
        [0, 0],
        [400, 200],
    ]);

    test.each(['none', 'arrow', 'triangle', 'circle'] as const)('an arrow with a head of the kind %s', (head) => {
        for (const angle of [0, 30]) {
            const made = trip({
                ...SHAPE,
                type: 'arrow',
                points,
                roundness: 'sharp',
                angle,
                startArrowhead: 'circle',
                endArrowhead: head,
                strokeColor: '#112233',
                strokeWidth: 6,
                strokeStyle: 'dotted',
                fill: solidFill('transparent'),
            });
            const { after } = made;
            if (angle === 0) expectSame(made, ['fill']);
            // A turned line is the line between where its ends lie.
            expect(middleOf(after).x).toBeCloseTo(400, 1);
            expect(middleOf(after).y).toBeCloseTo(200, 1);
            expect(after).toMatchObject({ startArrowhead: 'circle', endArrowhead: head, strokeStyle: 'dotted' });
        }
    });

    test.each<[string, string, Partial<NewVectorElement>]>([
        ['an elbow', '[[0,0],[200,0],[200,200],[400,200]]', { elbow: true, roundness: 'sharp' }],
        ['a mirrored elbow', '[[400,0],[200,0],[200,200],[0,200]]', { elbow: true, roundness: 'sharp' }],
        ['a line with corners', '[[0,200],[100,0],[300,200],[400,0]]', { elbow: false, roundness: 'sharp' }],
        ['a flat line of three points', '[[0,0],[100,0],[400,0]]', { elbow: false, roundness: 'sharp', height: 0 }],
        ['a curve', '[[0,200],[100,0],[300,200],[400,0]]', { elbow: false, roundness: 'round' }],
        ['a mirrored curve', '[[400,200],[300,0],[100,200],[0,0]]', { elbow: false, roundness: 'round' }],
    ])('%s with heads keeps its points', (_name, points, kind) => {
        const made = trip({
            ...SHAPE,
            ...kind,
            type: 'arrow',
            points,
            startArrowhead: 'circle',
            endArrowhead: 'triangle',
            strokeColor: '#112233',
            strokeWidth: 6,
            strokeStyle: 'dashed',
        });
        const { lost } = made;
        // The reader pins an elbow's bends, so nothing moves them.
        expectSame(made, ['fixedSegments']);
        expect(lost).toEqual([]);
    });
});

describe('text is the same after it', () => {
    test.each([
        ['marks', '<p>a <strong>b</strong> <em>c</em> <u>d</u> <s>e</s> <strong><em>f</em></strong></p>'],
        ['breaks and empty lines', '<p>a<br>b</p><p></p><p>c</p>'],
        ['a link', '<p>to <a href="https://eigen.test/?a=1&amp;b=2">here</a></p>'],
        ['lists after each other', '<ul><li><p>a</p></li><li><p>b</p></li></ul><ol><li><p>c</p></li></ol>'],
        [
            'lists in each other',
            '<ul><li><p>a</p><ol><li><p>b</p></li><li><p>c</p></li></ol></li><li><p>d</p></li></ul><p>e</p>',
        ],
        ['nine levels', `${'<ul><li><p>a</p>'.repeat(9)}${'</li></ul>'.repeat(9)}`],
        ['what looks like markup', '<p>&lt;b&gt; &amp; co</p>'],
    ])('%s', (_name, html) => {
        expect(trip({ ...SHAPE, ...text, type: 'rectangle', autoFit: true, html }).after).toMatchObject({ html });
    });

    test.each(['left', 'center', 'right', 'justify'] as const)('set to the %s', (textAlign) => {
        const element = { ...SHAPE, ...text, type: 'rectangle', letterSpacing: 2, fontWeight: 'bold' } as const;
        for (const verticalAlign of ['top', 'center', 'bottom'] as const) {
            const made = trip({ ...element, textAlign, verticalAlign, fontStyle: 'italic' });
            const { after } = made;
            expectSame(made);
            expect(after).toMatchObject({ textAlign, verticalAlign, fontWeight: 'bold', fontStyle: 'italic' });
        }
    });
});

test.each(['column', 'bar', 'line', 'area', 'pie', 'combo'] as const)('a %s chart is the same after it', (preset) => {
    const made = trip({
        ...SHAPE,
        type: 'chart',
        ...newChartSpecParts(fileSample(preset)),
        ...FLAT_CHART_LOOK,
        fill: solidFill('#ffeedd80'),
        strokeColor: '#112233',
        strokeWidth: 3,
    });
    const { after, lost } = made;
    // Only a sketch has a use for its seed, and no file keeps one.
    expectSame(made, ['seed']);
    expect(after.type).toBe('chart');
    expect(lost).toEqual([]);
});

describe('a picture shows the same part the same way up', () => {
    const flips = [false, true].flatMap((flipH) => [false, true].map((flipV) => ({ flipH, flipV })));
    const cases = flips.flatMap((flip) =>
        [0, 90, 211.5].flatMap((angle) =>
            ['', '0.25 0.1 0 0.3', '-0.1 0 0.5 0.2'].map((crop) => ({ ...flip, angle, crop })),
        ),
    );

    test.each(cases)('flipH $flipH, flipV $flipV, at $angle degrees, cropped to "$crop"', (look) => {
        for (const { name } of PICTURES) {
            const { before, after } = trip({
                ...SHAPE,
                ...look,
                type: 'image',
                mediaName: name,
                objectFit: 'fill',
                corners: 'straight',
            });
            // Upside down is half a turn of mirrored across, which is how a file says it.
            const angle = (before.angle + (look.flipV ? 180 : 0)) % 360;
            expectSamePlace({ ...before, angle }, after);
            expect(after).toMatchObject({ type: 'image', flipH: look.flipH !== look.flipV });
            const [stored, back] = [parseCrop(look.crop), parseCrop('crop' in after ? after.crop : '')];
            for (const side of ['l', 't', 'r', 'b'] as const)
                expect(back?.[side] ?? 0).toBeCloseTo(stored?.[side] ?? 0, 3);
        }
    });

    test.each([
        // The picture is twice as wide as high.
        ['cover', { l: 0.25, t: 0, r: 0.25, b: 0 }],
        ['contain', { l: 0, t: -0.5, r: 0, b: -0.5 }],
    ] as const)('one made to %s its box has that as its crop', (objectFit, crop) => {
        const { after } = trip({ ...SHAPE, width: 200, type: 'image', mediaName: 'dense.png', objectFit });
        const back = parseCrop('crop' in after ? after.crop : '');
        for (const side of ['l', 't', 'r', 'b'] as const) expect(back?.[side]).toBeCloseTo(crop[side], 3);
    });
});

test('the slides keep their order and their backgrounds, and the deck its size', () => {
    const blue = { type: 'solid', color: '#224466' } as const;
    const down = { type: 'gradient', from: '#224466', to: '#88ccee', angle: 150 } as const;
    const slides = [[{ ...SHAPE, type: 'ellipse' }], [], [{ ...SHAPE, type: 'rectangle' }], []] as const;
    const deck = read(
        writtenDeck(
            slides.map((elements) => [...elements]),
            [],
            { slideWidth: 720 },
            [{ background: blue }, {}, { background: blue }, { background: down }],
        ).odp,
    );
    expect(deck.slides.map(({ elements }) => elements.map(({ type }) => type))).toEqual([
        ['ellipse'],
        [],
        ['rectangle'],
        [],
    ]);
    // A white page is what no background prints on.
    const white = { type: 'solid', color: '#ffffff' } as const;
    expect(deck.slides.map(({ background }) => background)).toEqual([blue, white, blue, down]);
    expect(deck.page).toEqual({ slideWidth: 720, slideHeight: 405 });
});

// PowerPoint refuses a file in which two slides have one name, or none.
test('a slide without a name has a number for one in the file, and none after it', () => {
    const names = ['', 'A & "B"', '', ''];
    const { odp } = named(names);
    expect(slideNamesOf(odp)).toEqual(['page1', 'A &amp; &quot;B&quot;', 'page3', 'page4']);
    expect(read(odp).slides.map(({ name }) => name)).toEqual(names);
});

test('a name another slide has is numbered in the file', () => {
    expect(slideNamesOf(named(['Plan', 'Plan', 'page4', '', 'Plan']).odp)).toEqual([
        'Plan',
        'Plan (2)',
        'page4',
        'page4 (2)',
        'Plan (3)',
    ]);
});

const named = (names: string[]) =>
    writtenDeck(
        names.map(() => []),
        [],
        undefined,
        names.map((name) => ({ name })),
    );
const slideNamesOf = (odp: Uint8Array) =>
    [
        ...(openZip(Buffer.from(odp)).read('content.xml')?.toString() ?? '').matchAll(
            /<draw:page draw:name="([^"]*)"/g,
        ),
    ].map(([, name]) => name);

test('a picture behind a slide fills it or fits in it as before, and one that is gone is counted', () => {
    const picture = (fit: 'cover' | 'contain', mediaName = 'plain.png') => ({
        background: { type: 'image', mediaName, fit } as const,
    });
    const { odp, lost } = writtenDeck([[], [], [], []], PICTURES, undefined, [
        picture('cover'),
        picture('contain'),
        picture('cover'),
        picture('cover', 'gone.png'),
    ]);
    const { slides, media } = read(odp);
    const [mediaName] = media.map(({ name }) => name);
    expect(media.length).toBe(1);
    expect(slides.map(({ background }) => background)).toEqual([
        { type: 'image', mediaName, fit: 'cover' },
        { type: 'image', mediaName, fit: 'contain' },
        { type: 'image', mediaName, fit: 'cover' },
        { type: 'solid', color: '#ffffff' },
    ]);
    expect(lost).toEqual([{ code: 'images-dropped', count: 1 }]);
});

// LibreOffice draws no opacity of a page.
test('a background that lets the paper through comes back as the color it shows', () => {
    const fades = { type: 'gradient', from: '#224466', to: 'transparent', angle: 180 } as const;
    const { odp } = writtenDeck([[], [], [], []], [], undefined, [
        { background: fades },
        { background: { type: 'solid', color: '#22446600' } },
        { background: { type: 'solid', color: '#00000080' } },
        { background: { type: 'solid', color: '#ff000033' } },
    ]);
    expect(read(odp).slides.map(({ background }) => background)).toEqual([
        { ...fades, to: '#ffffff' },
        { type: 'solid', color: '#ffffff' },
        { type: 'solid', color: '#7f7f7f' },
        { type: 'solid', color: '#ffcccc' },
    ]);
});

test('the speaker notes of a slide are the same after it', () => {
    const notes =
        '<p>Say <strong>hello</strong> &amp; <em>wait</em></p><p></p><ul><li><p>one</p><ol><li><p><a href="https://eigen.test/">two</a></p></li></ol></li></ul><p><u>all of it</u></p>';
    const { odp } = writtenDeck([[{ ...SHAPE, type: 'ellipse' }], []], [], undefined, [{ notes }]);
    const { slides } = read(odp);
    expect(slides.map((slide) => slide.notes)).toEqual([notes, '']);
    expect(slides[0].elements.length).toBe(1);
});
