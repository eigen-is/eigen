// A docx's drawings as the doc holds them: pictures as figures, placed and sized as Word places them, charts as chart
// nodes through the shared chart reader or the words for one left out, text boxes as text boxes, and the text of
// SmartArt and of a group's boxes. The paragraph walk calls it for each w:drawing and VML shape it meets.

import type { JSONContent } from '@tiptap/core';
import { CHART_DEFAULT_SIZE, CHART_MAX_SIDE, newChartSpecParts } from '@workspace/lib/charts';
import type { FigureAttrs, FigureFrameAttrs } from '@workspace/lib/docs/eigendoc';
import {
    heightAtWidth,
    isFigureFrameNode,
    MAX_PAPER_PX,
    mmToPx,
    pageTwips,
    readFrameSide,
} from '@workspace/lib/docs/eigendoc';
import type { ChartSpecPartKey } from '@workspace/lib/types/chart';
import type { XmlElement } from '../../core/xml';
import { hasXmlName, xmlAttr, xmlChild, xmlChildren, xmlElements, xmlText } from '../../core/xml';
import { blipEmbeds, diagramDrawingId, diagramTextBodies, IMAGE_MIME_BY_EXTENSION } from '../../ooxml/drawingml';
import {
    A_NS,
    C_NS,
    DGM_NS,
    DSP_NS,
    EMU_PER_PX,
    isAlternateContent,
    isOn,
    O_NS,
    PIC_NS,
    R_NS,
    V_NS,
    W_NS,
    WP_NS,
    WPG_NS,
} from '../../ooxml/ooxml';
import {
    CHART_NOT_IMPORTED,
    chartCost,
    chartPart,
    droppedChart,
    hasColumnsOnBothAxes,
    readChart,
    readChartPartLook,
} from '../../ooxml/ooxml-chart';
import { EMU_PER_TWIP, FLOATING_WRAPS } from '../../ooxml/wordml';
import { declaredImageType, IMAGE_TYPES, mediaPart, PICTURE_NOT_IMPORTED } from '../image-types';
import type { Item, ParagraphItem } from './assemble';
import { inlineText, isCaptionLike, isFigureOnly, paraOf } from './assemble';
import { descendants, extentOf, floatSide, loneGraphic, roundedInt, vmlPx, vmlStyle, wordAlternative } from './package';
import type { Reader, Scope } from './paragraphs';
import { readBlocks } from './paragraphs';
import type { RunContext } from './runs';
import { loneTextBox, paintsBox, readTextBox, readVmlTextBox, textBoxScope, textBoxWidth } from './text-boxes';

// A chart part as the doc holds it: the parts of the spec the node stores, with the part its look is read from at each
// drawing's size, and whether it draws simpler than the file, or the lines a chart left out leaves in its place; and its
// title, which a band or a note keeps.
export type DocxChart = { title: string } & (
    | { parts: Record<ChartSpecPartKey, string>; root: XmlElement; simplified: boolean }
    | { dropped: string[] }
);

