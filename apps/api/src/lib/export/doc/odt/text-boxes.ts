// The odt writer's text boxes: a frame that holds the box's paragraphs, with its fill, its outline and its padding, and
// that grows with them past the height the box stores. A frame has square corners, so a rounded box is LibreOffice's
// rounded rectangle, which holds text too but shrinks to it where it grows with it. A box stands where a figure would.

import type { JSONContent } from '@tiptap/core';
import {
    flattenNestedStories,
    pxToPt,
    readTextBoxAttrs,
    TEXT_BOX_RADIUS,
    textBoxPadding,
} from '@workspace/lib/docs/eigendoc';
import { fillAttributes, roundRectangleXml, strokeAttributes } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import { contentHeight } from '../content-height';
import { boxStyle, contextInside, frameXml, hangingStand, isInFlow, standOf } from './drawings';
import type { Context } from './package';
import { flowXml } from './paragraphs';
import { pxBorder } from './styles';

// Whether a box in the flow leaves its paragraph an empty line.
export const isHanging = ({ type, attrs }: JSONContent) => type === 'textBox' && readTextBoxAttrs(attrs ?? {}).rounded;

export function textBoxXml(node: JSONContent, textblock: JSONContent, context: Context): string {
    const attrs = readTextBoxAttrs(node.attrs ?? {});
    const placed = standOf(attrs, textblock, context);
    const stand = attrs.rounded && isInFlow(attrs, context) ? hangingStand(placed, attrs) : placed;
    const width = Math.min(attrs.width, stand.room);
    const pen = attrs.outline === 'none' ? null : attrs.outline;
    const padding = textBoxPadding(attrs);
    const column = Math.max(1, width - 2 * padding.x - 2 * (pen?.width ?? 0));
    // No box holds a box, so a forged one inside is its text.
    const story = flattenNestedStories(node);
    const content = flowXml(story.content ?? [], contextInside(context, column));
    const [x, y] = [pt(pxToPt(padding.x)), pt(pxToPt(padding.y))];
    const align = attrs.verticalAlign && ` draw:textarea-vertical-align="${attrs.verticalAlign}"`;
    const look = [
        attrs.fill ? fillAttributes(attrs.fill) : ' draw:fill="none"',
        ` fo:padding-top="${y}" fo:padding-bottom="${y}" fo:padding-left="${x}" fo:padding-right="${x}"`,
        align ?? '',
        stand.properties,
    ].join('');
    if (!attrs.rounded) {
        const background = attrs.fill ? ` fo:background-color="${attrs.fill}"` : '';
        const style = boxStyle(context, `${background}${pen ? ` fo:border="${pxBorder(pen)}"` : ''}${look}`);
        const box = `<draw:text-box fo:min-height="${pt(pxToPt(attrs.height ?? 0))}">${content}</draw:text-box>`;
        return frameXml(style, stand, { width }, box);
    }
    // The line of a shape has no double.
    if (pen?.style === 'double') context.pkg.lost('text-simplified');
    const line = strokeAttributes(
        pen
            ? { color: pen.color, widthPt: pxToPt(pen.width), style: pen.style === 'double' ? 'solid' : pen.style }
            : undefined,
    );
    const needed = contentHeight(story, column, context.pkg) + 2 * padding.y + 2 * (pen?.width ?? 0);
    const grows = attrs.height === null || attrs.height < needed;
    const properties = `${line}${look} fo:wrap-option="wrap" draw:auto-grow-height="${grows}"`;
    // LibreOffice draws the text in its own styles only under its Frame, and Google Docs opens no file that defines one.
    const style = boxStyle(context, properties, 'Frame');
    const size = { width, height: Math.max(attrs.height ?? 0, needed) };
    const geometry = roundRectangleXml(size, TEXT_BOX_RADIUS);
    return `<draw:custom-shape draw:style-name="${style}"${stand.attributes} svg:width="${pt(pxToPt(width))}" svg:height="${pt(pxToPt(size.height))}">${content}${geometry}</draw:custom-shape>`;
}
