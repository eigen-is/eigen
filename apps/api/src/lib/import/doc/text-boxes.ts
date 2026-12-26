// A Word text box as the doc holds it. A wps shape alone in its drawing, or a VML shape holding a v:textbox, becomes a
// text box with the shape's size, fill, outline, insets, vertical alignment and rounded corners. Its paragraphs read as
// a note's are. The drawing walk finds a box in the body, reads its paragraphs in textBoxScope and calls readTextBox.
// A box elsewhere, such as in a band, a note or a group, keeps its paragraphs after its anchor's.

import type { JSONContent } from '@tiptap/core';
import { readHexColor } from '@workspace/lib/constants/colors';
import type { BorderStyle, FigureFrameAttrs, TextBoxEdit } from '@workspace/lib/docs/eigendoc';
import {
    borderValue,
    fitBorderPx,
    flattenNestedStories,
    isStoryNode,
    MAX_TEXT_BOX_PADDING,
    newStoryId,
    readTextBoxSide,
    TEXT_BOX_DEFAULT_WIDTH,
    TEXT_BOX_INSET,
} from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../core/xml';
import { hasXmlName, xmlAttr, xmlChild, xmlElements } from '../../core/xml';
import {
    ALIGN_BY_ANCHOR,
    DEFAULT_LINE_WIDTH_EMU,
    drawingColor,
    lineWidthEmu,
    strokeStyleOf,
} from '../../ooxml/drawingml';
import { A_NS, EMU_PER_PX, V_NS, W10_NS, WPS_NS } from '../../ooxml/ooxml';
import type { Item } from './assemble';
import { buildBlocks } from './assemble';
import { hexColor, isFill } from './colors';
import { descendants, extentOf, floatSide, loneGraphic, roundedInt, vmlPx, vmlStyle } from './package';
import type { Reader, Scope } from './paragraphs';
import { storyParagraphs } from './paragraphs';

// The look a box draws in, read off a wps shape or a VML one. A width is null where the shape gives none.
type BoxLook = Required<
    Pick<TextBoxEdit, 'height' | 'fill' | 'outline' | 'paddingX' | 'paddingY' | 'verticalAlign' | 'rounded'>
> & { width: number | null };

// VML's v-text-anchor names the line first, as in middle-center: only that word is the box's vertical alignment.
const VML_TEXT_ANCHORS = new Map<string, BoxLook['verticalAlign']>([
    ['middle', 'middle'],
    ['bottom', 'bottom'],
]);

// The w10:wrap types that wrap the body's text on a side of the box.
const VML_FLOATING_WRAPS = new Set(['square', 'tight', 'through']);

// A box's paragraphs own no spacing, as a cell's don't, and it holds no table of contents. Its text takes its color on
// the box's `fill`, or on the fill around a box without one.
export function textBoxScope(scope: Scope, fill: string | null): Scope {
    const behind = hexColor(fill ?? undefined) ?? scope.fill;
    return { ...scope, box: true, fill: behind, onFill: !isFill(behind), inShape: true };
}

// The wps shape a drawing's graphic holds alone, when it holds text: a text box. A group, a canvas or a picture is no
// box.
export function loneTextBox(frame: XmlElement): XmlElement | undefined {
    const only = loneGraphic(frame);
    if (!only || !hasXmlName(only, WPS_NS, 'wsp')) return undefined;
    return xmlChild(only, WPS_NS, 'txbx') || xmlChild(only, WPS_NS, 'linkedTxbx') ? only : undefined;
}

// Whether Word draws the shape, by its own fill or line or its style's: a box around a lone picture stays one if it does.
export function paintsBox(reader: Reader, shape: XmlElement): boolean {
    return shapeFill(reader, shape) !== null || shapeOutline(reader, shape) !== null;
}

