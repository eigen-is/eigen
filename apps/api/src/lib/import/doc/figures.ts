// A document file's figures as the doc holds them, whatever its format: the size of a picture off the size the file draws
// it at, the side a float wraps on, the figure an unpainted box holds, and the place of one in front of or behind the
// text. The document readers call these for each drawing they bring in, and placeAnchors on the blocks they built.

import type { JSONContent } from '@tiptap/core';
import type { FigureAttrs, FigureFrameAttrs, NormalStyle } from '@workspace/lib/docs/eigendoc';
import {
    fitFrame,
    heightAtWidth,
    isFigureFrameNode,
    isPositioned,
    MAX_PAPER_PX,
    PROSE_TEXTBLOCKS,
    readFigureFrameAttrs,
    readFrameSide,
} from '@workspace/lib/docs/eigendoc';
import { readStoredEquation } from '../../document/equation';
import { anchorIndentPx, anchorPaddingPx, LIST_LEVEL, QUOTE_LOOK } from '../../document/looks';

// A picture whose size the file leaves out takes its own once it loads.
export const UNSIZED: Pick<FigureAttrs, 'width' | 'height'> = { width: null, height: null };

// A picture's size in px off the size the file draws it at, stretched or not, fitted to `columnPx` and the largest paper
// in its own shape.
export function pictureSize(
    width: number,
    height: number | null,
    columnPx: number,
): Pick<FigureAttrs, 'width' | 'height'> {
    const fitted = fitFrame({ width, height: height ?? 1 }, columnPx);
    return {
        width: Math.min(columnPx, Math.max(1, Math.round(fitted.width))),
        height: height ? Math.max(1, Math.round(fitted.height)) : null,
    };
}

// The figure or chart an unpainted box holds, at the box's place and width, in px, and in its own shape. A picture of no
// known size takes its height once it loads.
export function figureInBox(
    figure: JSONContent,
    layout: FigureFrameAttrs,
    boxWidth: number | undefined,
    caption: string | null,
): JSONContent {
    const { attrs } = figure;
    if (boxWidth === undefined) return { ...figure, attrs: { ...attrs, ...layout, caption } };
    const ownWidth = readFrameSide(attrs?.['width']);
    const ownHeight = readFrameSide(attrs?.['height']);
    const own = ownWidth && ownHeight ? { width: ownWidth, height: ownHeight } : undefined;
    // A tall node at the box's width could be taller than the largest paper, so it gets only the width that keeps it
    // within that height.
    const width = own ? Math.min(boxWidth, (own.width * MAX_PAPER_PX) / own.height) : boxWidth;
    const height = own ? heightAtWidth(own, width) : null;
    const size = {
        width: readFrameSide(Math.round(width)),
        height: readFrameSide(height && Math.max(1, Math.round(height))),
    };
    return { ...figure, attrs: { ...attrs, ...layout, ...size, caption } };
}

