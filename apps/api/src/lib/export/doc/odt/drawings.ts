// The odt writer's pictures, charts and equations: a figure as a frame in a line of its own, beside the text, or in
// front of or behind it, at the size and with the space around it that the editor draws. One with a caption is a frame
// that holds the two, as LibreOffice captions a picture. An SVG goes beside its PNG, for a reader that draws none.

import type { JSONContent } from '@tiptap/core';
import { readChartSpec } from '@workspace/lib/charts';
import type { FigureFrameAttrs } from '@workspace/lib/docs/eigendoc';
import {
    chartBox,
    figurePlacement,
    isPositioned,
    ptToPx,
    ptToTwips,
    pxToPt,
    readChartAttrs,
    readFigureAttrs,
    twipsToPt,
} from '@workspace/lib/docs/eigendoc';
import { parseCrop } from '@workspace/lib/vector';
import { escapeXmlText } from '@workspace/lib/xml';
import { naturalSize } from '../../../core/image-size';
import { MAX_ZIP_ENTRIES } from '../../../core/zip';
import { readStoredEquation } from '../../../document/equation';
import {
    anchorIndentPx,
    anchorPaddingPx,
    FIGURE_MARGIN,
    QUOTE_LOOK,
    SINGLE_LINE,
    wrapGap,
} from '../../../document/looks';
import { clipAttribute, imagesXml, mirroredCrop, plainFrameStyle } from '../../../odf/drawing';
import { pt } from '../../../odf/odf';
import { addObject } from '../../../odf/package';
import { textXml } from '../../../odf/text';
import { addChartObject } from '../../odf-chart';
import { equationMathml } from '../equations';
import { addFace } from '../font-files';
import { figureMediaKey } from '../pasted-media';
import type { Context } from './package';
import { ALIGNMENTS } from './paragraphs';
import { spanXml } from './runs';
import { CAPTION, FORMULA_STYLE, faceOf, PARAGRAPH, paragraphStyle } from './styles';

// Where a drawing stands: the properties its style places it with, the attributes its frame does, and the most px it
// may be wide, also where it stores no width.
type Stand = { properties: string; attributes: string; room: number; unsized: number };

// The figure or chart as a frame of `width` px.
type Drawn = { width: number; xml: (stand: Pick<Stand, 'properties' | 'attributes'>) => string };

const IN_LINE = {
    properties: ' style:vertical-pos="top" style:vertical-rel="baseline"',
    attributes: ' text:anchor-type="as-char"',
};

const margins = ({ top, right, bottom, left }: ReturnType<typeof wrapGap>) =>
    ` fo:margin-top="${pt(top)}" fo:margin-right="${pt(right)}" fo:margin-bottom="${pt(bottom)}" fo:margin-left="${pt(left)}"`;

const BLOCK_MARGINS = margins({
    top: twipsToPt(FIGURE_MARGIN.top),
    right: 0,
    bottom: twipsToPt(FIGURE_MARGIN.bottom),
    left: 0,
});

// Whether a frame stands in the flow, as one in front of or behind the text does where nothing is positioned.
export function isInFlow({ layout }: FigureFrameAttrs, { positions }: Context): boolean {
    return figurePlacement({ layout }).layout === 'block' || (isPositioned(layout) && positions === undefined);
}

// Eigen places a frame from the box of the paragraph that holds it, and OpenDocument from the text column and the first
// line, so the paragraph's indents go into X and the padding above its text into Y.
export function standOf(frame: FigureFrameAttrs, textblock: JSONContent, context: Context): Stand {
    const { column, indent, positions, opensItem, list, quotes, pkg } = context;
    const room = Math.max(1, Math.floor(ptToPx(twipsToPt(column - indent))));
    if (isInFlow(frame, context))
        return { ...IN_LINE, properties: BLOCK_MARGINS + IN_LINE.properties, room, unsized: room };
    // The first line of a list item has no indent of its own in the file.
    const start = anchorIndentPx(indent, opensItem ? undefined : textblock);
    const at = (x: number, y?: number) =>
        ` text:anchor-type="paragraph" svg:x="${pt(pxToPt(x))}"${y === undefined ? '' : ` svg:y="${pt(pxToPt(y))}"`}`;
    const fromLeft = ' style:horizontal-pos="from-left" style:horizontal-rel="paragraph"';
    if (positions !== undefined && isPositioned(frame.layout)) {
        const y = (frame.offsetY ?? 0) - anchorPaddingPx(textblock, !!list || quotes > 0, pkg.normal);
        const paper = Math.floor(positions);
        const layer = frame.layout === 'behind' ? 'background' : 'foreground';
        return {
            properties: ` style:wrap="run-through" style:run-through="${layer}"${fromLeft} style:vertical-pos="from-top" style:vertical-rel="paragraph-content"`,
            attributes: at((frame.offsetX ?? 0) + start, y),
            room: paper,
            unsized: paper,
        };
    }
    const side = frame.layout === 'wrap-right' ? 'right' : 'left';
    const place = side === 'left' ? fromLeft : ' style:horizontal-pos="right" style:horizontal-rel="paragraph-content"';
    // The label of a list item stands on the other side of its text.
    const text = side === 'right' ? 'left' : list ? 'parallel' : 'right';
    return {
        properties: `${margins(wrapGap(side, (length) => length))} style:wrap="${text}" style:number-wrapped-paragraphs="no-limit"${place} style:vertical-pos="top" style:vertical-rel="paragraph-content"`,
        attributes: side === 'left' ? at(start) : ' text:anchor-type="paragraph"',
        room,
        unsized: Math.max(1, Math.floor(room / 2)),
    };
}