// A wps text box at its place and size: its width from the extent, capped at `room`, and its height a minimum, none for
// a box Word grows with its text. A box that holds no text and draws nothing is dropped, uncounted.
export function readTextBox(
    reader: Reader,
    shape: XmlElement,
    extent: XmlElement | undefined,
    layout: FigureFrameAttrs,
    room: number,
    items: Item[],
): JSONContent | null {
    const spPr = xmlChild(shape, WPS_NS, 'spPr');
    const bodyPr = xmlChild(shape, WPS_NS, 'bodyPr');
    const { cy } = extentOf(extent);
    const grows = !!bodyPr && xmlElements(bodyPr).some((child) => child.local === 'spAutoFit');
    const geometry = spPr && xmlChild(spPr, A_NS, 'prstGeom');
    const preset = geometry ? xmlAttr(geometry, '', 'prst') : 'rect';
    // An odd shape, a turned shape or turned text is drawn simpler. So is a box that continues another's story: Word
    // stores the whole story in the chain's first box, so this one holds none of its own.
    const simplified =
        (preset !== 'rect' && preset !== 'roundRect') ||
        (!!bodyPr &&
            (Number(xmlAttr(bodyPr, '', 'rot') ?? 0) !== 0 || (xmlAttr(bodyPr, '', 'vert') ?? 'horz') !== 'horz')) ||
        (!!spPr && Number(xmlAttr(xmlChild(spPr, A_NS, 'xfrm') ?? spPr, '', 'rot') ?? 0) !== 0) ||
        !xmlChild(shape, WPS_NS, 'txbx');
    const look: BoxLook = {
        width: textBoxWidth(extent, room),
        height: grows || cy <= 0 ? null : cy / EMU_PER_PX,
        fill: shapeFill(reader, shape),
        outline: shapeOutline(reader, shape),
        ...insets(bodyPr),
        verticalAlign: boxAlign(bodyPr && xmlAttr(bodyPr, '', 'anchor')),
        rounded: preset === 'roundRect',
    };
    return textBoxNode(reader, items, look, layout, simplified);
}

// The width a wps box is stored at, and draws at: its extent's, capped at `room` and held between a box's least and
// largest side. A new box's where the extent gives none.
export function textBoxWidth(extent: XmlElement | undefined, room: number): number {
    const { cx } = extentOf(extent);
    return readTextBoxSide(cx > 0 ? Math.min(room, cx / EMU_PER_PX) : null) ?? TEXT_BOX_DEFAULT_WIDTH;
}

// Where a VML shape's CSS style and its w10:wrap place it, as the doc holds it. Word's VML places from the column and the
// paragraph as `text`. One it can't place, absolute in the flow of no paragraph, is null. `spaceBefore` is the space
// Word draws above the paragraph, which a top counted from the paragraph includes.
export function vmlPlacement(shape: XmlElement, room: number, spaceBefore: number): FigureFrameAttrs | null {
    const css = vmlStyle(shape);
    const px = (name: string) => vmlPx(css.get(name), 'px');
    const relativeV = css.get('mso-position-vertical-relative') ?? 'text';
    const relativeH = css.get('mso-position-horizontal-relative') ?? 'text';
    const placed = relativeH === 'text' && (relativeV === 'text' || relativeV === 'line');
    const wrap = xmlChild(shape, W10_NS, 'wrap');
    const wrapType = wrap ? xmlAttr(wrap, '', 'type') : undefined;
    // A box the text wraps above and below sits in its own line, as one in the flow.
    if (css.get('position') !== 'absolute' || wrapType === 'topAndBottom') return {};
    const left = px('margin-left') ?? 0;
    if (VML_FLOATING_WRAPS.has(wrapType ?? ''))
        return {
            layout: `wrap-${floatSide(css.get('mso-position-horizontal'), left + (px('width') ?? 0) / 2, room)}`,
        };
    if (!placed) return null;
    return {
        layout: Number(css.get('z-index') ?? 0) < 0 ? 'behind' : 'front',
        offsetX: left,
        offsetY: (px('margin-top') ?? 0) - (relativeV === 'text' ? spaceBefore : 0),
    };
}

