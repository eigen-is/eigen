// The odt reader's drawings: a picture becomes a figure where it stands in the line, and the text of a text box or a
// shape follows its paragraph. A picture outside the file is never fetched. What else a frame holds, such as a chart or
// a formula, is left out and counted.

import type { JSONContent } from '@tiptap/core';
import { ptToPx } from '@workspace/lib/docs/eigendoc';
import { IMAGE_MIME_BY_EXTENSION } from '../../../core/image-types';
import type { XmlElement } from '../../../core/xml';
import { xmlElements, xmlTrimmedText } from '../../../core/xml';
import { odfAttr, odfChild, odfChildren, odfName, readLength } from '../../../odf/odf';
import { packagePath } from '../../../odf/package';
import { IMAGE_TYPES, mediaPart, PICTURE_NOT_IMPORTED } from '../../media';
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
    if (children.some((child) => EMBEDDED.has(odfName(child) ?? ''))) {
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
        const mediaName = mediaNameOf(reader, packagePath(href));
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
    const content: JSONContent[] = [{ type: 'text', text: PICTURE_NOT_IMPORTED }];
    if (outside && alt) content.push({ type: 'hardBreak' }, { type: 'text', text: alt });
    after.push({ kind: 'block', node: { type: 'paragraph', content }, quote: 0 });
}

function mediaNameOf(reader: Reader, path: string | undefined): string | undefined {
    if (!path) return undefined;
    const contentType = IMAGE_MIME_BY_EXTENSION.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase());
    const part = mediaPart(reader.zip, path, contentType, IMAGE_TYPES);
    return part && reader.files.name(part);
}

// In px. A side that is no length above zero is unknown.
function sideOf(frame: XmlElement, name: 'svg:width' | 'svg:height'): number | null {
    const points = readLength(odfAttr(frame, name));
    return points !== undefined && points > 0 ? ptToPx(points) : null;
}
