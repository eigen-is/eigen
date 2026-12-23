// A sheet's images and charts as the HTML export and the preview draw them: an overlay over the table at their stored
// boxes, cropped, mirrored and turned as the editor draws them, with the export's caps on how many pictures and how
// many bytes of them.

import { escapeHtml } from '@workspace/lib/html';
import type { FloatingRecordItem } from '@workspace/lib/sheets';
import { cropCss, parseCrop } from '@workspace/lib/vector';
import type { Book } from '@workspace/sheet/engine';
import { readSheetChart, renderSheetChartSvg } from '@workspace/sheet/engine';
import type { CssClasses } from './cell-html';
import { styleAttr } from './cell-html';
import type { FloatingObject } from './window';

// Image sources by media name: data: URIs for an export, the prepared preview URLs for a preview.
export type MediaUrls = Map<string, string>;

export type ContentSize = { width: number; height: number };

// Every <img> repeats its whole source and the finished document crosses the API's heap, so the bytes the tags write
// are held to the cap the media prep holds each file to. One whose media resolves to nothing is free.
export function capFloating(
    floating: readonly FloatingObject[],
    mediaUrls: MediaUrls,
    left: { objects: number; imageBytes: number },
): { kept: FloatingObject[]; leftOut: FloatingRecordItem[] } {
    const kept: FloatingObject[] = [];
    const leftOut: FloatingRecordItem[] = [];
    for (const object of floating) {
        const { item } = object;
        const src = item.kind === 'image' ? mediaUrls.get(item.object.mediaName) : undefined;
        if (item.kind === 'image' && src === undefined) {
            kept.push(object);
            continue;
        }
        const bytes = src?.length ?? 0;
        if (left.objects === 0 || bytes > left.imageBytes) {
            leftOut.push(item);
            continue;
        }
        left.objects -= 1;
        left.imageBytes -= bytes;
        kept.push(object);
    }
    return { kept, leftOut };
}

// The far corner of a sheet's images and charts as they turn, in the table's space, as the overlay places them.
export function floatingExtent(
    floating: readonly FloatingObject[],
    offset: { left: number; top: number },
): ContentSize {
    let width = 0;
    let height = 0;
    for (const { bounds } of floating) {
        width = Math.max(width, bounds.maxX - offset.left);
        height = Math.max(height, bounds.maxY - offset.top);
    }
    return { width, height };
}

// The table inside a box that reaches the farthest image or chart, so what follows in the flow starts below them.
export function withFloatingOverlay(
    table: string,
    tableWidth: number,
    offset: { left: number; top: number },
    clip: ContentSize | undefined,
    {
        floating,
        extent,
        styles,
        mediaUrls,
        book,
    }: {
        floating: readonly FloatingObject[];
        extent: ContentSize;
        styles?: CssClasses;
        mediaUrls: MediaUrls;
        book: Book;
    },
): string {
    const overlay = renderFloatingObjects(floating, mediaUrls, book, offset, styles);
    if (!overlay) return table;
    const width = Math.max(tableWidth, clip ? Math.min(extent.width, clip.width) : extent.width);
    const height = clip ? Math.min(extent.height, clip.height) : extent.height;
    const box = `position:relative;width:${width}px;min-height:${height}px${clip ? ';overflow:hidden' : ''}`;
    return `<div ${styleAttr(styles, box)}>${table}${overlay}</div>`;
}

// Images and charts at their stored boxes, rotated about their centers, in the editor's stacking order. CSS
// applies the last transform first, so a flip mirrors a box before it turns. An image whose name resolves to nothing,
// such as a deleted file, renders nothing.
function renderFloatingObjects(
    floating: readonly FloatingObject[],
    mediaUrls: MediaUrls,
    book: Book,
    offset: { left: number; top: number },
    styles?: CssClasses,
): string {
    const parts: string[] = [];
    for (const { item, box } of floating) {
        const { flipH, flipV } = item.kind === 'image' ? item.object : {};
        const turn = box.angle && `rotate(${box.angle}deg)`;
        const mirror = (flipH || flipV) && `scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`;
        const transforms = [turn, mirror].filter(Boolean).join(' ');
        const transform = transforms && `;transform:${transforms};transform-origin:center center`;
        const place = (extra = '') =>
            styleAttr(
                styles,
                `position:absolute;left:${box.x - offset.left}px;top:${box.y - offset.top}px;width:${box.width}px;height:${box.height}px${extra}${transform}`,
            );
        if (item.kind === 'image') {
            const src = mediaUrls.get(item.object.mediaName);
            if (src === undefined) continue;
            const picture = (style: string) => `<img ${style} src="${escapeHtml(src)}" alt="">`;
            const crop = parseCrop(item.object.crop);
            if (crop) {
                const { left, top, width, height } = cropCss(crop);
                const whole = `position:absolute;left:${left};top:${top};width:${width};height:${height}`;
                parts.push(`<div ${place(';overflow:hidden')}>${picture(styleAttr(styles, whole))}</div>`);
            } else {
                parts.push(picture(place()));
            }
        } else {
            const chart = { ...item.object, width: box.width, height: box.height };
            const svg = renderSheetChartSvg(item.id, chart, readSheetChart(chart, book));
            parts.push(`<div ${place(';background:#fff')}>${svg}</div>`);
        }
    }
    return parts.join('');
}
