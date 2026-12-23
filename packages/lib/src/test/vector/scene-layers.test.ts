import { describe, expect, test } from 'bun:test';
import { ELEMENT_KINDS, richTextCssText, VECTOR_STYLE_DEFAULTS } from '../../vector/kinds';
import { readElementFromFields } from '../../vector/read-vector';
import {
    layerBoxCss,
    layerContent,
    layerInnerHtml,
    layerPrintCss,
    RICH_TEXT_CLASS,
    sceneLayers,
} from '../../vector/scene-layers';
import type { VectorArrowElement, VectorElement, VectorImageElement } from '../../vector/types';
import { DEFAULT_ARROW_PROPS, DEFAULT_ELEMENT_PROPS } from '../../vector/types';
import { arrow, chart, ellipse, image, linear, path, pie, scene, shape, textBox } from './element-factories';

// The one layer a scene of a single element makes, or null when its content renders nothing.
const layerOf = (el: VectorElement, opts: Parameters<typeof sceneLayers>[1] = {}) =>
    sceneLayers(scene([el]), opts)[0] ?? null;

describe('sceneLayers', () => {
    test('orders by fractional index and carries the element box and opacity', () => {
        const layers = sceneLayers(
            scene([
                shape({ id: 'b', type: 'rectangle', index: 'a1', x: 5, y: 6, angle: 15, opacity: 40 }),
                shape({ id: 'a', type: 'ellipse', index: 'a0' }),
            ]),
        );
        expect(layers.map((l) => l.id)).toEqual(['a', 'b']);
        expect(layers[1].box).toEqual({ x: 5, y: 6, width: 100, height: 60, angle: 15 });
        expect(layers[1].opacity).toBe(40);
    });

    test('svg content is the UNPOSITIONED fragment — the box carries the position', () => {
        const layers = sceneLayers(scene([shape({ id: 'a', type: 'rectangle', x: 30, y: 40, angle: 25 })]));
        const content = layers[0].content;
        expect(!('html' in content) && content.svg).not.toContain('translate(');
        expect(!('html' in content) && content.svg).not.toContain('rotate(');
    });

    test('rich text is the only html content, with its box style', () => {
        const layers = sceneLayers(scene([textBox({ id: 't', html: '<p>hi</p>' })]));
        const content = layers[0].content;
        expect('html' in content && content.html).toBe('<p>hi</p>');
        expect('html' in content && content.style).toContain('font-family');
    });

    test('the inset rides the box style, and only when the box has one', () => {
        // Unbordered, so the inset is the user's padding alone (a drawn border adds its width to it).
        const box = { id: 't', html: '<p>hi</p>', strokeColor: 'transparent' };
        const padded = sceneLayers(scene([textBox({ ...box, padding: 12 })]))[0].content;
        expect('html' in padded && padded.style).toContain('padding:12px;box-sizing:border-box');
        const plain = sceneLayers(scene([textBox(box)]))[0].content;
        expect('html' in plain && plain.style).not.toContain('padding');
    });

    test('frame mode returns that frame’s elements only, already frame-relative', () => {
        const framed = {
            ...scene([
                shape({ id: 'in', type: 'rectangle', frameId: 'f1', x: 12, y: 13 }),
                shape({ id: 'out', type: 'rectangle', frameId: 'f2' }),
                shape({ id: 'loose', type: 'rectangle' }),
            ]),
            frames: [{ id: 'f1', index: 'a0', name: '', width: 1920, height: 1080, background: '' }],
        };
        const layers = sceneLayers(framed, { frameId: 'f1' });
        expect(layers.map((l) => l.id)).toEqual(['in']);
        expect(layers[0].box.x).toBe(12);
    });

    test('no frameId is the whole canvas, framed elements included', () => {
        const layers = sceneLayers(
            scene([
                shape({ id: 'framed', type: 'rectangle', frameId: 'f1' }),
                shape({ id: 'loose', type: 'rectangle', index: 'a1' }),
            ]),
        );
        expect(layers.map((l) => l.id)).toEqual(['framed', 'loose']);
    });

    test('an image is a layer with or without its media — unresolved it draws a placeholder', () => {
        const img: VectorImageElement = {
            ...DEFAULT_ELEMENT_PROPS,
            id: 'img',
            type: 'image',
            x: 0,
            y: 0,
            width: 40,
            height: 40,
            angle: 0,
            index: 'a0',
            corners: 'straight',
            objectFit: 'contain',
            crop: '',
            flipH: false,
            flipV: false,
            mediaName: 'pic.png',
        };
        const pending = sceneLayers(scene([img]));
        expect(pending.map((l) => l.id)).toEqual(['img']);
        expect(!('html' in pending[0].content) && pending[0].content.svg).not.toContain('<image');
        const resolved = sceneLayers(scene([img]), { resolveMedia: () => 'data:image/png;base64,AAA' });
        expect(resolved.map((l) => l.id)).toEqual(['img']);
        expect(!('html' in resolved[0].content) && resolved[0].content.svg).toContain(
            'href="data:image/png;base64,AAA"',
        );
    });

    test('an elbow arrow renders through its scene-derived route, not its stored endpoints', () => {
        const elbow: VectorArrowElement = {
            ...DEFAULT_ELEMENT_PROPS,
            roughness: 1,
            seed: 0,
            ...DEFAULT_ARROW_PROPS,
            id: 'ar',
            type: 'arrow',
            x: 100,
            y: 30,
            width: 200,
            height: 160,
            angle: 0,
            index: 'a2',
            points: '[[0,0],[200,160]]',
            startBinding: '{"elementId":"a","fixedPoint":[1,0.5]}',
            endBinding: '{"elementId":"b","fixedPoint":[0,0.5]}',
            elbow: true,
        };
        const layers = sceneLayers(
            scene([
                shape({ id: 'a', type: 'rectangle', index: 'a0' }),
                shape({ id: 'b', type: 'rectangle', index: 'a1', x: 300, y: 200 }),
                elbow,
            ]),
        );
        const content = layers[2].content;
        // Rendered without the scene there is no route to derive, so the same arrow draws differently.
        const unrouted = layerContent(elbow);
        expect(!('html' in content) && content.svg).not.toBe(unrouted && !('html' in unrouted) && unrouted.svg);
        expect(layers[2].box).toEqual({ x: 100, y: 30, width: 200, height: 160, angle: 0 });
    });

    test('an empty scene is no layers, not a throw', () => {
        expect(sceneLayers(scene([]))).toEqual([]);
    });
});

