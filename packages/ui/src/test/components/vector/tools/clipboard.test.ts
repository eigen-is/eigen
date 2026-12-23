import { describe, expect, test } from 'bun:test';
import { readChartSpec, sampleChartSpec } from '@workspace/lib/charts';
import { CLIPBOARD_SVG_MAX_ELEMENTS, extractClipboardSvgMetadata } from '@workspace/lib/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { VectorChartElement, VectorElement, VectorMeta } from '@workspace/lib/vector';
import {
    DEFAULT_ELEMENT_PROPS,
    DEFAULT_SCENE_META,
    ELEMENT_KINDS,
    readElementsClipboardItem,
    textBoxDefaults,
    VECTOR_STYLE_DEFAULTS,
} from '@workspace/lib/vector';
import { Window } from 'happy-dom';
import { buildSelectionData } from '../../../../components/vector/tools/clipboard';

// The rich-text sanitizer parses with DOMParser and builds through document.createElement, so the
// svg-flavor test below needs a DOM at module scope (the element-layer tests' recipe).
const window = new Window();
// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;
g.DOMParser = window.DOMParser;
g.document = window.document;
g.Node = window.Node;

// A copy carries THREE things: the native `elements` item (whole stored records — a canvas→canvas
// paste restores exactly what was copied), the typed image/text items every other app reads (also the
// cross-mount re-upload manifest), and a self-contained SVG with the items in <metadata>. An
// image-bearing selection references its images BY NAME — `href="eigen-media:<name>"`, never bytes —
// so the sync copy path stays byte-free and the ref resolves against the target's media/ on paste. A
// still-pending upload (no portable path) is left out of the whole payload.

const meta: VectorMeta = DEFAULT_SCENE_META;

const BASE = { ...DEFAULT_ELEMENT_PROPS, x: 0, y: 0, width: 100, height: 60, angle: 0 };

const rect = (id: string, index: string): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'rectangle',
    index,
    seed: 1,
});

const image = (id: string, index: string, mediaName: string): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.image.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'image',
    index,
    y: 100,
    mediaName,
});

const textBox = (id: string, index: string, html = '<p>hello</p>'): VectorElement => ({
    ...textBoxDefaults(VECTOR_STYLE_DEFAULTS),
    ...BASE,
    id,
    type: 'rectangle',
    index,
    y: 200,
    html,
    fontFamily: 'Excalifont',
    fontSize: 20,
    strokeColor: '#111111',
    color: '#e03131',
});

const chart = (id: string, index: string, over: Partial<VectorChartElement> = {}): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.chart.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'chart',
    index,
    width: 640.5,
    height: 400,
    ...over,
});

const elbowArrow = (id: string, index: string): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.arrow.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'arrow',
    index,
    seed: 3,
    points: '[[0,0],[100,80]]',
    elbow: true,
    startBinding: JSON.stringify({ elementId: 'r1', fixedPoint: [0.5, 0.5] }),
});

const mediaPath = {
    id: 'p1',
    parentId: 'm1',
    ownerId: 'o1',
    mountId: 'mt1',
} as DrivePath;