// LibreOffice draws the text of a shape in a centered line where the line starts, so a rounded box in the flow hangs from
// its paragraph and keeps the text below it.
export function hangingStand(stand: Stand, { alignment }: FigureFrameAttrs): Stand {
    return {
        ...stand,
        properties: `${BLOCK_MARGINS} style:wrap="none" style:horizontal-pos="${figurePlacement({ alignment }).alignment}" style:horizontal-rel="paragraph-content" style:vertical-pos="top" style:vertical-rel="paragraph-content"`,
        attributes: ' text:anchor-type="paragraph"',
    };
}

// A figure or a chart where it stands. One without a picture to draw is its caption alone, and one in front of or behind
// the text shows none, as in the editor.
export function figureXml(node: JSONContent, textblock: JSONContent, context: Context): string {
    const attrs = readFigureAttrs(node.attrs ?? {});
    const stand = standOf(attrs, textblock, context);
    const drawn = node.type === 'chart' ? drawnChart(node, stand, context) : drawnPicture(node, stand, context);
    const caption = isInFlow(attrs, context) || !isPositioned(attrs.layout) ? attrs.caption : null;
    if (!caption) return drawn?.xml(stand) ?? '';
    const inLine = isInFlow(attrs, context);
    const width = inLine || !drawn ? stand.room : drawn.width;
    const align = ALIGNMENTS.get(inLine ? figurePlacement(attrs).alignment : 'center');
    const inside = contextInside(context, width);
    const picture = drawn
        ? `<text:p text:style-name="${paragraphStyle(inside, PARAGRAPH, { line: SINGLE_LINE, align })}">${drawn.xml(IN_LINE)}</text:p>`
        : '';
    const style = paragraphStyle(inside, CAPTION, { align });
    const look = context.quotes > 0 ? { italic: QUOTE_LOOK.italic } : {};
    const text = spanXml(textXml(caption, true), look, context.pkg, faceOf(inside, CAPTION));
    const box = `<draw:text-box fo:min-height="0pt">${picture}<text:p text:style-name="${style}">${text}</text:p></draw:text-box>`;
    return frameXml(boxStyle(context, stand.properties), stand, { width }, box);
}

// What stands in a frame is a flow of its own.
export function contextInside({ pkg, orderedListsAround }: Context, widthPx: number): Context {
    return {
        pkg,
        column: Math.max(1, Math.round(ptToTwips(pxToPt(widthPx)))),
        indent: 0,
        quotes: 0,
        orderedListsAround,
        closing: 0,
        cell: 'Frame contents',
    };
}

export function boxStyle({ pkg }: Context, properties: string): string {
    return pkg.automatic.use(
        'fr',
        (style) =>
            `<style:style style:name="${style}" style:family="graphic" style:parent-style-name="Frame"><style:graphic-properties${properties}/></style:style>`,
    );
}

function drawnPicture(node: JSONContent, { room, unsized }: Stand, { pkg }: Context): Drawn | undefined {
    const attrs = readFigureAttrs(node.attrs ?? {});
    const name = figureMediaKey(attrs);
    const { width: ownWidth = 0, height: ownHeight = 0, data } = (name && pkg.images.media.get(name)) || {};
    const image = name && ownWidth > 0 && ownHeight > 0 ? pkg.images.image(name) : undefined;
    if (!image || !data) {
        if (attrs.mediaName || attrs.src) pkg.lost('images-dropped');
        return undefined;
    }
    const width = Math.max(1, attrs.width ? Math.min(attrs.width, room) : Math.min(ownWidth, unsized));
    const [flipH, flipV] = [!!attrs.flipH, !!attrs.flipV];
    const mirror = [flipH && 'horizontal', flipV && 'vertical'].filter(Boolean).join(' ');
    const crop = parseCrop(attrs.crop);
    const natural = crop && naturalSize(new Uint8Array(data));
    const clip = crop && natural ? clipAttribute(mirroredCrop(crop, { flipH, flipV }), natural) : '';
    if (crop && !natural) pkg.lost('crops-dropped');
    // One the odt can't crop shows whole, in its own shape.
    const isWhole = crop && !natural;
    const ratio = attrs.width && attrs.height && !isWhole ? attrs.height / attrs.width : ownHeight / ownWidth;
    const look = `${mirror && ` style:mirror="${mirror}"`}${clip}`;
    return {
        width,
        xml: (stand) => {
            const style = pkg.automatic.use(
                'G',
                (style) =>
                    `<style:style style:name="${style}" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties${look}${stand.properties}/></style:style>`,
            );
            const images = imagesXml([image.svgPart, image.part]);
            return frameXml(style, stand, { width, height: width * ratio }, images, attrs.alt);
        },
    };
}

