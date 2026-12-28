import { describe, expect, test } from 'bun:test';
import type { EigenClipboardImageItem } from '@workspace/lib/types/clipboard';
import type { StyleDefaults, VectorElement } from '@workspace/lib/vector';
import {
    buildElementsClipboardItem,
    DEFAULT_ELEMENT_PROPS,
    ELEMENT_KINDS,
    generateNKeysBetween,
    readElementsClipboardItem,
    readVectorFromDoc,
    SLIDES_STYLE_DEFAULTS,
    textBoxDefaults,
    VECTOR_STYLE_DEFAULTS,
    writeElementInDoc,
} from '@workspace/lib/vector';
import { Window } from 'happy-dom';
import * as Y from 'yjs';
import { planElementsPaste, planForeignPaste } from '../../../../components/vector/tools/paste-elements';

// A pasted rich-text partial goes through the LightEditor sanitizer, which needs a DOM.
const window = new Window();
// biome-ignore lint/suspicious/noExplicitAny: test-only globalThis injection
const g = globalThis as any;
g.DOMParser = window.DOMParser;
g.document = window.document;
g.Node = window.Node;

const BASE = { ...DEFAULT_ELEMENT_PROPS, x: 10, y: 20, width: 100, height: 60, angle: 0 };

const rect = (id: string): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'rectangle',
    index: 'a0',
    seed: 1,
    commentCardIds: 'card-1',
});

const image = (id: string, mediaName: string): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.image.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'image',
    index: 'a1',
    mediaName,
});

const textBox = (id: string, html: string): VectorElement => ({
    ...textBoxDefaults(VECTOR_STYLE_DEFAULTS),
    ...BASE,
    id,
    type: 'rectangle',
    index: 'a3',
    html,
});

const arrow = (id: string, startBinding: string): VectorElement => ({
    ...BASE,
    ...ELEMENT_KINDS.arrow.defaults(VECTOR_STYLE_DEFAULTS),
    id,
    type: 'arrow',
    index: 'a2',
    seed: 2,
    points: '[[0,0],[100,60]]',
    startBinding,
});

const imageItem = (mediaName: string, sourceParentId: string): EigenClipboardImageItem => ({
    type: 'image',
    mediaName,
    sourcePathId: 'p1',
    sourceParentId,
    sourceOwnerId: 'o1',
    sourceMountId: 'mt1',
    width: 100,
    height: 60,
});

describe('planElementsPaste', () => {
    test('a forged rich-text payload is sanitized before it can reach the document', () => {
        // Any web page can write our clipboard MIME, so the html on the wire is hostile until proven
        // otherwise. It is cleaned HERE, so nothing dangerous is ever stored in the Y.Doc.
        const el = textBox('t1', '<p>keep <em>this</em></p><script>alert(1)</script><img src=x onerror=alert(1)>');
        const partial = planElementsPaste([el], [], 'media-1').partials[0];
        expect(partial.html).toBe('<p>keep <em>this</em></p>');
    });

    test('images are dropped when the container has no media folder to resolve them against', () => {
        const plan = planElementsPaste([rect('r1'), image('i1', 'pic.png')], [imageItem('pic.png', 'other')], null);
        expect(plan.partials.map((p) => p.type)).toEqual(['rectangle']);
        expect(plan.crossMount).toEqual([]);
    });

    test('a partial is the whole stored record minus what the writer allocates', () => {
        const el = rect('r1');
        const { partials } = planElementsPaste([el], [], 'media-1');
        // id, index and the seed are the writer's (a copy takes fresh jitter); a copy starts with no comments.
        const { id, index, seed, commentCardIds, ...rest } = el;
        expect(partials[0]).toEqual({ ...rest, commentCardIds: '' });
    });

    test('every element records its source id, so the arrow remap can follow the copies', () => {
        const plan = planElementsPaste([rect('r1'), arrow('a1', '{"elementId":"r1"}')], [], 'media-1');
        expect([...plan.cloneIds]).toEqual([
            [0, 'r1'],
            [1, 'a1'],
        ]);
        expect(plan.arrowRemaps).toEqual([{ index: 1, startBinding: '{"elementId":"r1"}', endBinding: '' }]);
    });

    test('an image from another container gets a name of its own here and a re-upload under it', () => {
        const plan = planElementsPaste([image('i1', 'photo.png')], [imageItem('photo.png', 'other-media')], 'media-1');
        const mediaName = plan.partials[0]?.mediaName ?? '';
        expect(mediaName).toMatch(/^photo~.+\.png$/);
        expect(plan.crossMount).toEqual([{ mediaName, item: imageItem('photo.png', 'other-media') }]);
    });

    test('an image already in our media/ keeps its name and needs no re-upload', () => {
        const plan = planElementsPaste([image('i1', 'photo.png')], [imageItem('photo.png', 'media-1')], 'media-1');
        expect(plan.partials[0]?.mediaName).toBe('photo.png');
        expect(plan.crossMount).toEqual([]);
    });

    test('an image with no item beside it is dropped, and the later indices still line up', () => {
        // No item ⇒ it was copied mid-upload, so its bytes are fetchable from nowhere.
        const plan = planElementsPaste([image('i1', 'uploading.png'), arrow('a1', '')], [], 'media-1');
        expect(plan.partials).toHaveLength(1);
        expect(plan.partials[0]?.type).toBe('arrow');
        expect(plan.arrowRemaps[0]?.index).toBe(0);
        expect([...plan.cloneIds]).toEqual([[0, 'a1']]);
    });
});