export function readDrawing(reader: Reader, drawing: XmlElement, context: RunContext): void {
    for (const frame of xmlElements(drawing)) {
        if (frame.ns !== WP_NS) continue;
        const anchored = frame.local === 'anchor';
        // A band holds no floating picture: a header's logo would cover the page's body. One behind the text, a full-page
        // letterhead or a watermark, it drops, as a block it would push the body off the page.
        const inBand = context.scope.story === 'band';
        if (anchored && inBand && isOn(xmlAttr(frame, '', 'behindDoc'))) {
            reader.lost('band-content-dropped');
            continue;
        }
        const extent = xmlChild(frame, WP_NS, 'extent');
        const { pictures, charts } = graphicsIn(frame, extent);
        // A picture in front of or behind the text may span the paper.
        const over = anchored && overText(frame, context);
        const room = over ? paperPx(reader) : reader.columnPx;
        const layout = anchored ? anchorPlacement(frame, reader, context, over, room) : {};
        // Only the body holds a chart or a text box: a band's schema has neither and a note's Insert leaves both out, so
        // there a chart keeps its title and a box its paragraphs.
        const inBody = context.scope.story === 'body';
        const docPr = xmlChild(frame, WP_NS, 'docPr');
        const alt = (docPr && (xmlAttr(docPr, '', 'descr') || xmlAttr(docPr, '', 'title'))) || null;
        const figures: JSONContent[] = [];
        for (const { element: picture, ext, scale } of pictures) {
            const [blip] = descendants(picture, A_NS, 'blip');
            const [svg, raster] = blipEmbeds(blip);
            const name =
                pictureName(reader, partPath(svg, context.scope)) ??
                pictureName(reader, partPath(raster, context.scope));
            if (!name) {
                // A blip that names nothing is an empty frame. A linked picture, or one embedded from outside the file,
                // lives outside it, so its alt text stays after the line.
                const rels = context.scope.part.rels;
                const outside =
                    [svg, raster].some((id) => id && rels.get(id)?.external) ||
                    (blip && !raster && xmlAttr(blip, R_NS, 'link'));
                if (svg || raster || outside) pictureLeftOut(reader, context, outside ? alt : null);
                continue;
            }
            const { cx, cy } = drawnExtent(ext, scale);
            const size = cx ? pictureSize(cx / EMU_PER_PX, cy ? cy / EMU_PER_PX : null, room) : NO_SIZE;
            figures.push({ type: 'figure', attrs: { mediaName: name, alt, ...size, ...layout } });
            if (anchored && inBand) reader.lost('band-images-unanchored');
        }
        for (const { element: reference, ext, scale } of charts) {
            const { emuPerPx, ...size } = chartSize(drawnExtent(ext, scale), room);
            const chart = readDocxChart(reader, reference, context.scope, emuPerPx);
            if (inBody && 'parts' in chart) {
                if (chart.simplified) reader.lost('charts-simplified');
                const look = readChartPartLook(chart.root, { theme: reader.colors, emuPerPx, host: 'docx' });
                figures.push({ type: 'chart', attrs: { ...chart.parts, ...look, ...size, ...layout } });
                continue;
            }
            reader.lost('charts-dropped');
            leaveLines(context, inBody && 'dropped' in chart ? chart.dropped : [chart.title].filter(Boolean));
        }
        // A shape's text boxes: the caption of a grouped picture, a picture with its caption, a text box of the body's
        // own, or text that follows.
        const shape = inBody && !context.scope.box ? loneTextBox(frame) : undefined;
        const boxScope = shape ? textBoxScope(context.scope) : onShapeFill(context.scope);
        const boxed = descendants(frame, W_NS, 'txbxContent').flatMap((box) =>
            readBlocks(reader, xmlElements(box), boxScope),
        );
        const content = boxed.filter((item) => item.kind !== 'para' || !item.empty);
        const paras = content.filter((item): item is ParagraphItem => item.kind === 'para');
        const [head, ...tail] = paras;
        const inner = head && isFigureOnly(head) ? head.inlines.filter((node) => isFigureFrameNode(node.type)) : [];
        const [boxedFigure] = inner;
        const onlyParas = paras.length > 0 && paras.length === content.length;
        if (onlyParas && figures.length === 1 && paras.every(isCaptionLike)) {
            const [figure] = figures;
            if (figure?.attrs) figure.attrs['caption'] = paras.map((para) => inlineText(para.inlines)).join('\n');
        } else if (
            onlyParas &&
            figures.length === 0 &&
            boxedFigure &&
            inner.length === 1 &&
            tail.every(isCaptionLike) &&
            !(shape && paintsBox(reader, shape))
        ) {
            // An unpainted box around a picture or a chart is that node: its place and width are the box's, and the
            // node keeps its shape, its sides in whole px as pictureSize rounds them. A picture of no known size takes
            // its own height once it loads.
            if (shape) reader.lost('text-simplified');
            const caption =
                tail.map((para) => inlineText(para.inlines)).join('\n') || boxedFigure.attrs?.['caption'] || null;
            const ownWidth = readFrameSide(boxedFigure.attrs?.['width']);
            const ownHeight = readFrameSide(boxedFigure.attrs?.['height']);
            const own = ownWidth && ownHeight ? { width: ownWidth, height: ownHeight } : undefined;
            // A tall node at the box's width could be taller than the largest paper, so it gets only the width that
            // keeps it within that height.
            const boxWidth = textBoxWidth(extent, room);
            const width = own ? Math.min(boxWidth, (own.width * MAX_PAPER_PX) / own.height) : boxWidth;
            const height = own ? heightAtWidth(own, width) : null;
            const size = shape
                ? {
                      width: readFrameSide(Math.round(width)),
                      height: readFrameSide(height && Math.max(1, Math.round(height))),
                  }
                : {};
            figures.push({ ...boxedFigure, attrs: { ...boxedFigure.attrs, ...layout, ...size, caption } });
        } else if (shape) {
            const box = readTextBox(reader, shape, extent, layout, room, boxed);
            if (box) figures.push(box);
        } else {
            // A box holds no box, so one inside another is its paragraphs.
            if (inBody && context.scope.box && loneTextBox(frame)) reader.lost('text-simplified');
            for (const item of boxed) context.pending.push(item);
        }
        for (const figure of figures) context.pieces.push({ kind: 'node', node: figure });
        for (const item of graphicText(reader, frame, context.scope)) context.pending.push(item);
    }
}

