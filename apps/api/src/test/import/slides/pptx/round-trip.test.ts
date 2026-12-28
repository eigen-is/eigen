import { describe, expect, test } from 'bun:test';
import { FLAT_CHART_LOOK, newChartSpecParts, readChartSpec, sampleChartSpec } from '@workspace/lib/charts';
import type { BackgroundFill } from '@workspace/lib/types/background';
import type { ChartStacking } from '@workspace/lib/types/chart';
import type { NewVectorElement, VectorElement, VectorElementPatch } from '@workspace/lib/vector';
import {
    generateNKeysBetween,
    normalizeAngle,
    parseFill,
    parseFixedSegments,
    parsePoints,
    readVectorFromDoc,
    SLIDES_STYLE_DEFAULTS,
    serializeBackgroundFill,
    serializeFill,
    solidFill,
    TRANSPARENT_FILL,
    writeElementInDoc,
    writeFrameInDoc,
} from '@workspace/lib/vector';
import * as Y from 'yjs';
import { toTransferableBuffer } from '../../../../lib/document/transform/protocol';
import { sanitizeSceneHtml } from '../../../../lib/export/sanitize';
import { writePptx } from '../../../../lib/export/slides/pptx/to-pptx';
import { readPptx } from '../../../../lib/import/slides/pptx/from-pptx';
import { seriesIdsByPlace } from '../../../../scripts/office-audit';
import { axesOf, directedChartParts, sampleChartParts, withDataLabels } from '../../../fixtures/chart-parts';
import {
    box,
    buildPptx,
    cxn,
    dspSp,
    PIXEL_PNG,
    para,
    scheme,
    smartArt,
    solid,
    sp,
    textBox,
} from '../../../fixtures/pptx';

// A deck exported to .pptx and read back: what the writer states, the reader reads the same.

// A text box, a rectangle that fits its text, reads as 'text', so a list of kinds tells it from a rectangle.
const kindOf = (found: NewVectorElement) => (found.type === 'rectangle' && found.autoFit ? 'text' : found.type);

const FRAME = { width: 1920, height: 1080 };

const gradient = (from: string, to: string, angle: number) =>
    serializeFill({ type: 'gradient', from, to, angle, style: 'solid' });

const twoPoints = (width: number, height: number) =>
    JSON.stringify([
        [0, 0],
        [width, height],
    ]);

const ELEMENTS: NewVectorElement[] = [
    { type: 'rectangle', x: 40, y: 40, width: 400, height: 100, angle: 0, fill: gradient('#ff0000', '#0000ff', 0) },
    { type: 'rectangle', x: 40, y: 200, width: 400, height: 100, angle: 0, fill: gradient('#00aa00', '#ffff00', 45) },
    { type: 'rectangle', x: 500, y: 40, width: 100, height: 300, angle: 0, fill: gradient('#123456', '#fedcba', 120) },
    { type: 'ellipse', x: 650, y: 40, width: 300, height: 120, angle: 15, fill: gradient('#ff8800', '#8800ff', 250) },
    {
        type: 'rectangle',
        x: 1000,
        y: 40,
        width: 200,
        height: 150,
        angle: 0,
        strokeColor: '#222222',
        strokeWidth: 4,
        corners: 'straight',
    },
    {
        type: 'diamond',
        x: 1250,
        y: 40,
        width: 200,
        height: 120,
        angle: 0,
        corners: 'straight',
        fill: gradient('#ff000080', '#0000ff', 30),
    },
    { type: 'pie', x: 1500, y: 40, width: 240, height: 160, angle: 20, startAngle: 30, sweepAngle: 120 },
    {
        type: 'rectangle',
        autoFit: true,
        x: 100,
        y: 500,
        width: 600,
        height: 240,
        angle: 30,
        html: '<p>Plain <strong>bold</strong> and <em>italic</em></p><ul><li><p>one</p></li><li><p>two</p></li></ul>',
        fontFamily: 'Source Serif 4',
        fontSize: 40,
        color: '#333333',
        textAlign: 'center',
        verticalAlign: 'center',
    },
    {
        type: 'rectangle',
        autoFit: true,
        x: 1000,
        y: 800,
        width: 500,
        height: 200,
        angle: 0,
        html: '<p><a href="https://eigen.is">Linked</a> line</p><p>second</p><ol><li><p>first</p></li></ol>',
        fontWeight: 'bold',
        textDecoration: 'underline',
        letterSpacing: 2,
        lineHeight: 1.5,
        padding: 12,
        textAlign: 'right',
        verticalAlign: 'bottom',
        corners: 'straight',
        fill: serializeFill({ type: 'solid', color: '#ffeedd', style: 'solid' }),
    },
    {
        type: 'arrow',
        x: 900,
        y: 600,
        width: 400,
        height: 200,
        angle: 0,
        points: twoPoints(400, 200),
        strokeColor: '#c0504d',
        strokeWidth: 3,
        startArrowhead: 'none',
        endArrowhead: 'triangle',
        elbow: false,
    },
    { type: 'line', x: 600, y: 850, width: 300, height: 0, angle: 0, points: twoPoints(300, 0), strokeStyle: 'dashed' },
    { type: 'image', x: 1400, y: 500, width: 320, height: 180, angle: 0, mediaName: 'pic.png', objectFit: 'fill' },
];

