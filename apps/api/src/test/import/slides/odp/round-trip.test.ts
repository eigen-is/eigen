import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts } from '@workspace/lib/charts';
import type { NewVectorElement, VectorElement } from '@workspace/lib/vector';
import { boxCenter, parseCrop, solidFill } from '@workspace/lib/vector';
import sharp from 'sharp';
import { MAX_DECOMPRESSED_BYTES } from '../../../../lib/core/zip';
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
function trip(element: NewVectorElement): { before: VectorElement; after: NewVectorElement; lost: string[] } {
    const { odp, stored, lost } = writtenDeck([[element]], PICTURES);
    const { slides } = read(odp);
    expect(slides[0].elements.length).toBe(1);
    return { before: stored[0][0], after: slides[0].elements[0], lost: lost.map(({ code }) => code) };
}

const PLACE = ['x', 'y', 'width', 'height'] as const;

function expectSamePlace(before: VectorElement, after: NewVectorElement): void {
    for (const side of PLACE) expect(after[side]).toBeCloseTo(before[side], 1);
    // 359.99 degrees and 0 are one angle.
    expect(Math.cos(((Number(after.angle) - before.angle) * Math.PI) / 180)).toBeCloseTo(1, 6);
}

// The reader leaves out what a kind has no use for, so only what it says is compared.
function expectSame(before: VectorElement, after: NewVectorElement, except: string[] = []): void {
    expectSamePlace(before, after);
    const skipped = new Set<string>([...PLACE, 'angle', ...except]);
    const said = Object.entries(after).filter(([key]) => !skipped.has(key));
    expect(before).toMatchObject(Object.fromEntries(said));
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
            const { before, after, lost } = trip({ ...SHAPE, ...kind, ...look, ...(holdsText && text) });
            // Angles go through whole sixty-thousandths of a degree.
            expectSame(before, after, ['startAngle', 'sweepAngle', ...(kind.closed === false ? ['fill'] : [])]);
            for (const key of ['startAngle', 'sweepAngle'] as const)
                if (key in kind) expect(Number(after[key])).toBeCloseTo(Number(kind[key]), 2);
            expect(lost).toEqual([]);
        }
    });

    test.each(['round', 'curved'] as const)('a diamond with %s corners, as a path of the same outline', (corners) => {
        const { before, after } = trip({ ...SHAPE, type: 'diamond', corners, fill: solidFill('#ff8800') });
        expect(after).toMatchObject({ type: 'path', closed: true, fill: solidFill('#ff8800') });
        // It is as wide as its corners leave it, about the same middle.
        expect(middleOf(after).x).toBeCloseTo(boxCenter(before).x, 0);
        expect(middleOf(after).y).toBeCloseTo(boxCenter(before).y, 0);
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
            const { before, after } = trip({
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
            if (angle === 0) expectSame(before, after, ['fill']);
            // A turned line is the line between where its ends lie.
            expect(middleOf(after).x).toBeCloseTo(400, 1);
            expect(middleOf(after).y).toBeCloseTo(200, 1);
            expect(after).toMatchObject({ startArrowhead: 'circle', endArrowhead: head, strokeStyle: 'dotted' });
        }
    });

    test('an elbow arrow keeps its bends', () => {
        const bends = JSON.stringify([
            [0, 0],
            [200, 0],
            [200, 200],
            [400, 200],
        ]);
        const arrow = { ...SHAPE, type: 'arrow', points: bends, elbow: true, roundness: 'sharp' } as const;
        const { after } = trip({ ...arrow, endArrowhead: 'triangle', startArrowhead: 'none' });
        expect(after).toMatchObject({ type: 'arrow', elbow: true, points: bends });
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
        ['what looks like markup', '<p>&lt;b&gt; &amp; co</p>'],
    ])('%s', (_name, html) => {
        expect(trip({ ...SHAPE, ...text, type: 'rectangle', autoFit: true, html }).after).toMatchObject({ html });
    });

    test.each(['left', 'center', 'right', 'justify'] as const)('set to the %s', (textAlign) => {
        const element = { ...SHAPE, ...text, type: 'rectangle', letterSpacing: 2, fontWeight: 'bold' } as const;
        for (const verticalAlign of ['top', 'center', 'bottom'] as const) {
            const { before, after } = trip({ ...element, textAlign, verticalAlign, fontStyle: 'italic' });
            expectSame(before, after);
            expect(after).toMatchObject({ textAlign, verticalAlign, fontWeight: 'bold', fontStyle: 'italic' });
        }
    });
});

test.each(['column', 'bar', 'line', 'area', 'pie', 'combo'] as const)('a %s chart is the same after it', (preset) => {
    const { before, after, lost } = trip({
        ...SHAPE,
        type: 'chart',
        ...newChartSpecParts(fileSample(preset)),
        ...FLAT_CHART_LOOK,
        fill: solidFill('#ffeedd80'),
        strokeColor: '#112233',
        strokeWidth: 3,
    });
    expectSame(before, after);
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
    const [blue, red] = ['#224466', '#cc0000'].map((color) => ({ type: 'solid', color }) as const);
    const slides = [[{ ...SHAPE, type: 'ellipse' }], [], [{ ...SHAPE, type: 'rectangle' }], []] as const;
    const deck = read(
        writtenDeck(
            slides.map((elements) => [...elements]),
            [],
            720,
            [blue, undefined, blue, red],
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
    expect(deck.slides.map(({ background }) => background)).toEqual([blue, white, blue, red]);
    expect(deck.page).toEqual({ slideSize: '16:9', slideWidth: 720 });
});