export function readVml(reader: Reader, element: XmlElement, context: RunContext): void {
    for (const shape of xmlElements(element)) {
        if (shape.ns !== V_NS) {
            if (shape.ns !== W_NS || shape.local !== 'control') readVml(reader, shape, context);
            continue;
        }
        if (xmlAttr(shape, O_NS, 'hr') === 't') {
            context.pieces.push({ kind: 'hr' });
            continue;
        }
        // A band's VML text is Word's text watermark, its text a path no node holds; a shapetype only defines one.
        const textPath = descendants(shape, V_NS, 'textpath').some((path) => xmlAttr(path, '', 'string'));
        if (context.scope.story === 'band' && shape.local !== 'shapetype' && textPath)
            reader.lost('band-content-dropped');
        for (const data of descendants(shape, V_NS, 'imagedata')) {
            // A band's VML picture is Word's picture watermark, laid over the page.
            if (context.scope.story === 'band') {
                reader.lost('band-content-dropped');
                continue;
            }
            const id = xmlAttr(data, R_NS, 'id') ?? xmlAttr(data, O_NS, 'relid');
            const name = pictureName(reader, partPath(id, context.scope));
            const alt = xmlAttr(shape, '', 'alt') || xmlAttr(data, O_NS, 'title') || null;
            if (!name) {
                // A linked picture lives outside the file, so its alt text stays after the line, as a DrawingML one's.
                if (id) pictureLeftOut(reader, context, context.scope.part.rels.get(id)?.external ? alt : null);
                continue;
            }
            const css = vmlStyle(shape);
            // A side the style leaves out, or gives as no length, is unknown.
            const side = (name: string) => {
                const px = vmlPx(css.get(name), 'px');
                return px !== null && px > 0 ? px : null;
            };
            const width = side('width');
            const size = width ? pictureSize(width, side('height'), reader.columnPx) : NO_SIZE;
            context.pieces.push({ kind: 'node', node: { type: 'figure', attrs: { mediaName: name, alt, ...size } } });
        }
        // A shape that holds text in the body is a text box where its style places it; elsewhere its text follows.
        const boxes = descendants(shape, W_NS, 'txbxContent');
        const single = ['shape', 'rect', 'roundrect'].includes(shape.local);
        const inBody = single && context.scope.story === 'body' && !context.scope.box && boxes.length > 0;
        const scope = inBody ? textBoxScope(context.scope) : onShapeFill(context.scope);
        const items = boxes.flatMap((box) => readBlocks(reader, xmlElements(box), scope));
        if (single && context.scope.story === 'body' && context.scope.box && boxes.length > 0)
            reader.lost('text-simplified');
        const box = inBody ? readVmlTextBox(reader, shape, reader.columnPx, context.spaceBefore, items) : null;
        if (box) context.pieces.push({ kind: 'node', node: box });
        else for (const item of items) context.pending.push(item);
    }
}

