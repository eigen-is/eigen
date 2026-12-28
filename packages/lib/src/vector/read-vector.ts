// The one reader of a canvas document, such as a drawing or a deck, from its Y.Doc into a plain VectorScene.
// readVectorFromDoc reads all of it and repairs what a concurrent merge can leave, and readVectorChange and
// readFramesChange bring a scene up to date after an edit. It has no React, so the API's transform process runs it too.
// Each element kind validates its own fields, and this module what elements and frames say of each other.

import type * as Y from 'yjs';
import { parseBackgroundFill, serializeBackgroundFill } from './fill';
import { orderByFractionalIndex, syncInvalidIndices } from './fractional-index';
import type { VectorFrame } from './frames';
import { MAX_SLIDE_SIDE, MIN_SLIDE_SIDE, slideExtent, slidePxToPt } from './frames';
import { ELEMENT_KINDS, isBindable, isVectorElementType } from './kinds';
import type { YMapLike } from './kinds/read-fields';
import {
    clampNum,
    color,
    coord,
    htmlField,
    isYMapLike,
    labelText,
    num,
    oneOf,
    roughness,
    seed,
    size,
    str,
    strokeWidth,
} from './kinds/read-fields';
import { normalizeAngle } from './outline';
import type { SlidePage, VectorElement, VectorElementBase, VectorElementType, VectorScene } from './types';
import {
    DEFAULT_ELEMENT_PROPS,
    DEFAULT_SCENE_META,
    parseBinding,
    parseIdList,
    STROKE_STYLES,
    serializeIdList,
} from './types';
import type { Extent } from './viewport';

export function readVectorFromDoc(doc: Y.Doc): VectorScene {
    const elementsMap = doc.getMap('elements');
    const framesMap = doc.getMap('frames');
    const metaMap = doc.getMap('meta');

    const page = readSlidePage(doc);
    const frames = readFrames(framesMap, slideExtent(page));
    const elements: VectorElement[] = [];
    for (const value of elementsMap.values()) {
        const el = readElementFromFields(value);
        if (el) elements.push(el);
    }

    // Now that every element is known, unbind any arrow whose bound shape is gone.
    clearDanglingBindings(elements);
    rehomeDanglingFrames(elements, frames);

    // Order by z-index, then heal any collisions/invalid runs from concurrent inserts.
    const ordered = syncInvalidIndices(orderByFractionalIndex(elements));

    const background = color(metaMap.get('background'), DEFAULT_SCENE_META.background);
    return { elements: ordered, frames, meta: { background, ...page } };
}

// What the passes over the whole scene read of an element, besides its id and whether an arrow may bind to it.
const SCENE_FIELDS = ['type', 'index', 'frameId', 'startBinding', 'endBinding'];

// Called inside the observeDeep handler of `elements`. An element the change didn't touch keeps its object, so a memo
// over it holds.
export function readVectorChange(
    doc: Y.Doc,
    scene: VectorScene,
    events: readonly Y.YEvent<Y.AbstractType<unknown>>[],
): VectorScene {
    const elements = [...scene.elements];
    const positions = new Map(elements.map((el, i) => [el.id, i]));
    for (const { target, path, keys } of events) {
        // A map nested in an element, which only a forged document has, is no element of its own.
        const position = path.length === 1 ? positions.get(String(path[0])) : undefined;
        if (position === undefined || SCENE_FIELDS.some((field) => keys.has(field))) return readVectorFromDoc(doc);
        const previous = elements[position];
        const el = readElementFromFields(target);
        if (el?.id !== previous.id || isBindable(el) !== isBindable(previous)) return readVectorFromDoc(doc);
        // The whole read may have repaired these, and the doc still stores the broken value.
        el.index = previous.index;
        el.frameId = previous.frameId;
        if (el.type === 'arrow' && previous.type === 'arrow') {
            el.startBinding = previous.startBinding;
            el.endBinding = previous.endBinding;
        }
        elements[position] = el;
    }
    return { ...scene, elements };
}

// Called inside the observeDeep handler of `frames`. A change to a slide's own fields, such as a letter typed in its
// notes, keeps every element's object.
export function readFramesChange(
    doc: Y.Doc,
    scene: VectorScene,
    events: readonly Y.YEvent<Y.AbstractType<unknown>>[],
): VectorScene {
    // An element whose slide is gone goes to the first one, so what slides there are, and which is first, is of the
    // elements too.
    if (events.some(({ path, keys }) => path.length !== 1 || keys.has('id') || keys.has('index')))
        return readVectorFromDoc(doc);
    return { ...scene, frames: readFrames(doc.getMap('frames'), slideExtent(scene.meta)) };
}