// ⌘C in a deck, ⌘V in a drawing, and back: the wire, the reader and the planner carry a size as stored, so a pptx's
// unsnapped 117.33… px comes home to the bit, whatever each app shows of it.
describe('a size copied between a deck and a drawing', () => {
    const SIZE = 117.33333333333334;

    function pasteInto(source: Y.Doc, style: StyleDefaults): Y.Doc {
        const item = buildElementsClipboardItem(readVectorFromDoc(source).elements, '');
        const wire = JSON.parse(JSON.stringify(item));
        const read = readElementsClipboardItem([wire]);
        if (!read) throw new Error('no elements on the wire');
        const target = new Y.Doc();
        const { partials } = planElementsPaste(read.elements, [], null);
        const keys = generateNKeysBetween(null, null, partials.length);
        for (const [i, partial] of partials.entries()) writeElementInDoc(target, partial, keys[i], style);
        return target;
    }

    test('keeps every bit of a text box and an arrow label', () => {
        const deck = new Y.Doc();
        writeElementInDoc(deck, { ...textBox('t1', '<p>Title</p>'), fontSize: SIZE }, 'a0', SLIDES_STYLE_DEFAULTS);
        writeElementInDoc(deck, { ...arrow('a1', ''), text: 'label', fontSize: SIZE }, 'a1', SLIDES_STYLE_DEFAULTS);
        const drawing = pasteInto(deck, VECTOR_STYLE_DEFAULTS);
        expect(readVectorFromDoc(drawing).elements.map((el) => 'fontSize' in el && el.fontSize)).toEqual([SIZE, SIZE]);
        const back = pasteInto(drawing, SLIDES_STYLE_DEFAULTS);
        expect(readVectorFromDoc(back).elements.map((el) => 'fontSize' in el && el.fontSize)).toEqual([SIZE, SIZE]);
    });
});

describe('a forged shape record', () => {
    // Any web page can write our MIME, so a rectangle's `html` is as hostile as a text box's.
    test("a rectangle's html is sanitized before it reaches the doc", () => {
        const forged: VectorElement = {
            ...BASE,
            ...ELEMENT_KINDS.rectangle.defaults(VECTOR_STYLE_DEFAULTS),
            id: 'r1',
            type: 'rectangle',
            index: 'a0',
            seed: 1,
            html: '<p>label</p><script>alert(1)</script><img src="https://evil.example/x.png">',
        };
        const { partials } = planElementsPaste([forged], [], null);
        expect(partials[0]).toMatchObject({ type: 'rectangle', html: '<p>label</p>' });
    });
});

describe('planForeignPaste', () => {
    const planned = (item: EigenClipboardImageItem) =>
        planForeignPaste([item], { x: 0, y: 0 }, 'media-1', VECTOR_STYLE_DEFAULTS, undefined).partials[0];

    // An item's box is what shows, so a picture its app drew stretched lands stretched and is not letterboxed.
    test('a cropped, mirrored picture from another app lands cropped and mirrored in its box', () => {
        const item = { ...imageItem('pic.png', 'media-1'), crop: '0.5 0 0 0', flipH: true };
        expect(planned(item)).toMatchObject({
            width: 100,
            height: 60,
            objectFit: 'fill',
            crop: '0.5 0 0 0',
            flipH: true,
        });
    });

    test('a picture that is only mirrored fills its box too', () => {
        const partial = planned({ ...imageItem('pic.png', 'media-1'), flipV: true });
        expect(partial).toMatchObject({ flipV: true, objectFit: 'fill' });
        expect(partial).not.toHaveProperty('crop');
    });
});
