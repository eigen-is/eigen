// Builds what a canvas copy puts on the clipboard. A selection travels as one typed `elements` item of whole stored
// records, so a paste into a canvas restores exactly what was copied. Beside it go the image, text and chart items that
// other apps read, and a self-contained SVG for apps that read none of them. It runs on every copy and cut, and it is
// pure, so the canvas only calls it.

import {
    buildChartClipboardItem,
    buildImageClipboardItem,
    buildTextClipboardItem,
    CLIPBOARD_SVG_MAX_BYTES,
    CLIPBOARD_SVG_MAX_ELEMENTS,
    embedClipboardSvgMetadata,
} from '@workspace/lib/clipboard';
import { stripTagsServer } from '@workspace/lib/html';
import { sanitizeToLightEditorHtml } from '@workspace/lib/html-dom';
import type { EigenClipboardData, EigenClipboardItem } from '@workspace/lib/types/clipboard';
import type { DrivePath } from '@workspace/lib/types/drive';
import type { VectorElement, VectorMeta } from '@workspace/lib/vector';
import { buildElementsClipboardItem, canvasPxToPt, eigenMediaHref, isTextBox, sceneToSvg } from '@workspace/lib/vector';

// `slideWidth` is a deck's, the scale its text sizes convert at. `serializedIds` leaves out an image that is still
// uploading, whose bytes nobody could fetch, so a cut deletes only what it copied. `pendingImages` counts those.
export function buildSelectionData(
    ordered: readonly VectorElement[],
    selectedIds: readonly string[],
    meta: VectorMeta,
    frameId: string,
    resolveMediaPath: (name: string) => DrivePath | undefined,
    slideWidth?: number,
): { data: EigenClipboardData; serializedIds: string[]; pendingImages: number } {
    const selected: VectorElement[] = [];
    let pendingImages = 0;
    for (const el of ordered) {
        if (!selectedIds.includes(el.id)) continue;
        if (el.type === 'image' && !resolveMediaPath(el.mediaName)) {
            pendingImages += 1;
            continue;
        }
        selected.push(el);
    }
    const elementsItem = buildElementsClipboardItem(selected, frameId);
    const items: EigenClipboardItem[] = elementsItem ? [elementsItem] : [];
    items.push(...foreignItems(selected, resolveMediaPath, slideWidth));
    return {
        data: { version: 1, items, svg: selectionSvg(selected, items, meta, resolveMediaPath) },
        serializedIds: selected.map((el) => el.id),
        pendingImages,
    };
}

// The plain text of the selected text boxes, one per line, written as text/plain beside our MIME. A copy of shapes,
// lines or images writes none, so the result is undefined when the selection has no text box.
export function selectionPlainText(
    ordered: readonly VectorElement[],
    selectedIds: readonly string[],
): string | undefined {
    const texts: string[] = [];
    for (const el of ordered) {
        if (!selectedIds.includes(el.id) || !isTextBox(el)) continue;
        const text = stripTagsServer(el.html);
        if (text.length > 0) texts.push(text);
    }
    return texts.length ? texts.join('\n') : undefined;
}

// What other apps read. A paste into a canvas also finds an image's bytes through its item.
function foreignItems(
    selected: readonly VectorElement[],
    resolveMediaPath: (name: string) => DrivePath | undefined,
    slideWidth: number | undefined,
): EigenClipboardItem[] {
    const items: EigenClipboardItem[] = [];
    for (const el of selected) {
        const box = { width: el.width, height: el.height, angle: el.angle };
        if (el.type === 'image') {
            const source = resolveMediaPath(el.mediaName);
            if (source)
                items.push(
                    buildImageClipboardItem({
                        mediaName: el.mediaName,
                        source,
                        box,
                        crop: el.crop || undefined,
                        flipH: el.flipH || undefined,
                        flipV: el.flipV || undefined,
                    }),
                );
        } else if (el.type === 'chart') {
            const item = buildChartClipboardItem({ chart: el, box, look: el });
            if (item) items.push(item);
        } else if (isTextBox(el)) {
            items.push(
                buildTextClipboardItem({
                    text: stripTagsServer(el.html),
                    box,
                    // Every typography field a text box stores, so bold, italic, underline and spacing survive a copy
                    // into a doc. Each one has a reader on the other side.
                    typography: {
                        fontFamily: el.fontFamily,
                        fontSize: canvasPxToPt(el.fontSize, slideWidth),
                        textAlign: el.textAlign,
                        color: el.color,
                        fontWeight: el.fontWeight,
                        fontStyle: el.fontStyle,
                        textDecoration: el.textDecoration,
                        verticalAlign: el.verticalAlign,
                        letterSpacing: el.letterSpacing,
                        lineHeight: el.lineHeight,
                    },
                }),
            );
        }
    }
    return items;
}

// Undefined for only text boxes, only charts and a big selection: other apps read the SVG before the items, so a text
// would paste as a picture of itself. An image is named, as a copy can't wait for its bytes.
function selectionSvg(
    selected: readonly VectorElement[],
    items: EigenClipboardItem[],
    meta: VectorMeta,
    resolveMediaPath: (name: string) => DrivePath | undefined,
): string | undefined {
    if (selected.length === 0) return undefined;
    if (selected.every(isTextBox) || selected.every((el) => el.type === 'chart')) return undefined;
    if (selected.length > CLIPBOARD_SVG_MAX_ELEMENTS) return undefined;
    // The `html` of a text box or a shape arrives as any peer with write access wrote it. It is sanitized here, as
    // everywhere else that renders it, such as the layer and the paste planner.
    const elements = selected.map((el) => ('html' in el ? { ...el, html: sanitizeToLightEditorHtml(el.html) } : el));
    const svg = embedClipboardSvgMetadata(
        sceneToSvg(
            { elements, frames: [], meta },
            { resolveMedia: (name) => (resolveMediaPath(name) ? eigenMediaHref(name) : null) },
        ),
        { version: 1, items },
    );
    return svg.length > CLIPBOARD_SVG_MAX_BYTES ? undefined : svg;
}
