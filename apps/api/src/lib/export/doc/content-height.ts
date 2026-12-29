// A rough height for what a text box holds, in a text column of a width: each paragraph's characters at its largest
// run's size and the Normal's line, and its pictures and charts as tall as the writers draw them. A program that keeps
// a box at its stored height needs to know whether its text may run past it, so the document writers ask here.

import type { JSONContent } from '@tiptap/core';
import { fontLineHeight, readFontSize } from '@workspace/lib/constants/fonts';
import type { NormalStyle } from '@workspace/lib/docs/eigendoc';
import { chartBox, heightAtWidth, ptToPx, readChartAttrs, readFigureAttrs } from '@workspace/lib/docs/eigendoc';
import { CHARACTER_WIDTH_EM } from '../../document/looks';
import type { PackageImages } from '../export-image';
import { figureMediaKey } from './pasted-media';

// What the box draws in, and the pictures in it.
type Drawn = { normal: NormalStyle; images: Pick<PackageImages, 'media'> };

// In px.
export function contentHeight(node: JSONContent, column: number, pkg: Drawn): number {
    const { size: normal, lineSpacing, font } = pkg.normal;
    let height = 0;
    for (const paragraph of node.content ?? []) {
        const size = Math.max(normal, largestRun(paragraph));
        const perLine = Math.max(1, Math.floor(column / (ptToPx(size) * CHARACTER_WIDTH_EM.normal)));
        const count = characters(paragraph);
        const figures = figuresHeight(paragraph, column, pkg);
        // A paragraph that holds only a picture is the picture's height; an empty one is still a line.
        const lines = count > 0 || figures === 0 ? Math.max(1, Math.ceil(count / perLine)) : 0;
        height += lines * ptToPx(size * lineSpacing * fontLineHeight(font)) + figures;
    }
    return height;
}

// The largest size a run in the node sets, in pt; 0 when none sets one.
function largestRun(node: JSONContent): number {
    const own = (node.marks ?? []).map((mark) =>
        mark.type === 'textStyle' ? (readFontSize(mark.attrs?.['fontSize']) ?? 0) : 0,
    );
    return Math.max(0, ...own, ...(node.content ?? []).map(largestRun));
}

// How tall the node's pictures and charts draw, at most the column wide and at their stored or own ratio, as the
// drawing writers size them. A picture with no media to draw adds nothing, as the writers drop it.
function figuresHeight(node: JSONContent, column: number, pkg: Drawn): number {
    if (node.type === 'chart') {
        const box = chartBox(readChartAttrs(node.attrs ?? {}));
        return heightAtWidth(box, Math.min(box.width, column));
    }
    if (node.type === 'figure') {
        const attrs = readFigureAttrs(node.attrs ?? {});
        const media = pkg.images.media.get(figureMediaKey(attrs) ?? '');
        if (!media?.width || !media.height) return 0;
        const own =
            attrs.width && attrs.height
                ? { width: attrs.width, height: attrs.height }
                : { width: media.width, height: media.height };
        return heightAtWidth(own, Math.min(attrs.width ?? media.width, column));
    }
    return (node.content ?? []).reduce((sum, child) => sum + figuresHeight(child, column, pkg), 0);
}

function characters(node: JSONContent): number {
    if (node.type === 'text') return node.text?.length ?? 0;
    return (node.content ?? []).reduce((sum, child) => sum + characters(child), 0);
}