// A VML shape's fill, white where it names none.
export function vmlFill(shape: XmlElement): string | null {
    const filled = xmlAttr(shape, '', 'filled') !== 'f' && xmlAttr(shape, '', 'filled') !== 'false';
    return filled ? vmlColor(xmlAttr(shape, '', 'fillcolor') ?? '#ffffff') : null;
}

// A VML shape holding a v:textbox outside a Fallback, at its vmlPlacement: its CSS style sizes it, and its fill and
// stroke paint it.
export function readVmlTextBox(
    reader: Reader,
    shape: XmlElement,
    layout: FigureFrameAttrs,
    room: number,
    items: Item[],
): JSONContent | null {
    const textbox = descendants(shape, V_NS, 'textbox')[0];
    if (!textbox) return null;
    const css = vmlStyle(shape);
    const width = vmlPx(css.get('width'), 'px');
    const height = vmlPx(css.get('height'), 'px');
    const stroked = xmlAttr(shape, '', 'stroked') !== 'f' && xmlAttr(shape, '', 'stroked') !== 'false';
    const weight = vmlPx(xmlAttr(shape, '', 'strokeweight') ?? '0.75pt', 'emu') ?? 1;
    const strokeColor = vmlColor(xmlAttr(shape, '', 'strokecolor') ?? '#000000');
    const inset = (xmlAttr(textbox, '', 'inset') ?? '').split(',').map((length) => vmlPx(length, 'emu'));
    const [insetLeft, insetTop, insetRight, insetBottom] = inset;
    const look: BoxLook = {
        width: width === null ? null : Math.min(room, width),
        height: [css, vmlStyle(textbox)].some((style) => style.get('mso-fit-shape-to-text') === 't') ? null : height,
        fill: vmlFill(shape),
        outline:
            stroked && strokeColor
                ? borderValue({ width: fitBorderPx(weight), style: 'solid', color: strokeColor })
                : null,
        paddingX: meanPadding(insetLeft ?? null, insetRight ?? null, TEXT_BOX_INSET.x),
        paddingY: meanPadding(insetTop ?? null, insetBottom ?? null, TEXT_BOX_INSET.y),
        verticalAlign: VML_TEXT_ANCHORS.get((css.get('v-text-anchor') ?? '').split('-')[0] ?? '') ?? null,
        rounded: shape.local === 'roundrect',
    };
    return textBoxNode(reader, items, look, layout, false);
}

