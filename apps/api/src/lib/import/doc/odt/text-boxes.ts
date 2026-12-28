// A text box as the doc holds it, off an odt: a frame around a draw:text-box, or a shape that holds text, with its size,
// fill, outline, padding, vertical alignment and round corners. An unpainted frame around one picture and its caption,
// as LibreOffice captions a picture, is that picture. The drawing walk calls readBoxed for each drawing with paragraphs.

import type { JSONContent } from '@tiptap/core';
import { readHexColor } from '@workspace/lib/constants/colors';
import type { Border } from '@workspace/lib/docs/eigendoc';
import { borderValue, ptToPx, readFigureAttrs, TEXT_BOX_INSET, TEXT_BOX_MIN_SIDE } from '@workspace/lib/docs/eigendoc';
import type { XmlElement } from '../../../core/xml';
import { graphic, placedBox, readFill, readStroke, rectangleCorners, textTurn } from '../../../odf/drawing';
import { odfAttr, odfChild, odfElements, odfName, readLength } from '../../../odf/odf';
import type { StyleChain } from '../../../odf/styles';
import { inlineText, isInFlowFigure } from '../figures';
import type { BoxLook } from '../text-boxes';
import { meanPadding, textBoxNode } from '../text-boxes';
import type { Block } from './assemble';
import { assembleBlocks, captionOf, isCaptionText, isFilled } from './assemble';
import type { Spot } from './drawings';
import type { Reader, Scope } from './package';
import { readBlocks, scopeInside } from './paragraphs';
import { borderOf, borderPx, hexOf } from './styles';

// The figure a drawing with paragraphs is, or the blocks that follow the paragraph where it is none.
export function readBoxed(
    reader: Reader,
    drawing: XmlElement,
    chain: StyleChain,
    { layout, room, alone }: Spot,
    scope: Scope,
): { figure?: JSONContent; following?: Block[] } {
    const box = odfChild(drawing, 'draw:text-box');
    // Only the body holds a text box, and no box holds another.
    const holds = alone && scope.story === 'body' && !scope.box;
    const { simplified, ...look } = box
        ? frameLook(reader, drawing, box, chain, room)
        : shapeLook(reader, drawing, chain, room);
    // Beside its text a shape holds its geometry.
    const held = box ? odfElements(box) : odfElements(drawing).filter((child) => odfName(child)?.startsWith('text:'));
    const boxed: Block[] = [];
    readBlocks(reader, held, boxed, {
        ...scopeInside(scope),
        box: true,
        fill: (holds && hexOf(look.fill)) || scope.fill,
    });
    const filled = boxed.filter(isFilled);
    const captioned = box && !look.fill && !look.outline ? captionedFigure(filled) : undefined;
    if (captioned) {
        if (simplified) reader.lost('text-simplified');
        const { alignment, ...attrs } = captioned.attrs ?? {};
        // In a frame that fills the column its own paragraph places the picture.
        const fills = look.width !== null && look.width >= room - 1 && !layout.layout;
        return { figure: { ...captioned, attrs: { ...attrs, ...layout, ...(fills && { alignment }) } } };
    }
    // A shape without text is a drawing, which the doc has none of.
    if (!holds || (!box && filled.length === 0)) {
        if (!box && filled.length === 0 && isPainted(reader, drawing, chain)) reader.lost('shapes-dropped');
        if (filled.length > 0 && scope.story === 'body' && scope.box) reader.lost('text-simplified');
        return { following: filled };
    }
    return { figure: textBoxNode(assembleBlocks(boxed), look, layout, simplified, reader.lost) ?? undefined };
}

// The one picture or chart that blocks hold, with what else they say as its caption, where all of that is one.
function captionedFigure([head, ...lines]: Block[]): JSONContent | undefined {
    if (head?.kind !== 'block' || head.node.type !== 'paragraph') return undefined;
    const inlines = head.node.content ?? [];
    const [figure, second] = inlines.filter(isInFlowFigure);
    if (!figure || second) return undefined;
    const others = inlines.filter((node) => node !== figure);
    if (!isCaptionText(others)) return undefined;
    const beside = inlineText(others).trim();
    const below = lines.length > 0 ? captionOf(lines) : '';
    if ((beside && !head.caption) || below === undefined) return undefined;
    const { layout, ...attrs } = figure.attrs ?? {};
    const caption = [beside, readFigureAttrs(attrs).caption, below].filter(Boolean).join('\n') || null;
    return { ...figure, attrs: { ...attrs, caption } };
}

// `simplified` says that the box draws in a way Eigen's own can't.
type Look = BoxLook & { simplified: boolean };

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