const BACKGROUND: BackgroundFill = { type: 'gradient', from: '#102030', to: '#f0e0d0', angle: 135 };

function roundTrip(elements = ELEMENTS, name = '', notes = '') {
    const doc = new Y.Doc();
    const background = serializeBackgroundFill(BACKGROUND);
    writeFrameInDoc(doc, { id: 'f1', index: 'a0', name, notes, ...FRAME, background });
    const keys = generateNKeysBetween(null, null, elements.length);
    for (const [i, element] of elements.entries())
        writeElementInDoc(doc, { ...element, frameId: 'f1' }, keys[i], SLIDES_STYLE_DEFAULTS, `el-${i}`);
    const scene = sanitizeSceneHtml(readVectorFromDoc(doc));
    const media = [
        {
            name: 'pic.png',
            contentType: 'image/png',
            data: toTransferableBuffer(PIXEL_PNG.slice()),
            width: 1,
            height: 1,
        },
    ];
    const bytes = writePptx(scene, { title: 'Round trip.eigenslides', media, lost: () => {} });
    return { sent: scene.elements, deck: readPptx(bytes, { deck: scene.meta, maxMediaBytes: 1024 * 1024 }) };
}

function expectPx(found: number | undefined, wanted: number) {
    expect(Math.abs((found ?? Number.NaN) - wanted)).toBeLessThanOrEqual(1);
}

function expectDegrees(found: number | undefined, wanted: number) {
    const off = normalizeAngle((found ?? Number.NaN) - wanted);
    expect(Math.min(off, 360 - off)).toBeLessThanOrEqual(0.01);
}

test("a slide's notes come back as they were, marks, links, lists and an empty line included", () => {
    const notes =
        '<p>Say &lt;hello&gt; &amp; &quot;hi&quot; 👋</p><p></p><p><strong>All</strong> <em>of</em> <s>it</s> <a href="https://example.com/?a=1&amp;b=2"><u>here</u></a></p><ul><li><p>one</p><ul><li><p>deep</p></li></ul></li></ul><ol><li><p>first</p></li><li><p>second</p></li></ol>';
    expect(roundTrip([], '', notes).deck.slides[0].notes).toBe(notes);
});

