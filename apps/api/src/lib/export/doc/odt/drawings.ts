// The odt writer's pictures: a figure as a frame that stands in its line like a letter, at the size and with the space
// around it that the editor draws. An SVG goes beside its PNG, for a reader that draws none. A figure's place beside or
// over the text is not written yet, so it stands in the line and its caption after the paragraph.

import type { JSONContent } from '@tiptap/core';
import { ptToPx, pxToPt, readFigureAttrs, twipsToPt } from '@workspace/lib/docs/eigendoc';
import { escapeXmlText } from '@workspace/lib/xml';
import { FIGURE_MARGIN } from '../../../document/looks';
import { pt } from '../../../odf/odf';
import { textXml } from '../../../odf/text';
import { figureMediaKey } from '../pasted-media';
import type { Block, Context } from './paragraphs';
import { paragraphStyle } from './styles';

export function figureXml(node: JSONContent, context: Context, after: Block[]): string {
    const { pkg, column, indent } = context;
    const attrs = readFigureAttrs(node.attrs ?? {});
    if (attrs.caption || (attrs.layout ?? 'block') !== 'block') pkg.lost('blocks-flattened');
    if (attrs.caption)
        after.push({
            xml: `<text:p text:style-name="${paragraphStyle(context, undefined)}">${textXml(attrs.caption, true)}</text:p>`,
        });
    const name = figureMediaKey(attrs);
    const { width = 0, height = 0 } = (name && pkg.images.media.get(name)) || {};
    const image = name && width > 0 && height > 0 ? pkg.images.image(name) : undefined;
    if (!image) {
        if (attrs.mediaName || attrs.src) pkg.lost('images-dropped');
        return '';
    }
    if (attrs.crop) pkg.lost('crops-dropped');
    const columnPx = Math.floor(ptToPx(twipsToPt(column - indent)));
    const drawn = Math.max(1, Math.min(attrs.width ?? width, columnPx));
    // A cropped picture's stored height is the crop's, and the whole picture is written.
    const ratio = attrs.width && attrs.height && !attrs.crop ? attrs.height / attrs.width : height / width;
    const style = pkg.automatic.use(
        'G',
        (style) =>
            `<style:style style:name="${style}" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties fo:margin-top="${pt(twipsToPt(FIGURE_MARGIN.top))}" fo:margin-bottom="${pt(twipsToPt(FIGURE_MARGIN.bottom))}" style:vertical-pos="top" style:vertical-rel="baseline"/></style:style>`,
    );
    const size = `svg:width="${pt(pxToPt(drawn))}" svg:height="${pt(pxToPt(drawn * ratio))}"`;
    const pictures = [image.svgPart, image.part]
        .filter((part) => part !== undefined)
        .map(
            (part) =>
                `<draw:image xlink:href="Pictures/${part}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`,
        );
    const alt = attrs.alt ? `<svg:desc>${escapeXmlText(attrs.alt)}</svg:desc>` : '';
    return `<draw:frame draw:style-name="${style}" text:anchor-type="as-char" ${size}>${pictures.join('')}${alt}</draw:frame>`;
}
