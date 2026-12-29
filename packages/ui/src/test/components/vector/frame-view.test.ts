import { describe, expect, test } from 'bun:test';
import type { VectorFrame, VectorShapeElement } from '@workspace/lib/vector';
import {
    DEFAULT_ELEMENT_PROPS,
    DEFAULT_SCENE_META,
    DEFAULT_SHAPE_TEXT_PROPS,
    slideExtent,
    solidFill,
    textualDefaults,
    VECTOR_STYLE_DEFAULTS,
} from '@workspace/lib/vector';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FrameView, frameTileWidth, sameThumbnail } from '../../../components/vector/frame-view';

const frame = (over: Partial<VectorFrame> = {}): VectorFrame => ({
    id: 'f1',
    index: 'a0',
    name: 'Slide 1',
    ...slideExtent(DEFAULT_SCENE_META),
    background: '',
    notes: '',
    ...over,
});

const rect = (over: Partial<VectorShapeElement> = {}): VectorShapeElement => ({
    ...DEFAULT_ELEMENT_PROPS,
    ...textualDefaults(VECTOR_STYLE_DEFAULTS, DEFAULT_SHAPE_TEXT_PROPS),
    roughness: 1,
    id: 'r1',
    type: 'rectangle',
    autoFit: false,
    fill: solidFill('#dddddd'),
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    angle: 0,
    seed: 1,
    index: 'a0',
    corners: 'straight',
    frameId: 'f1',
    ...over,
});

describe('FrameView', () => {
    test('the page keeps the frame aspect ratio and paints the frame background', () => {
        const html = renderToStaticMarkup(
            createElement(FrameView, { frame: frame({ background: solidFill('#ff0000') }), elements: [] }),
        );
        expect(html).toContain('aspect-ratio:1920/1080');
        expect(html).toContain('background-color:#ff0000');
    });

    test('the page clips what overhangs it and swallows pointer events unless interactive', () => {
        const props = { frame: frame(), elements: [rect()] };
        expect(renderToStaticMarkup(createElement(FrameView, props))).toContain('pointer-events-none');
        expect(renderToStaticMarkup(createElement(FrameView, { ...props, interactive: true }))).not.toContain(
            'pointer-events-none',
        );
        expect(renderToStaticMarkup(createElement(FrameView, props))).toContain('overflow-hidden');
    });

    test('the scaled page is sized in frame pixels, so its contents are authored at frame scale', () => {
        const html = renderToStaticMarkup(createElement(FrameView, { frame: frame(), elements: [] }));
        expect(html).toContain('width:1920px');
        expect(html).toContain('height:1080px');
    });
});

// The tile's width is a share of its column's, and its height follows from the page's shape.
describe('frameTileWidth', () => {
    test.each([
        ['a 16:9 page fills the column', 1080, undefined, 100],
        ['a 4:3 page fills it', 1440, undefined, 100],
        ['a 9:16 page is as tall as the column is wide', 3413.33, undefined, 56.25],
        ['a 1:4 page too', 7680, undefined, 25],
        ['a very wide page fills it', 171.43, undefined, 100],
        ['a 4:3 page fills it at the height of a 4:3 one', 1440, 3 / 4, 100],
        ['a square page is held to that height', 1920, 3 / 4, 75],
    ])('%s', (_, height, tallest, share) => {
        expect(Number.parseFloat(frameTileWidth(frame({ height }), tallest))).toBeCloseTo(share, 2);
    });
});

describe('sameThumbnail', () => {
    const base = { frame: frame(), elements: [rect()], index: 0, active: false, onSelect: () => undefined };

    test('the same slice and the same frame skip the re-render', () => {
        expect(sameThumbnail(base, { ...base, elements: [...base.elements] })).toBe(true);
    });

    test('a re-materialised element in this frame re-renders', () => {
        expect(sameThumbnail(base, { ...base, elements: [rect()] })).toBe(false);
    });

    test('an added or removed element re-renders', () => {
        expect(sameThumbnail(base, { ...base, elements: [] })).toBe(false);
    });

    test('the rail state re-renders: position, activation, a search hit', () => {
        expect(sameThumbnail(base, { ...base, index: 1 })).toBe(false);
        expect(sameThumbnail(base, { ...base, active: true })).toBe(false);
        expect(sameThumbnail(base, { ...base, matched: true })).toBe(false);
        expect(sameThumbnail(base, { ...base, tallest: 3 / 4 })).toBe(false);
    });

    test('a repainted frame background re-renders', () => {
        expect(sameThumbnail(base, { ...base, frame: frame({ background: solidFill('#123456') }) })).toBe(false);
    });

    test('a new slide size re-renders, so an empty slide takes the new shape too', () => {
        const empty = { ...base, elements: [] };
        expect(sameThumbnail(empty, { ...empty, frame: frame({ height: 1440 }) })).toBe(false);
        expect(sameThumbnail(empty, { ...empty, frame: frame({ width: 1280 }) })).toBe(false);
    });

    test('a fresh select handler re-renders, so the row cannot activate a stale slide', () => {
        expect(sameThumbnail(base, { ...base, onSelect: () => undefined })).toBe(false);
    });
});
