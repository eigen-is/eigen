// The odt reader's drawings: a picture becomes a figure and a chart a chart where it stands in the line, and the text of
// a text box or a shape follows its paragraph. A picture outside the file is never fetched. What else a frame holds,
// such as a formula, is left out and counted.

import type { JSONContent } from '@tiptap/core';
import { CHART_DEFAULT_SIZE, CHART_MAX_SIDE, newChartSpecParts } from '@workspace/lib/charts';
import { ptToPx, pxToPt } from '@workspace/lib/docs/eigendoc';
import { CHART_NOT_IMPORTED, droppedChart } from '../../../charts/file-chart';
import type { XmlElement } from '../../../core/xml';
import { xmlElements, xmlTrimmedText } from '../../../core/xml';
import { odfAttr, odfChild, odfChildren, odfName, readLength } from '../../../odf/odf';
import type { OdfChart } from '../../../odf/odf-chart';
import { readChart, readChartLook } from '../../../odf/odf-chart';
import { packagePath } from '../../../odf/package';
import { IMAGE_TYPES, PICTURE_NOT_IMPORTED } from '../../media';
import { odfMediaPart } from '../../odf-media';
import { pictureSize, UNSIZED } from '../figures';
import type { Block } from './assemble';
import type { Reader, Scope } from './paragraphs';
import { readBlocks, scopeInside } from './paragraphs';

const EMBEDDED = new Set(['draw:object', 'draw:object-ole', 'draw:floating-frame', 'draw:plugin', 'draw:applet']);

// Puts the figures of a draw element on `into`, in order, and the blocks its text boxes hold on `after`.
export function readDrawing(
    reader: Reader,
    drawing: XmlElement,
    into: JSONContent[],
    after: Block[],
    scope: Scope,
): void {
    const name = odfName(drawing);
    const children = xmlElements(drawing);
    if (name === 'draw:g' || name === 'draw:a') {
        for (const child of children) readDrawing(reader, child, into, after, scope);
        return;
    }
    const embedded = children.find((child) => EMBEDDED.has(odfName(child) ?? ''));
    if (embedded) {
        const href = odfAttr(embedded, 'xlink:href');
        if (reader.charts.isChart(href)) {
            readChartFrame(reader, drawing, reader.charts.open(href), into, after);
            return;
        }
        reader.lost('objects-dropped');
        return;
    }
    const images = odfChildren(drawing, 'draw:image');
    if (images.length > 0) {
        readPicture(reader, drawing, images, into, after);
        return;
    }
    // A frame holds its paragraphs in a text box, a shape by itself.
    const box = odfChild(drawing, 'draw:text-box');
    const boxed: Block[] = [];
    readBlocks(reader, box ? xmlElements(box) : children, boxed, scopeInside(scope));
    const filled = boxed.filter((block) => block.kind === 'list' || block.node.content);
    if (filled.length > 0) reader.lost('text-simplified');
    for (const block of filled) after.push(block);
}

// One the reader can't draw leaves a line that names its kind and its title.
function readChartFrame(
    reader: Reader,
    frame: XmlElement,
    chart: OdfChart | undefined,
    into: JSONContent[],
    after: Block[],
): void {
    const width = sideOf(frame, 'svg:width');
    const height = sideOf(frame, 'svg:height');
    const drawn = width && height ? { width, height } : CHART_DEFAULT_SIZE;
    const scale = Math.min(1, reader.columnPx / drawn.width, CHART_MAX_SIDE / drawn.height);
    const size = {
        width: Math.max(1, Math.round(drawn.width * scale)),
        height: Math.max(1, Math.round(drawn.height * scale)),
    };
    const ptPerPx = pxToPt(drawn.width) / size.width;
    const read =
        chart && reader.chartWork.spend(chart.cost)
            ? readChart(chart, { data: 'table', ptPerPx, spaces: reader.spaces })
            : undefined;
    if (chart && read && 'spec' in read) {
        if (read.simplified) reader.lost('charts-simplified');
        const attrs = { ...newChartSpecParts(read.spec), ...readChartLook(chart, ptPerPx), ...size };
        into.push({ type: 'chart', attrs });
        return;
    }
    reader.lost('charts-dropped');
    leaveLine(read && 'unsupported' in read ? droppedChart(read.unsupported) : [CHART_NOT_IMPORTED], after);
}

// A frame may hold one picture in several formats, best first, such as an SVG and its PNG: the first Eigen keeps. One
// left out leaves a line that says so, and its alt text where the picture lives outside the file.
function readPicture(
    reader: Reader,
    frame: XmlElement,
    images: XmlElement[],
    into: JSONContent[],
    after: Block[],
): void {
    const alt = xmlTrimmedText(odfChild(frame, 'svg:desc')) || xmlTrimmedText(odfChild(frame, 'svg:title')) || null;
    const hrefs = images.map((image) => odfAttr(image, 'xlink:href'));
    for (const href of hrefs) {
        const part = odfMediaPart(reader.zip, href, IMAGE_TYPES);
        const mediaName = part && reader.files.name(part);
        if (!mediaName) continue;
        const style = reader.styles.chain('graphic', odfAttr(frame, 'draw:style-name'));
        const clip = style.property('style:graphic-properties', 'fo:clip') ?? '';
        if (/[1-9]/.test(clip)) reader.lost('crops-dropped');
        const width = sideOf(frame, 'svg:width');
        const size = width ? pictureSize(width, sideOf(frame, 'svg:height'), reader.columnPx) : UNSIZED;
        into.push({ type: 'figure', attrs: { mediaName, alt, ...size } });
        return;
    }
    reader.lost('images-dropped');
    const outside = hrefs.some((href) => href && !packagePath(href));
    leaveLine(outside && alt ? [PICTURE_NOT_IMPORTED, alt] : [PICTURE_NOT_IMPORTED], after);
}

// What a drawing left out says in its place.
function leaveLine(lines: string[], after: Block[]): void {
    const content = lines.flatMap((text, index): JSONContent[] => [
        ...(index > 0 ? [{ type: 'hardBreak' }] : []),
        { type: 'text', text },
    ]);
    after.push({ kind: 'block', node: { type: 'paragraph', content }, quote: 0 });
}

// In px. A side that is no length above zero is unknown.
function sideOf(frame: XmlElement, name: 'svg:width' | 'svg:height'): number | null {
    const points = readLength(odfAttr(frame, name));
    return points !== undefined && points > 0 ? ptToPx(points) : null;
}