describe('a deck exported and read back', () => {
    const { sent, deck } = roundTrip();
    const [slide] = deck.slides;
    const pairs = sent.map((element, i): [VectorElement, NewVectorElement] => [element, slide.elements[i]]);

    test('keeps one slide and every element, in order', () => {
        expect(deck.slides).toHaveLength(1);
        expect(slide.elements.map((found) => found.type)).toEqual(sent.map((element) => element.type));
        expect(deck.warnings).toEqual([]);
    });

    test('keeps each box, its turn and its corners', () => {
        for (const [element, found] of pairs) {
            expectPx(found.x, element.x);
            expectPx(found.y, element.y);
            expectPx(found.width, element.width);
            expectPx(found.height, element.height);
            expectDegrees(found.angle, element.angle);
            // An unpainted text box shows no corners, so it is written, and read back, straight.
            const plainRectangle = element.type === 'rectangle' && !element.autoFit;
            if (plainRectangle || element.type === 'diamond' || element.type === 'image')
                expect(found.corners).toBe(element.corners);
        }
    });

    test("keeps a gradient's angle on a box of any shape, and its end stops", () => {
        let gradients = 0;
        for (const [element, found] of pairs) {
            const fill = 'fill' in element ? parseFill(element.fill) : undefined;
            if (fill?.type !== 'gradient') continue;
            const back = parseFill(String(found.fill));
            expect(back.type).toBe('gradient');
            if (back.type !== 'gradient') continue;
            expectDegrees(back.angle, fill.angle);
            expect([back.from, back.to]).toEqual([fill.from, fill.to]);
            gradients++;
        }
        expect(gradients).toBe(5);
    });

    test('keeps a gradient background at its angle, and its end stops', () => {
        expect(slide.background).toEqual(BACKGROUND);
    });

    test("keeps a pie's angles, and each stroke's color, width and dash", () => {
        const [pie, back] = pairs[6];
        expect(back.type).toBe('pie');
        if (pie.type !== 'pie') throw new Error('not a pie');
        expectDegrees(back.startAngle, pie.startAngle);
        expectDegrees(back.sweepAngle, pie.sweepAngle);
        for (const [element, found] of pairs) {
            expect(found.strokeColor).toBe(element.strokeColor);
            expect(found.strokeStyle).toBe(element.strokeStyle);
            if (element.strokeColor !== 'transparent') expectPx(found.strokeWidth, element.strokeWidth);
        }
    });

    test('keeps which rectangles fit their text', () => {
        const fits = pairs.flatMap(([element, found]) =>
            element.type === 'rectangle' ? [[element.autoFit, found.autoFit === true]] : [],
        );
        expect(fits).toEqual([
            [false, false],
            [false, false],
            [false, false],
            [false, false],
            [true, true],
            [true, true],
        ]);
    });

    test('keeps a bottom-aligned text box a text box at its height, though its body does not grow the shape', () => {
        const title: NewVectorElement = {
            type: 'rectangle',
            autoFit: true,
            x: 40,
            y: 600,
            width: 800,
            height: 300,
            angle: 0,
            html: '<p>Title</p>',
            verticalAlign: 'bottom',
        };
        const [back] = roundTrip([title]).deck.slides[0].elements;
        expect(back).toMatchObject({ type: 'rectangle', autoFit: true, verticalAlign: 'bottom' });
        expectPx(back.height, 300);
    });

    test('keeps an empty painted text box a text box, and leaves out an empty one that paints nothing', () => {
        const empty = (fill: string): NewVectorElement => ({
            type: 'rectangle',
            autoFit: true,
            x: 40,
            y: 40,
            width: 400,
            height: 100,
            angle: 0,
            html: '',
            fill,
            corners: 'straight',
        });
        const back = roundTrip([empty(solidFill('#ffcc00')), empty(serializeFill(TRANSPARENT_FILL))]).deck.slides[0]
            .elements;
        expect(back).toHaveLength(1);
        expect(back[0]).toMatchObject({ type: 'rectangle', autoFit: true, fill: solidFill('#ffcc00') });
        expectPx(back[0].height, 100);
    });

    test('keeps rich text: its html, typography and box fields', () => {
        for (const [element, found] of pairs) {
            if (element.type !== 'rectangle' || !element.autoFit) continue;
            expect(found).toMatchObject({
                html: element.html,
                fontFamily: element.fontFamily,
                fontWeight: element.fontWeight,
                fontStyle: element.fontStyle,
                textDecoration: element.textDecoration,
                color: element.color,
                textAlign: element.textAlign,
                verticalAlign: element.verticalAlign,
                fill: element.fill,
            });
            expectPx(found.fontSize, element.fontSize);
            expectPx(found.padding, element.padding);
            expect(found.lineHeight).toBeCloseTo(element.lineHeight, 2);
            expect(found.letterSpacing).toBeCloseTo(element.letterSpacing, 2);
        }
    });

    test("keeps a line's points and an arrow's heads", () => {
        for (const [element, found] of pairs) {
            if (element.type !== 'arrow' && element.type !== 'line') continue;
            expect(found.points).toBe(element.points);
            if (element.type === 'arrow')
                expect(found).toMatchObject({
                    startArrowhead: element.startArrowhead,
                    endArrowhead: element.endArrowhead,
                });
        }
    });

    test("keeps a bordered text box's text inside its border, where the canvas draws it", () => {
        const bordered: NewVectorElement = {
            type: 'rectangle',
            autoFit: true,
            x: 100,
            y: 100,
            width: 400,
            height: 200,
            angle: 0,
            html: '<p>Boxed</p>',
            strokeColor: '#222222',
            strokeWidth: 4,
            padding: 12,
            corners: 'straight',
        };
        const [found] = roundTrip([bordered]).deck.slides[0].elements;
        expectPx(found.padding, 12);
    });

    test('keeps the text of each shape that holds it, in the same kind, with its typography and padding', () => {
        const text: VectorElementPatch = {
            html: '<p>In <strong>the</strong> shape</p>',
            fontFamily: 'Source Serif 4',
            fontSize: 32,
            fontStyle: 'italic',
            color: '#336699',
            textAlign: 'right',
            verticalAlign: 'bottom',
            padding: 14,
            strokeColor: '#222222',
            strokeWidth: 4,
            angle: 0,
        };
        const shapes: NewVectorElement[] = [
            { type: 'rectangle', x: 40, y: 40, width: 400, height: 200, corners: 'straight', ...text },
            { type: 'ellipse', x: 500, y: 40, width: 400, height: 200, ...text },
            { type: 'diamond', x: 1000, y: 40, width: 400, height: 200, corners: 'straight', ...text },
            { type: 'pie', x: 40, y: 400, width: 400, height: 200, startAngle: 0, sweepAngle: 270, ...text },
            {
                type: 'path',
                x: 500,
                y: 400,
                width: 400,
                height: 200,
                path: 'M 0 0 L 1 0 L 0.5 1 Z',
                closed: true,
                ...text,
            },
        ];
        const { sent, deck } = roundTrip(shapes);
        const back = deck.slides[0].elements;
        expect(back.map((found) => found.type)).toEqual(sent.map((element) => element.type));
        for (const [i, element] of sent.entries()) {
            if (!('html' in element)) throw new Error('no text');
            expect(back[i]).toMatchObject({
                html: element.html,
                fontFamily: element.fontFamily,
                fontStyle: element.fontStyle,
                color: element.color,
                textAlign: element.textAlign,
                verticalAlign: element.verticalAlign,
            });
            expectPx(back[i].fontSize, element.fontSize);
            expectPx(back[i].padding, element.padding);
        }
    });

    test('keeps the text of a closed path that paints nothing inside it', () => {
        const unpainted: NewVectorElement = {
            type: 'path',
            x: 100,
            y: 100,
            width: 400,
            height: 200,
            path: 'M 0 0 L 1 0 L 0.5 1 Z',
            closed: true,
            fill: serializeFill(TRANSPARENT_FILL),
            strokeColor: 'transparent',
            html: '<p>Unpainted</p>',
        };
        const back = roundTrip([unpainted]).deck.slides[0].elements;
        expect(back.map((found) => [found.type, found.html, found.strokeColor])).toEqual([
            ['path', '<p>Unpainted</p>', 'transparent'],
        ]);
        expect(parseFill(String(back[0].fill))).toEqual(TRANSPARENT_FILL);
    });

    test("keeps the slide's name, which no title gives it", () => {
        expect(roundTrip([], 'Agenda').deck.slides[0].name).toBe('Agenda');
    });

    test('keeps a picture and its bytes', () => {
        expect(deck.media).toHaveLength(1);
        expect(new Uint8Array(deck.media[0].data)).toEqual(PIXEL_PNG);
        expect(slide.elements.at(-1)).toMatchObject({ mediaName: deck.media[0].name, objectFit: 'fill' });
    });
});