// A VML color as #rrggbb, from a hex or a CSS name, without the theme slot Word writes after it, as in `black [3213]`.
// Bun.color reads `transparent` as black.
function vmlColor(value: string): string | null {
    const [, color = ''] = /^(#?\w+)(?:\s+\[\d+\])?$/.exec(value.trim().toLowerCase()) ?? [];
    return color === 'transparent' ? null : readHexColor(Bun.color(color, 'hex'));
}

// The box's paragraphs, read as a note's: a list's, a heading's or a table's become paragraphs and a nested box or note
// its text, the box counted once with whatever its shape `simplified`.
function textBoxNode(
    reader: Reader,
    items: Item[],
    look: BoxLook,
    layout: FigureFrameAttrs,
    simplified: boolean,
): JSONContent | null {
    const blocks = buildBlocks(items);
    const paragraphs = blocks.flatMap(storyParagraphs);
    if (
        simplified ||
        blocks.some((block) => block.type !== 'paragraph') ||
        paragraphs.some((paragraph) => paragraph.content?.some((node) => isStoryNode(node.type)))
    )
        reader.lost('text-simplified');
    const shows = paragraphs.some((paragraph) => (paragraph.content ?? []).length > 0);
    if (!shows && !look.fill && !look.outline) return null;
    return flattenNestedStories({
        type: 'textBox',
        attrs: {
            id: newStoryId(),
            ...layout,
            ...look,
            width: readTextBoxSide(look.width) ?? undefined,
            height: readTextBoxSide(look.height),
        } satisfies TextBoxEdit & { id: string },
        content: paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph' }],
    });
}

// The shape's own fill, else its style's: a gradient's first stop, none for a:noFill.
export function shapeFill(reader: Reader, shape: XmlElement): string | null {
    const spPr = xmlChild(shape, WPS_NS, 'spPr');
    const style = xmlChild(shape, WPS_NS, 'style');
    const own = spPr && xmlElements(spPr).find((child) => child.ns === A_NS && child.local.endsWith('Fill'));
    if (own?.local === 'noFill') return null;
    if (own?.local === 'gradFill') {
        const stop = descendants(own, A_NS, 'gs')[0];
        return shapeColor(reader, stop);
    }
    if (own) return shapeColor(reader, own);
    const ref = style && xmlChild(style, A_NS, 'fillRef');
    if (!ref || Number(xmlAttr(ref, '', 'idx') ?? 0) === 0) return null;
    return shapeColor(reader, ref);
}

// The shape's own line, else its style's, as a border value. Its width goes through fitBorderPx, and its dash and its
// compound line are read as the nearest border style.
function shapeOutline(reader: Reader, shape: XmlElement): string | null {
    const spPr = xmlChild(shape, WPS_NS, 'spPr');
    const style = xmlChild(shape, WPS_NS, 'style');
    const line = spPr && xmlChild(spPr, A_NS, 'ln');
    const ref = style && xmlChild(style, A_NS, 'lnRef');
    if (line && xmlChild(line, A_NS, 'noFill')) return null;
    const fill = line && xmlChild(line, A_NS, 'solidFill');
    const fromStyle = !fill && ref && Number(xmlAttr(ref, '', 'idx') ?? 0) > 0 ? ref : undefined;
    const color = shapeColor(reader, fill ?? fromStyle);
    if (!color) return null;
    const width = (lineWidthEmu(line ? xmlAttr(line, '', 'w') : undefined) ?? DEFAULT_LINE_WIDTH_EMU) / EMU_PER_PX;
    const dash = line && xmlChild(line, A_NS, 'prstDash');
    const kind: BorderStyle =
        line && xmlAttr(line, '', 'cmpd') === 'dbl' ? 'double' : strokeStyleOf(dash && xmlAttr(dash, '', 'val'));
    return borderValue({ width: fitBorderPx(width), style: kind, color });
}

// The color an element of a fill or a line names, through the theme. The box draws it opaque, so its alpha goes.
function shapeColor(reader: Reader, element: XmlElement | undefined): string | null {
    return readHexColor(drawingColor(element, reader.colors)?.slice(0, 7));
}

// A bodyPr anchor as the box's vertical alignment: DrawingML's center is the box's middle, and the top is its default.
function boxAlign(anchor: string | undefined): BoxLook['verticalAlign'] {
    const align = ALIGN_BY_ANCHOR.get(anchor ?? 't');
    return align === 'center' ? 'middle' : align === 'bottom' ? align : null;
}

// The insets, the mean of a rare asymmetric pair; none where bodyPr states none or Word's own, which a box draws when
// it stores none.
function insets(bodyPr: XmlElement | undefined): Pick<BoxLook, 'paddingX' | 'paddingY'> {
    const side = (name: string) => {
        const emu = roundedInt(bodyPr && xmlAttr(bodyPr, '', name));
        return emu === undefined ? null : emu / EMU_PER_PX;
    };
    return {
        paddingX: meanPadding(side('lIns'), side('rIns'), TEXT_BOX_INSET.x),
        paddingY: meanPadding(side('tIns'), side('bIns'), TEXT_BOX_INSET.y),
    };
}

// A pair of insets as one padding: none where both are unset or the mean is Word's own. Each side is halved before
// the two are added, so two lengths near the largest number never add up past it.
function meanPadding(a: number | null, b: number | null, word: number): number | null {
    if (a === null && b === null) return null;
    const mean = Math.min(MAX_TEXT_BOX_PADDING, Math.max(0, (a ?? b ?? 0) / 2 + (b ?? a ?? 0) / 2));
    return Math.abs(mean - word) < 0.01 ? null : mean;
}