// The body's figures in front of or behind the text, which the reader placed as Word does, from the text column and
// from the paragraph's first line, are placed from their paragraph's box as Eigen draws it: past the indents of the
// lists and quotes around it and its own, and below the padding above its text. Each leads its paragraph, as the
// editor keeps it. The writer converts the other way through the same looks, and indents lists and quotes up to `levels`
// deep.
export function placeAnchors(blocks: JSONContent[], normal: NormalStyle, levels: number): JSONContent[] {
    const walk = (node: JSONContent, indent: number, depth: number, quotes: number) => {
        if (PROSE_TEXTBLOCKS.includes(node.type ?? '')) {
            const anchored = node.content?.filter(
                (child) =>
                    isFigureFrameNode(child.type) && isPositioned(readFigureFrameAttrs(child.attrs ?? {}).layout),
            );
            if (!anchored || anchored.length === 0) return;
            const contained = depth > 0 || quotes > 0;
            for (const { attrs } of anchored) {
                if (!attrs) continue;
                const { offsetX, offsetY } = readFigureFrameAttrs(attrs);
                const x = (offsetX ?? 0) - anchorIndentPx(indent, node);
                const y = offsetY == null ? 0 : offsetY + anchorPaddingPx(node, contained, normal);
                // The indent and the padding can move an offset past the largest paper, so it is held to it again.
                const placed = readFigureFrameAttrs({ offsetX: wholePx(x), offsetY: wholePx(y) });
                attrs['offsetX'] = placed.offsetX;
                attrs['offsetY'] = placed.offsetY;
            }
            node.content = [...anchored, ...(node.content ?? []).filter((child) => !anchored.includes(child))];
            return;
        }
        const item = node.type === 'listItem' || node.type === 'taskItem';
        const quote = node.type === 'blockquote';
        const inner =
            indent + (item && depth < levels ? LIST_LEVEL : 0) + (quote && quotes < levels ? QUOTE_LOOK.indent : 0);
        for (const child of node.content ?? []) walk(child, inner, depth + Number(item), quotes + Number(quote));
    };
    for (const block of blocks) walk(block, 0, 0, 0);
    return blocks;
}

// Never -0, which a stored doc would keep apart from 0.
function wholePx(px: number): number {
    return Math.round(px) || 0;
}

const ASCII_WHITESPACE = /^[ \t\r\n]*$/;

export function isWhitespace(node: JSONContent): boolean {
    return node.type === 'text' && ASCII_WHITESPACE.test(node.text ?? '');
}

// A figure in front of or behind the text is out of the flow, so it counts as whitespace: a heading that anchors one
// stays a heading, and it takes no caption.
export function isFigureOnly(inlines: JSONContent[]): boolean {
    return inlines.some(isInFlowFigure) && holdsOnlyFrames(inlines);
}

// A paragraph that holds only figures or text boxes, with one of them in the flow, is aligned and spaced as a figure's:
// its alignment is the frame's, and its space past the figure's margin its own.
export function isFrameOnly(inlines: JSONContent[]): boolean {
    return inlines.some(isInFlowFrame) && holdsOnlyFrames(inlines);
}

const holdsOnlyFrames = (inlines: JSONContent[]): boolean =>
    inlines.every((node) => isFigureFrameNode(node.type) || isWhitespace(node));

// A picture or a chart in the flow. A text box in the flow is no figure: it takes no caption, and a paragraph that holds
// one beside text keeps its role.
export const isInFlowFigure = (node: JSONContent): boolean => node.type !== 'textBox' && isInFlowFrame(node);

const isInFlowFrame = (node: JSONContent): boolean =>
    isFigureFrameNode(node.type) && !isPositioned(readFigureFrameAttrs(node.attrs ?? {}).layout);

// An equation is set off from the text and equations beside it by a space where none is.
export function inlineText(nodes: JSONContent[]): string {
    let text = '';
    let spaceNext = false;
    for (const node of nodes) {
        const equation = node.type === 'equation';
        const part =
            node.type === 'hardBreak' ? '\n' : equation ? readStoredEquation(node.attrs ?? {}).text : (node.text ?? '');
        if (part && text && !/\s$/.test(text) && !/^\s/.test(part) && (spaceNext || equation)) text += ' ';
        text += part;
        if (part) spaceNext = equation;
    }
    return text;
}

// The side a floating drawing or table wraps on: the one its alignment names, where it names one, else the half of the
// column its center is in. Outside counts as the right, as on an odd page. Any other value names no side, such as
// VML's absolute, which Word writes for a box its margin places.
export function floatSide(named: string | undefined, center: number, column: number): 'left' | 'right' {
    if (named && ALIGNED_SIDES.has(named)) return named === 'right' || named === 'outside' ? 'right' : 'left';
    return center > column / 2 ? 'right' : 'left';
}

const ALIGNED_SIDES = new Set(['left', 'right', 'center', 'inside', 'outside']);