// The deck's page alone, for a writer that fits what it adds to the deck's frames.
export function readSlidePage(doc: Y.Doc): SlidePage {
    const meta = doc.getMap('meta');
    const side = (key: string, fallback: number) => clampNum(meta.get(key), MIN_SLIDE_SIDE, MAX_SLIDE_SIDE, fallback);
    const slideWidth = side('slideWidth', DEFAULT_SCENE_META.slideWidth);
    // A deck from before the page had a height says '4:3', or else is 16:9.
    const shapeHeight = slidePxToPt(meta.get('slideSize') === '4:3' ? 1440 : 1080, slideWidth);
    return { slideWidth, slideHeight: side('slideHeight', shapeHeight) };
}

// Every frame takes the size of the deck's page, never a stored field of its own.
function readFrames(framesMap: Y.Map<unknown>, size: Extent): VectorFrame[] {
    const frames: VectorFrame[] = [];
    for (const value of framesMap.values()) {
        if (!isYMapLike(value)) continue;
        const id = value.get('id');
        if (typeof id !== 'string' || id === '') continue;
        frames.push({
            id,
            index: str(value.get('index'), ''),
            name: labelText(value.get('name')),
            width: size.width,
            height: size.height,
            background: serializeBackgroundFill(parseBackgroundFill(str(value.get('background'), ''))),
            notes: htmlField(value.get('notes')),
        });
    }
    return syncInvalidIndices(orderByFractionalIndex(frames));
}

// The clipboard runs it over each pasted record too, so a forged one is as safe as a hostile peer's write.
export function readElementFromFields(value: unknown): VectorElement | null {
    if (!isYMapLike(value)) return null;
    const type = value.get('type');
    const id = value.get('id');
    if (typeof id !== 'string' || !isVectorElementType(type)) return null;
    return ELEMENT_KINDS[type].read(value, readBase(value, id, type));
}

function readBase(value: YMapLike, id: string, type: VectorElementType): VectorElementBase {
    return {
        id,
        type,
        x: coord(value.get('x')),
        y: coord(value.get('y')),
        width: size(value.get('width')),
        height: size(value.get('height')),
        angle: normalizeAngle(num(value.get('angle'), 0)),
        index: str(value.get('index'), ''),
        frameId: str(value.get('frameId'), ''),
        commentCardIds: serializeIdList(parseIdList(str(value.get('commentCardIds'), ''))),
        opacity: Math.min(100, Math.max(0, num(value.get('opacity'), DEFAULT_ELEMENT_PROPS.opacity))),
        strokeColor: color(value.get('strokeColor'), DEFAULT_ELEMENT_PROPS.strokeColor),
        strokeWidth: strokeWidth(value.get('strokeWidth')),
        strokeStyle: oneOf(value.get('strokeStyle'), STROKE_STYLES, DEFAULT_ELEMENT_PROPS.strokeStyle),
        roughness: roughness(value.get('roughness')),
        seed: seed(value.get('seed')),
    };
}

// Clears the binding of an arrow whose target is gone or no longer bindable. The doc is never written here, so the next
// write of that arrow stores the cleared value.
function clearDanglingBindings(elements: VectorElement[]): void {
    const bindable = new Set<string>();
    for (const el of elements) {
        if (isBindable(el)) bindable.add(el.id);
    }
    for (const el of elements) {
        if (el.type !== 'arrow') continue;
        if (!targetPresent(el.startBinding, bindable)) el.startBinding = '';
        if (!targetPresent(el.endBinding, bindable)) el.endBinding = '';
    }
}

function targetPresent(bindingStr: string, bindable: Set<string>): boolean {
    const parsed = parseBinding(bindingStr);
    return parsed !== null && bindable.has(parsed.elementId);
}

// A deck draws one frame at a time, so an element whose frame is gone, or that names none, would never show. It goes to
// the first frame, stored by its next write as a cleared binding is.
function rehomeDanglingFrames(elements: VectorElement[], frames: VectorFrame[]): void {
    const known = new Set(frames.map((f) => f.id));
    const home = frames.length > 0 ? frames[0].id : '';
    for (const el of elements) {
        if (!known.has(el.frameId)) el.frameId = home;
    }
}