describe('charts exported and read back', () => {
    const stacked = (row: 'column' | 'bar', stacking: ChartStacking, labelled: string[] = []) => {
        const spec = sampleChartSpec(row);
        return newChartSpecParts(withDataLabels({ ...spec, plots: { ...spec.plots, column: { stacking } } }, labelled));
    };
    const CHARTS: NewVectorElement[] = [
        sampleChartParts('column'),
        stacked('bar', 'stacked', ['s-1', 's-2', 's-3']),
        stacked('column', 'percent', ['s-2']),
        sampleChartParts('line'),
        sampleChartParts('pie', 'Source Serif 4'),
        stacked('bar', 'none'),
        stacked('column', 'stacked'),
        directedChartParts('bar', false),
        directedChartParts('column', true),
    ].map((parts, i) => ({
        type: 'chart',
        x: 40 + (i % 6) * 300,
        y: i < 6 ? 100 : 700,
        width: 280,
        height: 200,
        angle: 0,
        ...parts,
    }));
    // A look of its own, every field a chart part paints off the Slides default.
    CHARTS.push({
        ...CHARTS[0],
        y: 400,
        fill: solidFill('#fafaf0'),
        strokeColor: '#99887780',
        strokeWidth: 4,
        corners: 'straight',
        color: '#112233',
        axisColor: '#44556680',
        axisWidth: 3,
        seriesFillStyle: 'none',
        seriesStrokeWidth: 1.5,
    });
    // A line series of its own width, over thinner axes.
    CHARTS.push({ ...CHARTS[3], y: 400, x: 400, axisWidth: 1, seriesStrokeWidth: 3 });
    const { sent, deck } = roundTrip(CHARTS);
    const found = deck.slides[0].elements;
    // A series id is identity, not content, and the writer writes none.
    const specOf = (element: Record<string, unknown>) => {
        const { spec } = readChartSpec(element);
        return spec && seriesIdsByPlace(spec);
    };

    test('come back as the same charts, at their boxes, in their look', () => {
        expect(found.map((element) => element.type)).toEqual(sent.map(() => 'chart'));
        expect(deck.warnings).toEqual([]);
        for (const [i, element] of sent.entries()) {
            const back = found[i];
            const spec = specOf(element);
            expect(specOf(back)).toEqual(spec && axesOf(spec));
            for (const field of ['x', 'y', 'width', 'height'] as const) expectPx(back[field], element[field]);
            if (element.type !== 'chart') continue;
            const { color, fill, strokeColor, corners, seriesFillStyle } = element;
            expect(back).toMatchObject({ color, fill, strokeColor, corners, seriesFillStyle });
            for (const field of ['strokeWidth', 'seriesStrokeWidth'] as const) expectPx(back[field], element[field]);
            // A pie has no axis line to carry the axis look, so it comes back flat.
            const axes = spec?.chart.type === 'pie' ? FLAT_CHART_LOOK : element;
            expect(back.axisColor).toBe(axes.axisColor);
            expectPx(back.axisWidth, axes.axisWidth);
        }
    });
});