// One media file per image part, named in encounter order. A part that is missing or of no image type, whose bytes
// don't read, or that is past the pictures' caps has none. A part the package gives no type takes its extension's, as
// Word reads one; only a type of the allowlist is stored.
function pictureName(reader: Reader, path: string | undefined): string | undefined {
    if (!path) return undefined;
    const type = reader.pkg.contentTypeOf(path)
        ? declaredImageType(reader.pkg, path)
        : IMAGE_MIME_BY_EXTENSION.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase());
    const part = mediaPart(reader.pkg.zip, path, type, IMAGE_TYPES);
    return part && reader.files.name(part);
}

// A picture left out is counted and leaves a line saying so, as a slide leaves a box; a linked one, which lives outside
// the file, its alt text after the line.
function pictureLeftOut(reader: Reader, context: RunContext, alt: string | null): void {
    reader.lost('images-dropped');
    leaveLines(context, alt ? [PICTURE_NOT_IMPORTED, alt] : [PICTURE_NOT_IMPORTED]);
}

// What a drawing left out says in its place, a paragraph after the one it stood in, aligned as that one is.
function leaveLines(context: RunContext, lines: string[]): void {
    if (lines.length === 0) return;
    const line = paraOf(
        lines.flatMap((text, index) => [...(index > 0 ? [{ type: 'hardBreak' }] : []), { type: 'text', text }]),
    );
    context.pending.push(line);
    context.leftOut.push(line);
}

function partPath(id: string | undefined, scope: Scope): string | undefined {
    const rel = id ? scope.part.rels.get(id) : undefined;
    return rel && !rel.external ? rel.target : undefined;
}

// A picture's size in px off the extent Word drew it at, stretched or not: the width capped at `columnPx`, and the
// height scaled with it. Each side goes through readFrameSide, as the figure reads it, so no side past the largest
// paper is stored. One with no extent takes its own size once it loads.
function pictureSize(width: number, height: number | null, columnPx: number): Pick<FigureAttrs, 'width' | 'height'> {
    const scale = Math.min(1, columnPx / width);
    return {
        width: readFrameSide(Math.min(columnPx, Math.max(1, Math.round(width)))),
        height: height ? readFrameSide(Math.max(1, Math.round(height * scale))) : null,
    };
}

const NO_SIZE: Pick<FigureAttrs, 'width' | 'height'> = { width: null, height: null };

const NOT_IMPORTED: DocxChart = { title: '', dropped: [CHART_NOT_IMPORTED] };

// How much a drawing's groups scale what they hold, on each axis.
type Scale = { x: number; y: number };

// A picture or a chart a drawing shows, with the a:ext it is laid out at and the scale its groups draw that at.
type Graphic = { element: XmlElement; ext: XmlElement | undefined; scale: Scale };

// The pictures and the charts a drawing shows, in document order. A graphic alone in its drawing is drawn at the
// drawing's extent. One in a group or a canvas has its own a:ext: a picture's is in its spPr, because the blip's extLst
// holds an a:ext too, and a chart's is in its graphicFrame. A text box's content is its own paragraphs', read with them,
// and of an mc:AlternateContent only the branch Word reads counts.
function graphicsIn(frame: XmlElement, extent: XmlElement | undefined): { pictures: Graphic[]; charts: Graphic[] } {
    const lone = loneGraphic(frame);
    const pictures: Graphic[] = [];
    const charts: Graphic[] = [];
    const stack: Graphic[] = [{ element: frame, ext: extent, scale: { x: 1, y: 1 } }];
    for (let next = stack.pop(); next; next = stack.pop()) {
        const { element, ext, scale } = next;
        if (hasXmlName(element, PIC_NS, 'pic')) {
            const spPr = xmlChild(element, PIC_NS, 'spPr');
            const xfrm = spPr && xmlChild(spPr, A_NS, 'xfrm');
            pictures.push({ element, ext: element === lone ? extent : xfrm && xmlChild(xfrm, A_NS, 'ext'), scale });
        } else if (hasXmlName(element, C_NS, 'chart')) charts.push(next);
        else if (!hasXmlName(element, W_NS, 'txbxContent')) {
            const xfrm =
                element.local === 'graphicFrame' && xmlElements(element).find((child) => child.local === 'xfrm');
            const own = xfrm ? xmlChild(xfrm, A_NS, 'ext') : ext;
            const inner = groupScale(element, scale);
            const children = isAlternateContent(element) ? wordAlternative(element) : xmlElements(element);
            for (const child of children.reverse()) stack.push({ element: child, ext: own, scale: inner });
        }
    }
    return { pictures, charts };
}

