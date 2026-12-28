// The canvas's own clipboard payload: a selection as native elements, and where a paste of it lands. A copy takes each
// element's stored record, and a paste runs it through the document reader, so a forged payload is as safe as a hostile
// peer's write. The canvas's copy, cut and paste call it.

import type { EigenClipboardElementsItem, EigenClipboardItem, EigenClipboardTypography } from '../types/clipboard';
import type { VectorFrame } from './frames';
import type { Point } from './geometry';
import { DUPLICATE_OFFSET, getElementsBounds } from './geometry';
import { storedElementFields } from './kinds';
import { letterSpacingField, lineHeightField, oneOf } from './kinds/read-fields';
import { readElementFromFields } from './read-vector';
import type { Textual, VectorElement } from './types';
import {
    DEFAULT_TEXT_BOX_PROPS,
    FONT_STYLES,
    FONT_WEIGHTS,
    TEXT_ALIGNS,
    TEXT_DECORATIONS,
    VERTICAL_ALIGNS,
} from './types';

function storedRecord(el: VectorElement): Record<string, string | number | boolean> {
    const record: Record<string, string | number | boolean> = {};
    for (const [field, value] of storedElementFields(el)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            record[field] = value;
        }
    }
    return record;
}

export function buildElementsClipboardItem(
    elements: VectorElement[],
    sourceFrameId: string,
): EigenClipboardElementsItem | null {
    if (elements.length === 0) return null;
    const bounds = getElementsBounds(elements);
    return {
        type: 'elements',
        elements: elements.map(storedRecord),
        sourceFrameId,
        width: bounds.maxX - bounds.minX,
        height: bounds.maxY - bounds.minY,
    };
}

// A forged payload can claim any number of elements, and all are written in one transaction. Far past any real
// selection, so nothing a user copies is cut short.
const MAX_PASTED_ELEMENTS = 10_000;

export function readElementsClipboardItem(
    items: EigenClipboardItem[],
): { elements: VectorElement[]; sourceFrameId: string } | null {
    const item = items.find((i) => i.type === 'elements');
    if (!item || !Array.isArray(item.elements)) return null;
    const elements: VectorElement[] = [];
    for (const record of item.elements) {
        if (elements.length === MAX_PASTED_ELEMENTS) break;
        // A forged payload can hold anything, such as a null entry, and a throw here would swallow the paste silently.
        if (!record || typeof record !== 'object') continue;
        const el = readElementFromFields(new Map(Object.entries(record)));
        if (el) elements.push(el);
    }
    return { elements, sourceFrameId: typeof item.sourceFrameId === 'string' ? item.sourceFrameId : '' };
}

export function reanchorElements(elements: VectorElement[], dx: number, dy: number): VectorElement[] {
    if (dx === 0 && dy === 0) return elements;
    return elements.map((el) => ({ ...el, x: el.x + dx, y: el.y + dy }));
}

// One translation of the whole set, from one frame to another in place. A set that misses the page would land unseen, so
// it goes to the middle of the view.
export function pasteAnchorOffset(
    elements: VectorElement[],
    sourceFrameId: string,
    target: VectorFrame | undefined,
    viewportCenter: Point,
): { dx: number; dy: number } {
    const bounds = getElementsBounds(elements);
    const onPage =
        target && bounds.maxX >= 0 && bounds.maxY >= 0 && bounds.minX <= target.width && bounds.minY <= target.height;
    if (onPage && sourceFrameId !== '') {
        const step = sourceFrameId === target.id ? DUPLICATE_OFFSET : 0;
        return { dx: step, dy: step };
    }
    const dx = viewportCenter.x - (bounds.minX + bounds.maxX) / 2;
    const dy = viewportCenter.y - (bounds.minY + bounds.maxY) / 2;
    // Or the copy would land exactly on the original.
    if (Math.abs(dx) < DUPLICATE_OFFSET && Math.abs(dy) < DUPLICATE_OFFSET) {
        return { dx: DUPLICATE_OFFSET, dy: DUPLICATE_OFFSET };
    }
    return { dx, dy };
}

// The rich-text fields another app's typography names, through the document reader's own coercers. The caller takes
// fontFamily, fontSize and color as they come, since the reader clamps them on every read.
export function readClipboardTypography(
    typo: EigenClipboardTypography,
): Pick<
    Textual,
    'textAlign' | 'fontWeight' | 'fontStyle' | 'textDecoration' | 'verticalAlign' | 'letterSpacing' | 'lineHeight'
> {
    return {
        textAlign: oneOf(typo.textAlign, TEXT_ALIGNS, DEFAULT_TEXT_BOX_PROPS.textAlign),
        fontWeight: oneOf(typo.fontWeight, FONT_WEIGHTS, DEFAULT_TEXT_BOX_PROPS.fontWeight),
        fontStyle: oneOf(typo.fontStyle, FONT_STYLES, DEFAULT_TEXT_BOX_PROPS.fontStyle),
        textDecoration: oneOf(typo.textDecoration, TEXT_DECORATIONS, DEFAULT_TEXT_BOX_PROPS.textDecoration),
        verticalAlign: oneOf(typo.verticalAlign, VERTICAL_ALIGNS, DEFAULT_TEXT_BOX_PROPS.verticalAlign),
        letterSpacing: letterSpacingField(typo.letterSpacing),
        lineHeight: lineHeightField(typo.lineHeight),
    };
}