// A path's numbers, each within 0.0001 of the unit box's.
function expectPath(found: unknown, wanted: string) {
    const tokens = (path: string) => path.split(' ');
    const [back, sent] = [tokens(String(found)), tokens(wanted)];
    expect(back.map((token) => /[A-Z]/.test(token) && token)).toEqual(
        sent.map((token) => /[A-Z]/.test(token) && token),
    );
    for (const [i, token] of sent.entries())
        if (!/[A-Z]/.test(token)) expect(Math.abs(Number(back[i]) - Number(token))).toBeLessThanOrEqual(0.0001);
}

describe('paths exported and read back', () => {
    const solid = serializeFill({ type: 'solid', color: '#336699', style: 'solid' });
    const PATHS: NewVectorElement[] = [
        {
            type: 'path',
            x: 100,
            y: 100,
            width: 400,
            height: 300,
            angle: 10,
            // Clockwise, its hole the other way round, as the reader winds a contour inside another.
            path: 'M 0 0 L 1 0 C 1 0.3333 1.05 0.6667 1 1 L 0 1 Z M 0.25 0.25 Q 0.2 0.5 0.25 0.75 L 0.75 0.75 L 0.75 0.25 Z',
            closed: true,
            fill: solid,
            strokeColor: '#222222',
            strokeWidth: 3,
            strokeStyle: 'dashed',
        },
        {
            type: 'path',
            x: 600,
            y: 100,
            width: 300,
            height: 120,
            angle: 0,
            path: 'M 0 0 C 0.3 1 0.7 1 1 0 L 1 0.5',
            closed: false,
            strokeColor: '#c0504d',
            strokeWidth: 2,
        },
        {
            type: 'path',
            x: 1000,
            y: 100,
            width: 200,
            height: 400,
            angle: 0,
            path: 'M 0.5 0 L 1 1 L 0 1 Z',
            closed: true,
            fill: gradient('#ff0000', '#0000ff', 60),
        },
    ];
    const ROUNDED: NewVectorElement[] = [
        { type: 'diamond', x: 100, y: 600, width: 300, height: 200, angle: 0, corners: 'curved', fill: solid },
        {
            type: 'rectangle',
            autoFit: true,
            x: 600,
            y: 600,
            width: 400,
            height: 200,
            angle: 0,
            html: '<p>Rounded</p>',
            corners: 'curved',
            fill: solid,
        },
    ];
    const { sent, deck } = roundTrip([...PATHS, ...ROUNDED]);
    const [slide] = deck.slides;

    test('come back as paths of the same geometry, box, paint and stroke', () => {
        expect(deck.warnings).toEqual([]);
        for (const [i, element] of sent.slice(0, PATHS.length).entries()) {
            const found = slide.elements[i];
            if (element.type !== 'path') throw new Error('not a path');
            expect(found).toMatchObject({
                type: 'path',
                closed: element.closed,
                strokeColor: element.strokeColor,
                strokeStyle: element.strokeStyle,
            });
            expectPath(found.path, element.path);
            for (const field of ['x', 'y', 'width', 'height'] as const) expectPx(found[field], element[field]);
            expectDegrees(found.angle, element.angle);
            if (element.strokeColor !== 'transparent') expectPx(found.strokeWidth, element.strokeWidth);
            const [fill, back] = [parseFill(element.fill), parseFill(String(found.fill))];
            if (fill.type === 'gradient' && back.type === 'gradient') {
                expectDegrees(back.angle, fill.angle);
                expect([back.from, back.to]).toEqual([fill.from, fill.to]);
            } else expect(back).toEqual(element.closed ? fill : TRANSPARENT_FILL);
        }
    });

    test('a rounded diamond and a painted rounded text box, which the writer draws as custGeom, come back as paths', () => {
        const [diamond, box, text] = slide.elements.slice(PATHS.length);
        expect(slide.elements).toHaveLength(PATHS.length + 3);
        expect(diamond).toMatchObject({ type: 'path', closed: true, fill: solid });
        expect(String(diamond.path)).toMatch(/^M [^MZ]* C [^MZ]* Z$/);
        // The writer marks the text box txBox, so its text comes back in a text box on top of its path.
        expect(box).toMatchObject({ type: 'path', closed: true, fill: solid });
        expect(box.html).toBeUndefined();
        expect(text).toMatchObject({ type: 'rectangle', autoFit: true, html: '<p>Rounded</p>' });
        for (const [found, element] of [
            [diamond, ROUNDED[0]],
            [box, ROUNDED[1]],
            [text, ROUNDED[1]],
        ] as const) {
            expectPx(found.x, Number(element.x));
            expectPx(found.width, Number(element.width));
        }
    });

    test("a painted text box with the deck's default corners keeps its text in a text box", () => {
        const painted: NewVectorElement = {
            type: 'rectangle',
            autoFit: true,
            x: 100,
            y: 100,
            width: 600,
            height: 200,
            html: '<p>Hello</p>',
            fill: solid,
        };
        const { sent, deck } = roundTrip([painted]);
        expect(sent[0]).toMatchObject({ corners: 'curved' });
        expect(deck.slides[0].elements.map((found) => [kindOf(found), found.html])).toEqual([
            ['path', undefined],
            ['text', '<p>Hello</p>'],
        ]);
    });
});