// A group lays out what it holds in its a:chExt and draws that at its a:ext, so each axis scales by ext over chExt, as
// Word draws a resized group. A group inside another multiplies its scale by the outer one's. A group that gives no
// size on an axis scales nothing on it. A canvas is no group: it places what it holds in plain EMU.
function groupScale(element: XmlElement, outer: Scale): Scale {
    const spPr = xmlChild(element, WPG_NS, 'grpSpPr');
    const xfrm = spPr && xmlChild(spPr, A_NS, 'xfrm');
    if (!xfrm) return outer;
    const drawn = extentOf(xmlChild(xfrm, A_NS, 'ext'));
    const laid = extentOf(xmlChild(xfrm, A_NS, 'chExt'));
    const ratio = (side: number, child: number) => (side > 0 && child > 0 ? side / child : 1);
    return { x: outer.x * ratio(drawn.cx, laid.cx), y: outer.y * ratio(drawn.cy, laid.cy) };
}

// The size in whole EMU a graphic is drawn at: its a:ext times its groups' scale. Nested groups in a hostile file can
// multiply a side past what a number holds. Such a side is 0, which every caller reads as no size.
function drawnExtent(ext: XmlElement | undefined, scale: Scale): { cx: number; cy: number } {
    const { cx, cy } = extentOf(ext);
    const side = (emu: number, by: number) => (Number.isFinite(emu * by) ? Math.round(emu * by) : 0);
    return { cx: side(cx, scale.x), cy: side(cy, scale.y) };
}

// The chart a c:chart names, read once per part: its spec, or the words for a chart the reader can't draw, a part
// missing, damaged or of another type, or one past the chart allowance, as Slides leaves a box for each. The widths of its
// own lines are in the px of the first drawing that names it.
function readDocxChart(reader: Reader, reference: XmlElement, scope: Scope, emuPerPx: number): DocxChart {
    const root = chartPart(reader.pkg, scope.part.rels, xmlAttr(reference, R_NS, 'id'), 'word/charts/');
    if (!root) return NOT_IMPORTED;
    const known = reader.charts.get(root);
    if (known) return known;
    const read =
        reader.pkg.charts.spend(chartCost(root)) && readChart(root, { theme: reader.colors, data: 'cache', emuPerPx });
    const chart: DocxChart = !read
        ? NOT_IMPORTED
        : 'spec' in read
          ? {
                title: read.spec.title.text,
                parts: newChartSpecParts(read.spec),
                root,
                simplified: hasColumnsOnBothAxes(read.spec),
            }
          : { title: read.unsupported.title, dropped: droppedChart(read.unsupported) };
    reader.charts.set(root, chart);
    return chart;
}

// Its drawn size, shrunk to the text column and to the node's largest side, keeping its shape, and the EMU one px of
// that size is drawn at in the file.
function chartSize(
    { cx, cy }: { cx: number; cy: number },
    columnPx: number,
): { width: number; height: number; emuPerPx: number } {
    const drawn = cx > 0 && cy > 0;
    const { width, height } = drawn ? { width: cx / EMU_PER_PX, height: cy / EMU_PER_PX } : CHART_DEFAULT_SIZE;
    const scale = Math.min(1, columnPx / width, CHART_MAX_SIDE / height);
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    return { ...size, emuPerPx: drawn ? cx / size.width : EMU_PER_PX };
}