describe('buildSelectionData', () => {
    test("a cropped, mirrored picture's image item carries its crop and flips, and a plain one none", () => {
        const cropped = { ...image('i1', 'a0', 'a.png'), crop: '0.1 0 0.25 0', flipH: true, flipV: false };
        const { data } = buildSelectionData(
            [cropped, image('i2', 'a1', 'b.png')],
            ['i1', 'i2'],
            meta,
            '',
            () => mediaPath,
        );
        const items = JSON.parse(JSON.stringify(data.items)).filter((item: { type: string }) => item.type === 'image');
        expect(items[0]).toMatchObject({ width: 100, height: 60, crop: '0.1 0 0.25 0', flipH: true });
        for (const key of ['crop', 'flipH', 'flipV']) expect(items[1]).not.toHaveProperty(key);
    });

    test('the selection round-trips losslessly through the elements item', () => {
        // Whole stored records ride the wire, so every field of every kind comes back — including the
        // rich-text color and the arrow's bindings, which the paste remaps across the pasted set.
        const selection = [rect('r1', 'a0'), textBox('t1', 'a1'), elbowArrow('a1', 'a2')];
        const { data } = buildSelectionData(selection, ['r1', 't1', 'a1'], meta, '', () => undefined);
        const read = readElementsClipboardItem(data.items);
        expect(read?.elements).toEqual(selection);
        expect(read?.sourceFrameId).toBe('');
        // Through the svg's <metadata> block too — an SVG that travels alone still restores elements.
        const restored = extractClipboardSvgMetadata(data.svg ?? '')?.items ?? [];
        expect(readElementsClipboardItem(restored)?.elements).toEqual(selection);
    });

    test('the home frame rides along, so a paste knows whether it is landing where it came from', () => {
        const { data } = buildSelectionData([rect('r1', 'a0')], ['r1'], meta, 'frame-1', () => undefined);
        expect(readElementsClipboardItem(data.items)?.sourceFrameId).toBe('frame-1');
    });

    test('a drawn-only selection carries the svg flavour with the items in <metadata>', () => {
        const { data } = buildSelectionData([rect('r1', 'a0')], ['r1'], meta, '', () => undefined);
        expect(data.items).toHaveLength(1);
        expect(data.svg?.startsWith('<svg')).toBe(true);
        expect(extractClipboardSvgMetadata(data.svg ?? '')?.items).toEqual(data.items);
    });

    test('a rich-text box also ships a text item: flattened text and its typography', () => {
        // How a rich host outside the canvas pastes it styled — the canvas itself reads the elements item.
        const { data } = buildSelectionData([textBox('t1', 'a0')], ['t1'], meta, '', () => undefined);
        expect(data.items.some((i) => i.type === 'text')).toBe(true);
        const text = data.items.find((i) => i.type === 'text');
        expect(text?.text).toBe('hello');
        // The FULL modeled set: dropping bold/italic/underline/spacing here is how they stopped
        // surviving a copy into docs. The size crosses in pt: 20 px at 96 dpi.
        expect(text?.typography).toEqual({
            fontFamily: 'Excalifont',
            fontSize: 15,
            textAlign: 'left',
            color: '#e03131',
            fontWeight: 'normal',
            fontStyle: 'normal',
            textDecoration: 'none',
            verticalAlign: 'top',
            letterSpacing: 0,
            lineHeight: 1.2,
        });
    });

    // A deck crosses at its own width: on a 960 pt deck an 88 px box is 44 pt.
    test("a deck's text item carries its size in the deck's pt", () => {
        const title = { ...textBox('t1', 'a0'), fontSize: 88 };
        const { data } = buildSelectionData([title], ['t1'], meta, 'f1', () => undefined, 960);
        const text = data.items.find((i) => i.type === 'text');
        expect(text?.typography?.fontSize).toBe(44);
    });

    test('an image ships the image item beside the elements item, by name and never by bytes', () => {
        const ordered = [rect('r1', 'a0'), image('i1', 'a1', 'photo.png')];
        const { data } = buildSelectionData(ordered, ['r1', 'i1'], meta, '', () => mediaPath);
        // The image item is the cross-mount re-upload manifest the paste keys on by mediaName.
        const item = data.items.find((i) => i.type === 'image');
        expect(item?.mediaName).toBe('photo.png');
        expect(item?.sourcePathId).toBe('p1');
        expect(data.svg).toContain('href="eigen-media:photo.png"');
        expect(data.svg).not.toContain('data:');
        expect(extractClipboardSvgMetadata(data.svg ?? '')?.items).toEqual(data.items);
    });

    test('a still-pending image is omitted from the elements item, the typed items and the svg', () => {
        const pending = image('i1', 'a1', 'pending.png');
        const settled = image('i2', 'a2', 'photo.png');
        // Resolver mirrors the copy path: a settled upload has a portable path, a pending one doesn't.
        const resolve = (name: string): DrivePath | undefined => (name === 'photo.png' ? mediaPath : undefined);
        const { data } = buildSelectionData([pending, settled], ['i1', 'i2'], meta, '', resolve);
        expect(readElementsClipboardItem(data.items)?.elements).toEqual([settled]);
        expect(data.items.filter((i) => i.type === 'image')).toHaveLength(1);
        expect(data.svg).toContain('href="eigen-media:photo.png"');
        expect(data.svg).not.toContain('pending.png');
    });

    test('cut gets back the ids it can actually cut, never the whole selection', () => {
        // The data-loss bug: the copy dropped the unresolvable image, the cut deleted it anyway, and
        // the only copy of it existed nowhere but the undo stack.
        const pending = image('i1', 'a1', 'pending.png');
        const settled = image('i2', 'a2', 'photo.png');
        const resolve = (name: string): DrivePath | undefined => (name === 'photo.png' ? mediaPath : undefined);
        const { serializedIds } = buildSelectionData([pending, settled], ['i1', 'i2'], meta, '', resolve);
        expect(serializedIds).toEqual(['i2']);
    });

    test('pendingImages counts the dropped images, not every id the payload lacks', () => {
        // The cut toast reads this number. A selected id that is no longer in the scene (a peer deleted
        // it) is missing from the payload too, and is nothing to tell the user about.
        const pending = image('i1', 'a1', 'pending.png');
        const resolve = (): DrivePath | undefined => undefined;
        const { data, pendingImages } = buildSelectionData([pending], ['i1', 'gone'], meta, '', resolve);
        expect(pendingImages).toBe(1);
        expect(data.items).toEqual([]);
    });

    test('the svg flavour sanitizes rich text, so a hostile peer write cannot ride out on a copy', () => {
        const hostile = textBox('t1', 'a1', '<p onclick="steal()">hi<img src=x onerror="alert(1)"></p>');
        const { data } = buildSelectionData([rect('r1', 'a0'), hostile], ['r1', 't1'], meta, '', () => undefined);
        // The DRAWN body only: the <metadata> block carries the stored records verbatim by design, and
        // every reader of those runs them back through the sanitizer.
        const drawn = (data.svg ?? '').split('</metadata>')[1] ?? '';
        expect(drawn).toContain('hi');
        expect(drawn).not.toContain('onerror');
        expect(drawn).not.toContain('onclick');
    });

    test("the svg flavour sanitizes a shape's text as it does a text box's", () => {
        const forged: VectorElement = {
            ...BASE,
            ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
            id: 'r1',
            type: 'rectangle',
            index: 'a0',
            seed: 1,
            html: '<p>label</p><script>alert(1)</script><img src="https://evil.example/x.png">',
        };
        const { data } = buildSelectionData([forged], ['r1'], meta, '', () => undefined);
        const drawn = (data.svg ?? '').split('</metadata>')[1] ?? '';
        expect(drawn).toContain('label');
        expect(drawn).not.toContain('script');
        expect(drawn).not.toContain('evil.example');
    });

    test('a text-only selection ships NO svg, so it lands in a document as text and not as a picture', () => {
        // Every foreign host runs its svg rung before the typed items, so an svg here would make a
        // copied text box paste as a flat image with its typography unread.
        const { data } = buildSelectionData([textBox('t1', 'a0')], ['t1'], meta, '', () => undefined);
        expect(data.svg).toBeUndefined();
        expect(data.items.some((i) => i.type === 'text')).toBe(true);
    });

    test('one shape beside the text brings the svg back', () => {
        const { data } = buildSelectionData(
            [rect('r1', 'a0'), textBox('t1', 'a1')],
            ['r1', 't1'],
            meta,
            '',
            () => undefined,
        );
        expect(data.svg?.startsWith('<svg')).toBe(true);
    });

    test('a chart ships a chart item, its spec as stored and its look, for the apps that place no elements', () => {
        const el = chart('c1', 'a0');
        const { data } = buildSelectionData([el], ['c1'], meta, '', () => undefined);
        expect(data.items.map((i) => i.type)).toEqual(['elements', 'chart']);
        if (el.type !== 'chart') throw new Error('expected a chart');
        expect(data.items[1]).toEqual({
            type: 'chart',
            parts: expect.any(Object),
            width: 640.5,
            height: 400,
            look: {
                fill: el.fill,
                strokeColor: el.strokeColor,
                strokeWidth: el.strokeWidth,
                strokeStyle: el.strokeStyle,
                corners: el.corners,
                roughness: el.roughness,
                seed: el.seed,
                color: el.color,
                axisColor: el.axisColor,
                axisWidth: el.axisWidth,
                axisStyle: el.axisStyle,
                seriesFillStyle: el.seriesFillStyle,
                seriesStrokeWidth: el.seriesStrokeWidth,
            },
        });
        const item = data.items[1];
        expect(item.type === 'chart' && readChartSpec(item.parts).spec).toEqual(
            sampleChartSpec('column', 'Excalifont'),
        );
        expect(readElementsClipboardItem(data.items)?.elements).toEqual([el]);
    });

    // The parts as stored text, so one that doesn't parse reaches the other app as it is here.
    test('a chart item carries a part that does not parse, and no key that is no part', () => {
        const el = Object.assign(chart('c1', 'a0', { specTitle: '{"text":' }), { specFuture: '{"later":true}' });
        const { data } = buildSelectionData([el], ['c1'], meta, '', () => undefined);
        const [, item] = data.items;
        expect(item).toMatchObject({ parts: { specTitle: '{"text":' } });
        expect(item?.type === 'chart' && Object.keys(item.parts)).not.toContain('specFuture');
    });

    test('a chart-only selection ships NO svg, so docs and sheets paste a live chart and not a picture', () => {
        const { data } = buildSelectionData(
            [chart('c1', 'a0'), chart('c2', 'a1')],
            ['c1', 'c2'],
            meta,
            '',
            () => undefined,
        );
        expect(data.svg).toBeUndefined();
        expect(data.items.filter((i) => i.type === 'chart')).toHaveLength(2);
    });

    test('a chart beside a shape keeps the svg, and a chart that draws its placeholder ships no chart item', () => {
        const { data } = buildSelectionData(
            [rect('r1', 'a0'), chart('c1', 'a1')],
            ['r1', 'c1'],
            meta,
            '',
            () => undefined,
        );
        expect(data.svg?.startsWith('<svg')).toBe(true);
        const broken = buildSelectionData([chart('c1', 'a0', { specData: '{' })], ['c1'], meta, '', () => undefined);
        expect(broken.data.items.map((i) => i.type)).toEqual(['elements']);
    });

    test('a selection past the element cap ships the typed items alone', () => {
        // The svg is the expensive half of a copy (a 500-shape select-all put ~1.1MB on text/html);
        // the typed items are the lossless half, so they are what survives the cap.
        const many = Array.from({ length: CLIPBOARD_SVG_MAX_ELEMENTS + 1 }, (_, i) => rect(`r${i}`, 'a0'));
        const { data } = buildSelectionData(
            many,
            many.map((el) => el.id),
            meta,
            '',
            () => undefined,
        );
        expect(data.svg).toBeUndefined();
        expect(readElementsClipboardItem(data.items)?.elements).toHaveLength(CLIPBOARD_SVG_MAX_ELEMENTS + 1);
    });

    test('a selection past the byte cap ships the typed items alone', () => {
        const huge = textBox('t1', 'a1', `<p>${'x'.repeat(600_000)}</p>`);
        const { data } = buildSelectionData([rect('r1', 'a0'), huge], ['r1', 't1'], meta, '', () => undefined);
        expect(data.svg).toBeUndefined();
        expect(readElementsClipboardItem(data.items)?.elements).toHaveLength(2);
    });
});