describe("a shape's overlapping paths imported, exported and read back", () => {
    test('are a path element each, so a reader filling each a:path even-odd still fills both', () => {
        // A wall and a brick on it, painting alike.
        const rect = (from: number, to: number) =>
            `<a:path w="10" h="10"><a:moveTo><a:pt x="${from}" y="${from}"/></a:moveTo><a:lnTo><a:pt x="${to}" y="${from}"/></a:lnTo><a:lnTo><a:pt x="${to}" y="${to}"/></a:lnTo><a:lnTo><a:pt x="${from}" y="${to}"/></a:lnTo><a:close/></a:path>`;
        const geometry = `<a:custGeom><a:avLst/><a:gdLst/><a:pathLst>${rect(0, 10)}${rect(2, 4)}</a:pathLst></a:custGeom>`;
        const shapes = sp({ xfrm: box(100, 100, 200, 200), spPr: `${geometry}${solid('993300')}` });
        const imported = readPptx(buildPptx({ slides: [{ shapes }] }), { maxMediaBytes: 1024 * 1024 });
        const { deck } = roundTrip(imported.slides[0].elements);
        const back = deck.slides[0].elements;
        expect(back.map((found) => [found.type, String(found.path).split('M').length - 1])).toEqual([
            ['path', 1],
            ['path', 1],
        ]);
        for (const found of back)
            expect(parseFill(String(found.fill))).toMatchObject({ type: 'solid', color: '#993300' });
    });
});

// A bent or curved connector comes in as an arrow, which the writer writes as a freeform with its line ends once it
// has more than two points, and that freeform reads back as the arrow.
describe('connectors imported, exported and read back', () => {
    test('keep their kind, points, pins and heads', () => {
        const ln = `<a:ln w="25400">${solid('0000FF')}<a:headEnd type="oval"/><a:tailEnd type="triangle"/></a:ln>`;
        const shapes = [
            cxn({ xfrm: box(100, 100, 200, 100), geom: 'bentConnector3', ln }),
            cxn({ xfrm: box(100, 300, 200, 100, ' rot="5400000"'), geom: 'bentConnector4', ln }),
            cxn({ xfrm: box(400, 100, 200, 100), geom: 'bentConnector2', ln }),
            cxn({ xfrm: box(400, 300, 200, 100, ' rot="1800000"'), geom: 'bentConnector3', ln }),
            cxn({ xfrm: box(700, 100, 400, 200), geom: 'curvedConnector3', ln }),
            cxn({ xfrm: box(700, 400, 400, 200, ' flipV="1"'), geom: 'curvedConnector5', ln }),
        ].join('');
        const imported = readPptx(buildPptx({ slides: [{ shapes }] }), { maxMediaBytes: 1024 * 1024 }).slides[0]
            .elements;
        const { deck } = roundTrip(imported);
        const back = deck.slides[0].elements;
        const kind = (found: NewVectorElement) => [
            found.type,
            found.elbow,
            found.roundness,
            found.startArrowhead,
            found.endArrowhead,
            parseFixedSegments(String(found.fixedSegments)).segments.map((segment) => segment.index),
        ];
        expect(imported.map(kind)).toEqual([
            ['arrow', true, 'sharp', 'circle', 'triangle', [2]],
            ['arrow', true, 'sharp', 'circle', 'triangle', [2, 3]],
            ['arrow', false, 'sharp', 'circle', 'triangle', []],
            ['arrow', false, 'sharp', 'circle', 'triangle', []],
            ['arrow', false, 'round', 'circle', 'triangle', []],
            ['arrow', false, 'round', 'circle', 'triangle', []],
        ]);
        expect(back.map(kind)).toEqual(imported.map(kind));
        // Each point on the slide comes back within the path's precision, a ten-thousandth of its box.
        const onSlide = (found: NewVectorElement) =>
            parsePoints(String(found.points)).map((point) => ({
                x: (found.x ?? 0) + point.x,
                y: (found.y ?? 0) + point.y,
            }));
        for (const [i, found] of back.entries()) {
            const [points, sent] = [onSlide(found), onSlide(imported[i])];
            expect(points).toHaveLength(sent.length);
            for (const [j, point] of points.entries()) {
                expect(point.x).toBeCloseTo(sent[j].x, 1);
                expect(point.y).toBeCloseTo(sent[j].y, 1);
            }
        }
        expect(deck.warnings).toEqual([]);
    });
});