// SmartArt's text is the document's: its drawing's shapes in order, else its data model's points; the schema holds no
// SmartArt, so each counts as dropped.
function graphicText(reader: Reader, frame: XmlElement, scope: Scope): Item[] {
    const lines: JSONContent[][] = [];
    for (const diagram of descendants(frame, DGM_NS, 'relIds')) {
        reader.lost('diagrams-dropped');
        const data = readOnce(reader, partPath(xmlAttr(diagram, R_NS, 'dm'), scope));
        if (!data) continue;
        const drawing = readOnce(reader, partPath(diagramDrawingId(data), scope));
        const bodies = drawing ? descendants(drawing, DSP_NS, 'txBody') : diagramTextBodies(data);
        for (const body of bodies)
            for (const paragraph of xmlChildren(body, A_NS, 'p')) lines.push(drawingLine(paragraph));
    }
    return lines.filter((line) => line.some((node) => node.type === 'text')).map(paraOf);
}

// A part a second graphic names adds nothing, so no file multiplies one part's text.
function readOnce(reader: Reader, path: string | undefined): XmlElement | undefined {
    if (!path || reader.graphicParts.has(path)) return undefined;
    reader.graphicParts.add(path);
    return reader.pkg.part(path);
}

function drawingLine(paragraph: XmlElement): JSONContent[] {
    const line: JSONContent[] = [];
    for (const child of xmlElements(paragraph)) {
        if (child.ns !== A_NS) continue;
        if (child.local === 'br') line.push({ type: 'hardBreak' });
        const run = (child.local === 'r' || child.local === 'fld') && xmlChild(child, A_NS, 't');
        const text = run && xmlText(run).replace(/[\r\n]/g, ' ');
        if (text) line.push({ type: 'text', text });
    }
    return line;
}

// A shape's text sits on its fill, which the schema drops, and holds no table of contents node.
function onShapeFill(scope: Scope): Scope {
    return { ...scope, onFill: true, inShape: true };
}

// Where Word places an anchor, as the doc holds it, `room` being the px its drawing may take. Wrapped beside the text,
// it sits on the side its alignment or its offset puts it. In front of or behind the text, as `over` says, it is at its
// offsets from the text column and from the paragraph's first line, which placeAnchors counts from the paragraph's box.
// Any other is a block, aligned if Word aligns it.
function anchorPlacement(
    anchor: XmlElement,
    reader: Reader,
    context: RunContext,
    over: boolean,
    room: number,
): FigureFrameAttrs {
    const { story } = context.scope;
    const wrapped = xmlElements(anchor).some((child) => child.ns === WP_NS && FLOATING_WRAPS.has(child.local));
    const positionH = xmlChild(anchor, WP_NS, 'positionH');
    const align = positionH && xmlChild(positionH, WP_NS, 'align');
    const offset = positionH && xmlChild(positionH, WP_NS, 'posOffset');
    const drawn = drawnWidth(anchor, room);
    const area = areaOf(reader, positionH && xmlAttr(positionH, '', 'relativeFrom'));
    const placed = align ? alignedIn(xmlText(align).trim(), area.width, drawn) : roundedInt(offset && xmlText(offset));
    // The offset from the text column's left edge, kept on the paper's whole px, which a drawing is sized to.
    const marginLeft = pageTwips(reader.page).margin.left * EMU_PER_TWIP;
    const cx = drawn ?? 0;
    const x = Math.min(
        Math.max(area.start + (placed ?? 0), -marginLeft),
        paperPx(reader) * EMU_PER_PX - marginLeft - cx,
    );
    if (over) {
        const layout = isOn(xmlAttr(anchor, '', 'behindDoc')) ? 'behind' : 'front';
        return { layout, offsetX: x / EMU_PER_PX, offsetY: lineOffset(anchor, context) };
    }
    const named = align ? xmlText(align).trim() : undefined;
    const side = floatSide(named, offset ? x + cx / 2 : 0, reader.columnTwips * EMU_PER_TWIP);
    if (wrapped && story !== 'band') return { layout: `wrap-${side}` };
    // A block takes the side or the center its alignment names. Inside and outside align it to neither.
    if (named === 'center') return { alignment: named };
    return named === undefined || named === side ? { alignment: side } : {};
}