function frameLook(reader: Reader, frame: XmlElement, box: XmlElement, chain: StyleChain, room: number): Look {
    const borders = SIDES.map((side) => borderOf(graphic(chain, `fo:border-${side}`, 'fo:border')));
    const [border = 'none'] = borders;
    const even = borders.every((other) => borderValue(other) === borderValue(border));
    const height = odfAttr(box, 'fo:min-height') ?? odfAttr(frame, 'svg:height');
    // Word states the fill of its shapes as every drawing's default, and a frame's own as its background.
    const background = graphic(chain, 'fo:background-color');
    const isFilledByHand = chain.direct.property('style:graphic-properties', 'draw:fill') !== undefined;
    return {
        ...sidesOf(odfAttr(frame, 'svg:width') ?? odfAttr(box, 'fo:min-width'), height, room),
        fill: background === undefined || isFilledByHand ? paintOf(reader, chain, 'none') : readHexColor(background),
        outline: even ? outlineOf(border) : null,
        ...paddingOf(chain, 0),
        verticalAlign: alignOf(chain),
        rounded: isRound(box),
        // A box that hands its text on to another draws the first part of it.
        simplified: !even || isTurned(frame, chain) || odfAttr(box, 'draw:chain-next-name') !== undefined,
    };
}

function shapeLook(reader: Reader, shape: XmlElement, chain: StyleChain, room: number): Look {
    const geometry = odfChild(shape, 'draw:enhanced-geometry');
    const corners = odfName(shape) === 'draw:rect' ? 'straight' : geometry && rectangleCorners(geometry);
    const stroke = readStroke(chain, reader.styles, 'solid');
    const grows = graphic(chain, 'draw:auto-grow-height') === 'true';
    return {
        ...sidesOf(odfAttr(shape, 'svg:width'), grows ? undefined : odfAttr(shape, 'svg:height'), room),
        fill: paintOf(reader, chain, 'solid'),
        outline: stroke
            ? borderValue({ width: borderPx(stroke.widthPt), style: stroke.style, color: stroke.color })
            : null,
        ...paddingOf(chain, null),
        verticalAlign: alignOf(chain),
        rounded: corners === 'curved' || isRound(shape),
        simplified: !corners || isTurned(shape, chain),
    };
}

// In tenths of a px, as LibreOffice rounds a length it saves. A frame lower than any box of Eigen's states no height.
function sidesOf(width: string | undefined, height: string | undefined, room: number) {
    const [across, down] = [width, height].map((side) => Math.round(ptToPx(readLength(side) ?? 0) * 10) / 10);
    return { width: across > 0 ? Math.min(room, across) : null, height: down < TEXT_BOX_MIN_SIDE ? null : down };
}

// `fallback` is the fill of a drawing whose styles name none: a shape has one, a frame none.
function paintOf({ styles }: Reader, chain: StyleChain, fallback: 'solid' | 'none'): string | null {
    const { kind = fallback, color } = readFill((...names) => graphic(chain, ...names), styles);
    return kind === 'none' || kind === 'bitmap' ? null : readHexColor(color);
}

// A shape that states no paint has a fill and a line.
function isPainted({ styles }: Reader, shape: XmlElement, chain: StyleChain): boolean {
    const unstated = odfName(shape) === 'draw:frame' ? 'none' : 'solid';
    const { kind = unstated } = readFill((...names) => graphic(chain, ...names), styles);
    return kind !== 'none' || readStroke(chain, styles, unstated) !== undefined;
}

const outlineOf = (border: Border) => (border === 'none' ? null : borderValue(border));

function paddingOf(chain: StyleChain, unstated: number | null): Pick<BoxLook, 'paddingX' | 'paddingY'> {
    const [top, right, bottom, left] = SIDES.map((side) => {
        const points = readLength(graphic(chain, `fo:padding-${side}`, 'fo:padding'));
        return points === undefined ? unstated : ptToPx(points);
    });
    return {
        paddingX: meanPadding(left ?? null, right ?? null, TEXT_BOX_INSET.x),
        paddingY: meanPadding(top ?? null, bottom ?? null, TEXT_BOX_INSET.y),
    };
}

function alignOf(chain: StyleChain): BoxLook['verticalAlign'] {
    const align = graphic(chain, 'draw:textarea-vertical-align');
    return align === 'middle' || align === 'bottom' ? align : null;
}

const isRound = (box: XmlElement) => (readLength(odfAttr(box, 'draw:corner-radius')) ?? 0) > 0;

const isTurned = (drawing: XmlElement, chain: StyleChain) =>
    Math.round(placedBox(drawing, { width: 0, height: 0 })?.box.angle ?? 0) % 360 !== 0 ||
    textTurn(drawing, chain) !== 0;