// A chart addChartObject leaves out draws nothing.
function drawnChart(node: JSONContent, { room }: Stand, { pkg }: Context): Drawn | undefined {
    const attrs = readChartAttrs(node.attrs ?? {});
    const { spec } = readChartSpec(node.attrs ?? {});
    const { width: ownWidth, height } = chartBox(attrs);
    const width = Math.max(1, Math.min(ownWidth, room));
    const frame = { width: ownWidth, height, ptPerPx: pxToPt(width) / ownWidth };
    const object = addChartObject(pkg.objects, spec, { look: attrs, frame }, pkg.lost);
    if (!object || !spec) return undefined;
    // Its labels draw in the font of the chart, and its title in the bold of it.
    const font = spec.chart.fontFamily;
    addFace(pkg.faces, font, { bold: false, italic: false });
    if (spec.title.text) addFace(pkg.faces, font, { bold: true, italic: false });
    const size = { width, height: (width * height) / ownWidth };
    return {
        width,
        xml: (stand) =>
            frameXml(plainFrameStyle(pkg.automatic, stand.properties), stand, size, object, spec.title.text),
    };
}

// An object is three entries, and Eigen opens no file of more than MAX_ZIP_ENTRIES, which the pictures count in too.
const MAX_OBJECT_ENTRIES = MAX_ZIP_ENTRIES / 2;

// None past the most objects a file takes. A program sizes a formula itself.
export function equationXml(node: JSONContent, { pkg }: Context): string | undefined {
    if (pkg.objects.length >= MAX_OBJECT_ENTRIES) return undefined;
    const { row, display } = readStoredEquation(node.attrs ?? {});
    // LibreOffice stacks the parts of a formula that no row holds.
    const math = drawnAccents(equationMathml(row, display))
        .replace(/^<math[^>]*>/, '$&<mrow>')
        .replace(/<\/math>$/, '</mrow>$&');
    const object = addObject(pkg.objects, 'formula', math);
    return `<draw:frame draw:style-name="${FORMULA_STYLE}" text:anchor-type="as-char">${object}</draw:frame>`;
}

const OVER_OR_UNDER =
    /<(mover|munder)( accent(?:under)?="true")?>(<mo largeop="true">)?|(?:<mo>([^<]*)<\/mo>)?<\/(mover|munder)>/g;

// Commands to LibreOffice, each as a character that readMathml takes for the same accent or line.
const DRAWN_MARKS = new Map([
    ['`', 'ˋ'],
    ['_', '‾'],
]);

// LibreOffice drops an accent or a line that its element names, and draws one that its character does. It takes what
// stands over or under for the element around it, unless a row holds the two. The limits of a sum are no such pair.
function drawnAccents(mathml: string): string {
    const open: { accent?: string; operator?: string }[] = [];
    return mathml.replace(OVER_OR_UNDER, (found, start, accent, operator, mark, end) => {
        if (start) {
            open.push({ accent, operator });
            return operator ? found : `<mrow><${start}>`;
        }
        const element = open.pop();
        if (element?.operator) return found;
        if (!element?.accent) return `${found}</mrow>`;
        return `<mo accent="true">${DRAWN_MARKS.get(mark) ?? mark}</mo></${end}></mrow>`;
    });
}

// One without a height grows with what it holds.
export function frameXml(
    style: string,
    { attributes }: Pick<Stand, 'attributes'>,
    { width, height }: { width: number; height?: number },
    content: string,
    alt?: string | null,
): string {
    const size = `svg:width="${pt(pxToPt(width))}"${height === undefined ? '' : ` svg:height="${pt(pxToPt(height))}"`}`;
    const description = alt ? `<svg:desc>${escapeXmlText(alt)}</svg:desc>` : '';
    return `<draw:frame draw:style-name="${style}"${attributes} ${size}>${content}${description}</draw:frame>`;
}