// The paper's width in whole px, the most a drawing in front of or behind the text may span.
function paperPx(reader: Reader): number {
    return Math.floor(mmToPx(reader.page.width));
}

// Whether an anchor is in front of or behind the text: over or under it, alone in its anchor, and in the body outside a
// table. One anchor has one place, so only a lone picture, chart or text box can take it. A group's or a canvas's
// pictures would stack there, and its text boxes and shapes would draw elsewhere.
function overText(anchor: XmlElement, context: RunContext): boolean {
    const { story, tables, box } = context.scope;
    const only = loneGraphic(anchor);
    const lone =
        !!only &&
        (hasXmlName(only, PIC_NS, 'pic') || hasXmlName(only, C_NS, 'chart') || loneTextBox(anchor) !== undefined);
    return !!xmlChild(anchor, WP_NS, 'wrapNone') && lone && story === 'body' && tables === 0 && !box;
}

// The width in EMU an anchor's drawing is stored at, given `room` px. Each kind's width comes from the function that
// sizes its node, so the anchor is aligned and kept on the paper by the width it draws at. A picture with no extent
// takes its own size once it loads, so its width is unknown here.
function drawnWidth(anchor: XmlElement, room: number): number | undefined {
    const extent = xmlChild(anchor, WP_NS, 'extent');
    const only = loneGraphic(anchor);
    if (only && hasXmlName(only, C_NS, 'chart')) return chartSize(extentOf(extent), room).width * EMU_PER_PX;
    if (loneTextBox(anchor)) return textBoxWidth(extent, room) * EMU_PER_PX;
    const { cx } = extentOf(extent);
    const width = cx ? pictureSize(cx / EMU_PER_PX, null, room).width : null;
    return width ? width * EMU_PER_PX : undefined;
}

// The area relativeFrom names, in EMU from the text column's left edge: the page and the left or inside margin start at
// the paper's edge, the right or outside margin at the column's end, and the margin, the column and a character at the
// column, a character's place in its line being unknown.
function areaOf(reader: Reader, relativeFrom: string | undefined): { start: number; width: number } {
    const { width, margin } = pageTwips(reader.page);
    const column = reader.columnTwips * EMU_PER_TWIP;
    if (AREA_AT_PAPER_EDGE.has(relativeFrom ?? ''))
        return {
            start: -margin.left * EMU_PER_TWIP,
            width: (relativeFrom === 'page' ? width : margin.left) * EMU_PER_TWIP,
        };
    if (AREA_AT_COLUMN_END.has(relativeFrom ?? '')) return { start: column, width: margin.right * EMU_PER_TWIP };
    return { start: 0, width: column };
}

// Where an alignment puts a drawing `cx` wide in an area, from its start. One of a width not yet known sits at the
// start, as aligned left, so it can't overhang the area's end.
function alignedIn(align: string, area: number, cx: number | undefined): number {
    if (cx === undefined) return 0;
    if (align === 'center') return (area - cx) / 2;
    return align === 'right' || align === 'outside' ? area - cx : 0;
}

// The vertical offset from the paragraph's first line, in px. Word counts one from the paragraph from the top of the
// space before it. One from another area, an aligned one or a simple position has none, so the picture goes to its
// paragraph's top.
function lineOffset(anchor: XmlElement, context: RunContext): number | null {
    const positionV = xmlChild(anchor, WP_NS, 'positionV');
    const offset = positionV && xmlChild(positionV, WP_NS, 'posOffset');
    if (!offset || isOn(xmlAttr(anchor, '', 'simplePos'))) return null;
    const px = (roundedInt(xmlText(offset)) ?? 0) / EMU_PER_PX;
    const relativeFrom = xmlAttr(positionV, '', 'relativeFrom');
    if (relativeFrom === 'line') return px;
    return relativeFrom === 'paragraph' ? px - context.spaceBefore : null;
}

const AREA_AT_PAPER_EDGE = new Set(['page', 'leftMargin', 'insideMargin']);
const AREA_AT_COLUMN_END = new Set(['rightMargin', 'outsideMargin']);