// The pptx writes a SmartArt graphic as the plain shapes it came in as.
describe('a SmartArt graphic imported, exported and read back', () => {
    test('comes back as the same shapes, at the same boxes', () => {
        const drawing = [
            dspSp({
                xfrm: box(20, 10, 200, 100),
                geom: 'roundRect',
                spPr: scheme('accent1'),
                text: para('President'),
                txXfrm: textBox(30, 20, 180, 80),
            }),
            dspSp({ xfrm: box(300, 10, 200, 100), geom: 'hexagon', spPr: scheme('accent2') }),
        ].join('');
        const diagram = smartArt([100, 50, 600, 400], { drawing });
        const imported = readPptx(
            buildPptx({
                slides: [{ shapes: diagram.shapes, rels: diagram.rels }],
                types: diagram.types,
                files: diagram.files,
            }),
            { maxMediaBytes: 1024 * 1024 },
        ).slides[0].elements;
        const back = roundTrip(imported).deck.slides[0].elements;
        const shape = (found: NewVectorElement) => [
            found.type,
            found.html,
            found.x,
            found.y,
            found.width,
            found.height,
        ];
        expect(imported.map(kindOf)).toEqual(['rectangle', 'text', 'path']);
        expect(back.map(shape)).toEqual(imported.map(shape));
    });
});

// A picture's border is its own a:ln, as PowerPoint writes one, so it comes back on the picture and not as a shape.
describe('a bordered picture exported and read back', () => {
    test('is one picture with its border', () => {
        const picture: NewVectorElement = {
            type: 'image',
            x: 100,
            y: 100,
            width: 320,
            height: 180,
            angle: 0,
            mediaName: 'pic.png',
            objectFit: 'fill',
            strokeColor: '#c0504d',
            strokeWidth: 4,
            strokeStyle: 'dashed',
        };
        const back = roundTrip([picture]).deck.slides[0].elements;
        expect(back.map((found) => found.type)).toEqual(['image']);
        expect(back[0]).toMatchObject({ strokeColor: '#c0504d', strokeWidth: 4, strokeStyle: 'dashed' });
    });

    // PowerPoint and LibreOffice draw a line 0 wide as a hairline, in its color.
    test('a line 0 wide reads as the thinnest stroke, and comes back as it', () => {
        const shapes = sp({
            xfrm: box(100, 100, 200, 100),
            geom: 'rect',
            spPr: `${solid('993300')}<a:ln w="0">${solid('00305e')}</a:ln>`,
        });
        const [first] = readPptx(buildPptx({ slides: [{ shapes }] }), { maxMediaBytes: 1024 * 1024 }).slides[0]
            .elements;
        const [back] = roundTrip([first]).deck.slides[0].elements;
        expect(first).toMatchObject({ strokeColor: '#00305e', strokeWidth: 1 });
        expect(back?.strokeColor).toBe('#00305e');
        expect(back?.strokeWidth).toBeCloseTo(1, 3);
    });

    // A crafted width past what the schema allows reads as the default line, not as a stroke wider than the slide.
    test('a line wider than the schema allows reads as the default width', () => {
        const read = (w: string) => {
            const shapes = sp({
                xfrm: box(100, 100, 200, 100),
                geom: 'rect',
                spPr: `${solid('993300')}<a:ln w="${w}">${solid('00305e')}</a:ln>`,
            });
            return readPptx(buildPptx({ slides: [{ shapes }] }), { maxMediaBytes: 1024 * 1024 }).slides[0].elements[0];
        };
        const automatic = read('')?.strokeWidth;
        expect(read('1e300')?.strokeWidth).toBe(automatic);
        expect(read('99999999')?.strokeWidth).toBe(automatic);
        expect(read('12700')?.strokeWidth).not.toBe(automatic);
    });
});

