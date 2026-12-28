// The odt writer's pictures and charts: a figure as a frame that stands in its line like a letter, at the size and with
// the space around it that the editor draws. An SVG goes beside its PNG, for a reader that draws none. A figure's place
// beside or over the text is not written yet, so it stands in the line and its caption after the paragraph.

import type { JSONContent } from '@tiptap/core';
import { readChartSpec } from '@workspace/lib/charts';
import type { FigureFrameAttrs } from '@workspace/lib/docs/eigendoc';
import {
    chartBox,
    ptToPx,
    pxToPt,
    readChartAttrs,
    readFigureAttrs,
    readFigureFrameAttrs,
    twipsToPt,
} from '@workspace/lib/docs/eigendoc';
import { escapeXmlText } from '@workspace/lib/xml';
import { FIGURE_MARGIN } from '../../../document/looks';
import { imagesXml, plainFrameStyle } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import { textXml } from '../../../odf/text';
import { addChartObject } from '../../chart-object';
import { addFace } from '../font-files';
import { figureMediaKey } from '../pasted-media';
import type { Block, Context } from './paragraphs';
import { PARAGRAPH, paragraphStyle } from './styles';

// The space around a figure, and its place on its line.
const PLACE = ` fo:margin-top="${pt(twipsToPt(FIGURE_MARGIN.top))}" fo:margin-bottom="${pt(twipsToPt(FIGURE_MARGIN.bottom))}" style:vertical-pos="top" style:vertical-rel="baseline"`;

export function figureXml(node: JSONContent, context: Context, after: Block[]): string {
    const { pkg } = context;
    const attrs = readFigureAttrs(node.attrs ?? {});
    writeCaption(attrs, context, after);
    const name = figureMediaKey(attrs);
    const { width = 0, height = 0 } = (name && pkg.images.media.get(name)) || {};
    const image = name && width > 0 && height > 0 ? pkg.images.image(name) : undefined;
    if (!image) {
        if (attrs.mediaName || attrs.src) pkg.lost('images-dropped');
        return '';
    }
    if (attrs.crop) pkg.lost('crops-dropped');
    const drawn = drawnWidth(attrs.width ?? width, context);
    // A cropped picture's stored height is the crop's, and the whole picture is written.
    const ratio = attrs.width && attrs.height && !attrs.crop ? attrs.height / attrs.width : height / width;
    const style = pkg.automatic.use(
        'G',
        (style) =>
            `<style:style style:name="${style}" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties${PLACE}/></style:style>`,
    );
    return frameXml(style, { width: drawn, height: drawn * ratio }, imagesXml([image.svgPart, image.part]), attrs.alt);
}

// A chart addChartObject leaves out draws nothing, and its caption stands alone.
export function chartXml(node: JSONContent, context: Context, after: Block[]): string {
    const { pkg } = context;
    const stored = node.attrs ?? {};
    const attrs = readChartAttrs(stored);
    writeCaption(readFigureFrameAttrs(stored), context, after);
    const { spec } = readChartSpec(stored);
    const { width, height } = chartBox(attrs);
    const drawn = drawnWidth(width, context);
    const frame = { width, height, ptPerPx: pxToPt(drawn) / width };
    const object = addChartObject(pkg.charts, spec, { look: attrs, frame }, pkg.lost);
    if (!object || !spec) return '';
    // Its labels draw in the font of the chart, and its title in the bold of it.
    const font = spec.chart.fontFamily;
    addFace(pkg.faces, font, { bold: false, italic: false });
    if (spec.title.text) addFace(pkg.faces, font, { bold: true, italic: false });
    const size = { width: drawn, height: (drawn * height) / width };
    return frameXml(plainFrameStyle(pkg.automatic, PLACE), size, object, spec.title.text);
}

function writeCaption({ caption, layout }: FigureFrameAttrs, context: Context, after: Block[]): void {
    if (caption || (layout ?? 'block') !== 'block') context.pkg.lost('blocks-flattened');
    if (caption)
        after.push({
            xml: `<text:p text:style-name="${paragraphStyle(context, PARAGRAPH)}">${textXml(caption, true)}</text:p>`,
        });
}

// A figure is as wide as the column around it at most. In px.
function drawnWidth(width: number, { column, indent }: Context): number {
    return Math.max(1, Math.min(width, Math.floor(ptToPx(twipsToPt(column - indent)))));
}

function frameXml(
    style: string,
    { width, height }: { width: number; height: number },
    content: string,
    alt: string | null | undefined,
): string {
    const size = `svg:width="${pt(pxToPt(width))}" svg:height="${pt(pxToPt(height))}"`;
    const description = alt ? `<svg:desc>${escapeXmlText(alt)}</svg:desc>` : '';
    return `<draw:frame draw:style-name="${style}" text:anchor-type="as-char" ${size}>${content}${description}</draw:frame>`;
}