describe('a single element layer', () => {
    test('places one element and returns unpositioned content', () => {
        const el = shape({ id: 'r1', type: 'rectangle', x: 12, y: 34, width: 100, height: 50, angle: 30, opacity: 60 });
        const layer = layerOf(el);
        expect(layer).not.toBeNull();
        expect(layer?.box).toEqual({ x: 12, y: 34, width: 100, height: 50, angle: 30 });
        expect(layer?.opacity).toBe(60);
        // The fragment must NOT carry the placing transform — the box does.
        expect(layer && !('html' in layer.content) && layer.content.svg).not.toContain('translate(12 34)');
    });

    // The live canvas keeps an element's body across a move on the strength of this (ElementLayer).
    test('every kind draws the same body wherever the element is placed, turned or faded', () => {
        const kinds: VectorElement[] = [
            shape({ id: 'r', type: 'rectangle' }),
            shape({ id: 'd', type: 'diamond' }),
            ellipse({ id: 'e' }),
            pie({ id: 'p' }),
            chart({ id: 'c' }),
            image({ id: 'i', mediaName: 'a.png' }),
            textBox({ id: 't', html: '<p>hi</p>' }),
            linear({ id: 'f', type: 'freedraw' }),
            linear({ id: 'l', type: 'line' }),
            arrow({ id: 'a' }),
        ];
        const resolveMedia = (name: string) => `/media/${name}`;
        for (const el of kinds) {
            const moved = { ...el, x: 210, y: -35, angle: 40, opacity: 30 };
            expect(layerContent(moved, { resolveMedia })).toEqual(layerContent(el, { resolveMedia }));
        }
    });

    test('an element whose content renders nothing is not a layer', () => {
        const img: VectorImageElement = {
            ...DEFAULT_ELEMENT_PROPS,
            ...ELEMENT_KINDS.image.defaults(VECTOR_STYLE_DEFAULTS),
            id: 'i1',
            type: 'image',
            x: 0,
            y: 0,
            width: 40,
            height: 40,
            angle: 0,
            index: 'a0',
            mediaName: '',
            strokeColor: 'transparent',
        };
        expect(layerOf(img, { resolveMedia: () => null })).toBeNull();
    });

    test('layers come in index order, scoped to the frame when one is given', () => {
        const framed = scene([
            shape({ id: 'a', type: 'rectangle', index: 'a1', frameId: 'f1' }),
            shape({ id: 'b', type: 'rectangle', index: 'a0', frameId: 'f1' }),
            shape({ id: 'c', type: 'rectangle', index: 'a2' }),
        ]);
        expect(sceneLayers(framed, { frameId: 'f1' }).map((l) => l.id)).toEqual(['b', 'a']);
        expect(sceneLayers(framed).map((l) => l.id)).toEqual(['b', 'a', 'c']);
    });

    test('an unpainted rich-text box is the styled div alone', () => {
        const html = layerInnerHtml({ html: '<p>hi</p>', style: 'color:#111;width:100%', svg: '' });
        expect(html).toBe(`<div class="${RICH_TEXT_CLASS}" style="color:#111;width:100%"><p>hi</p></div>`);
    });

    test('a painted box draws its backdrop first, and the text div stacks above it', () => {
        const html = layerInnerHtml({ html: '<p>hi</p>', style: 'color:#111', svg: '<path d="M0 0"/>' });
        expect(html.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(html).toContain('<path d="M0 0"/>');
        expect(html).toContain(`</svg><div class="${RICH_TEXT_CLASS}" style="color:#111;position:relative">`);
    });

    test('a rich-text body carries the shared class, so lists and quotes are styled', () => {
        const layer = layerOf(textBox({ id: 't', html: '<ul><li>one</li></ul>' }));
        expect(layer).not.toBeNull();
        const html = layer === null ? '' : layerInnerHtml(layer.content);
        expect(html).toContain(`<div class="${RICH_TEXT_CLASS}" style="`);
        expect(html).toContain('<ul><li>one</li></ul>');
    });

    test('a shape with text draws its own shape with the styled text div over it', () => {
        for (const bare of [
            shape({ id: 'r', type: 'rectangle' }),
            shape({ id: 'd', type: 'diamond' }),
            ellipse({ id: 'e' }),
            pie({ id: 'p' }),
            path({ id: 'c' }),
        ]) {
            const el = { ...bare, html: '<p>label</p>' };
            const drawn = layerContent(bare);
            const svg = drawn && !('html' in drawn) ? drawn.svg : 'no shape';
            expect({ type: el.type, content: layerContent(el) }).toEqual({
                type: el.type,
                content: { html: '<p>label</p>', style: richTextCssText(el), svg },
            });
        }
        const layer = layerOf(shape({ id: 'r', type: 'rectangle', html: '<p>label</p>' }));
        const html = layer === null ? '' : layerInnerHtml(layer.content);
        expect(html).toStartWith('<svg');
        expect(html).toContain(`</svg><div class="${RICH_TEXT_CLASS}" style="`);
    });

    test('an open path with stored text draws its stroke alone', () => {
        const stored = { ...path({ id: 'o', path: 'M 0 0 L 1 1', closed: false }), html: '<p>hidden</p>' };
        const el = readElementFromFields(new Map(Object.entries(stored)));
        const content = el && layerContent(el);
        expect(content !== null && !('html' in content)).toBe(true);
    });

    test('an svg body carries no rich-text wrapper', () => {
        const layer = layerOf(shape({ id: 'r', type: 'rectangle' }));
        expect(layer === null ? '' : layerInnerHtml(layer.content)).not.toContain(RICH_TEXT_CLASS);
    });

    test('layerInnerHtml escapes the style attribute', () => {
        expect(layerInnerHtml({ html: '', style: 'font-family:"x"', svg: '' })).toContain('font-family:&quot;x&quot;');
    });

    test('layerInnerHtml gives an svg fragment the viewport a DOM host mounts it in', () => {
        const html = layerInnerHtml({ svg: '<path d="M0 0"/>' });
        expect(html.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        expect(html).toContain('min-width:1px');
        expect(html).toContain('overflow:visible');
        expect(html).toContain('<path d="M0 0"/>');
    });
});

// One definition of the layer box, so the live canvas and the compositor that prints the same
// drawing cannot drift: the compositor serializes these declarations into a style attribute and the
// canvas hands the very same values to React.
describe('layerBoxCss', () => {
    const box = { x: 12.5, y: -3.25, width: 40, height: 20, angle: 0 };

    test('the origin rides in a translate, never in left/top', () => {
        expect(layerBoxCss({ box, opacity: 100 })).toEqual({
            width: '40px',
            height: '20px',
            transform: 'translate(12.5px,-3.25px)',
        });
    });

    test('rotation composes after the translate, on the default box-centre origin', () => {
        expect(layerBoxCss({ box: { ...box, angle: 30 }, opacity: 100 }).transform).toBe(
            'translate(12.5px,-3.25px) rotate(30deg)',
        );
    });

    test('opacity rides on the layer, and only below full', () => {
        expect(layerBoxCss({ box, opacity: 40 }).opacity).toBe('0.4');
        expect(layerBoxCss({ box, opacity: 100 }).opacity).toBeUndefined();
    });

    test('every length is rounded to two decimals, so a float box serializes identically twice', () => {
        expect(
            layerBoxCss({ box: { x: 1.23456, y: 0, width: 9.87654, height: 1, angle: 7.777 }, opacity: 100 }),
        ).toEqual({ width: '9.88px', height: '1px', transform: 'translate(1.23px,0px) rotate(7.78deg)' });
    });
});

// The PDF's box: WeasyPrint lays a page out ignoring transforms, so the origin is top and left there.
describe('layerPrintCss', () => {
    const box = { x: 12.5, y: -3.25, width: 40, height: 20, angle: 0 };

    test('the origin rides in top and left, offset by the page origin, with no transform', () => {
        expect(layerPrintCss({ box, opacity: 100 }, { x: -10, y: -10 })).toEqual({
            top: '6.75px',
            left: '22.5px',
            width: '40px',
            height: '20px',
        });
    });

    test('the rotation alone is a transform, on the default box-centre origin', () => {
        expect(layerPrintCss({ box: { ...box, angle: 30 }, opacity: 40 }, { x: 0, y: 0 })).toEqual({
            top: '-3.25px',
            left: '12.5px',
            width: '40px',
            height: '20px',
            transform: 'rotate(30deg)',
            opacity: '0.4',
        });
    });
});