// A fitted picture is one picture in its own box, cropped with a centered srcRect: negative past the picture to contain
// it, positive into it to cover. PowerPoint has no fit, so it reads back as a crop that draws the same.
describe('a contained or covered picture exported and read back', () => {
    const fitted: NewVectorElement = {
        type: 'image',
        x: 100,
        y: 100,
        width: 320,
        height: 180,
        angle: 0,
        mediaName: 'pic.png',
        objectFit: 'contain',
    };

    test('is one picture in its box, with its border', () => {
        const sent: NewVectorElement[] = [
            fitted,
            { ...fitted, x: 600, strokeColor: '#c0504d', strokeWidth: 4, strokeStyle: 'solid' },
        ];
        const back = roundTrip(sent).deck.slides[0].elements;
        expect(back.map((found) => [found.type, found.objectFit, found.strokeColor])).toEqual([
            ['image', 'fill', 'transparent'],
            ['image', 'fill', '#c0504d'],
        ]);
        for (const [i, found] of back.entries()) {
            expectPx(found.x, Number(sent[i].x));
            expectPx(found.y, 100);
            expectPx(found.width, 320);
            expectPx(found.height, 180);
        }
    });

    // The square picture is narrower than a wide box and wider than a tall one, so each fit crops both axes in turn.
    test('contain and cover on either axis come back as the crop that draws them', () => {
        const tall = { width: 180, height: 320 };
        const sent: NewVectorElement[] = [
            fitted,
            { ...fitted, ...tall, x: 500 },
            { ...fitted, x: 800, objectFit: 'cover' },
            { ...fitted, ...tall, x: 1200, objectFit: 'cover' },
        ];
        const back = roundTrip(sent).deck.slides[0].elements;
        expect(back.map((found) => found.crop)).toEqual([
            '-0.38889 0 -0.38889 0',
            '0 -0.38889 0 -0.38889',
            '0 0.21875 0 0.21875',
            '0.21875 0 0.21875 0',
        ]);
        for (const [i, found] of back.entries()) {
            expectPx(found.width, Number(sent[i].width));
            expectPx(found.height, Number(sent[i].height));
        }
    });

    // A picture that already has its box's aspect draws the same stretched, so the export writes no crop to read.
    test('whose aspect matches its box comes back as fill', () => {
        const back = roundTrip([{ ...fitted, width: 200, height: 200 }]).deck;
        expect(back.slides[0].elements.map((found) => [found.objectFit, found.crop])).toEqual([['fill', '']]);
        expect(back.warnings).toEqual([]);
    });
});

describe('a cropped, flipped picture exported and read back', () => {
    const cropped: NewVectorElement = {
        type: 'image',
        x: 100,
        y: 100,
        width: 320,
        height: 180,
        angle: 30,
        mediaName: 'pic.png',
        objectFit: 'fill',
        crop: '-0.00116 0.20036 0.24111 0.00301',
    };

    test.each([
        ['as it was', { flipH: true }, { flipH: true, angle: 30 }],
        ['with a vertical flip as a horizontal one half a turn round', { flipV: true }, { flipH: true, angle: 210 }],
    ])('comes back %s', (_, flips, expected) => {
        const { slides, warnings } = roundTrip([{ ...cropped, ...flips }]).deck;
        const [back] = slides[0].elements;
        expect([back.crop, back.flipH, Math.round(Number(back.angle))]).toEqual([
            String(cropped.crop),
            expected.flipH,
            expected.angle,
        ]);
        expect(warnings).toEqual([]);
    });
});

// The canvas fills only a looping line, but a two-point one keeps the fill it holds, as a connector's spPr does.
describe('a two-point line exported and read back', () => {
    test('keeps its fill', () => {
        const line: NewVectorElement = {
            type: 'line',
            x: 100,
            y: 100,
            width: 300,
            height: 200,
            angle: 0,
            points: twoPoints(300, 200),
            strokeColor: '#233a75',
            fill: serializeFill({ type: 'solid', color: '#70ad47', style: 'solid' }),
        };
        const back = roundTrip([line]).deck.slides[0].elements;
        expect(back.map((found) => [found.type, parseFill(String(found.fill))])).toEqual([
            ['line', { type: 'solid', color: '#70ad47', style: 'solid' }],
        ]);
    });
});
