// The odp writer's pictures. A picture is one frame in its element's box, with its crop or fit, its flips and its
// border on it, so the odp reader reads back one element. A frame has square corners.

import type { VectorImageElement } from '@workspace/lib/vector';
import { cornerRadius, fitCrop, isBordered, normalizeAngle, parseCrop, serializeCrop } from '@workspace/lib/vector';
import { naturalSize } from '../../../core/image-size';
import { boxAttributes, clipAttribute, imagesXml, strokeAttributes } from '../../../odf/drawing';
import { percentOf } from '../../../odf/odf';
import type { Deck } from './package';
import { graphicStyle, inPoints, NO_FILL, NO_STROKE, RECTANGLE, shapeXml, strokeOf } from './shapes';

// Without a stored crop the fit is the crop, so a contained picture keeps its element's box and its border stays where
// the canvas draws it.
export function pictureXml(el: VectorImageElement, deck: Deck, opacity: number): string {
    const image = deck.images.image(el.mediaName);
    const stroke = isBordered(el) ? strokeAttributes(strokeOf(el, deck), opacity) : NO_STROKE;
    if (cornerRadius(el) > 0) deck.lost('shapes-simplified', el);
    if (!image) {
        if (el.mediaName) deck.lost('images-dropped', el);
        return isBordered(el) ? shapeXml(el, RECTANGLE, { fill: NO_FILL, stroke }, deck) : '';
    }
    const crop = parseCrop(el.crop) ?? fitCrop(el.objectFit, image.media, el);
    const natural = naturalSize(new Uint8Array(image.media.data));
    // A crop is a length here, so a picture without a size of its own, such as some SVGs, shows whole.
    if (crop && !natural && serializeCrop(crop) !== '') deck.lost('crops-dropped', el);
    // LibreOffice mirrors a picture across alone, so one upside down is half a turn of one mirrored across.
    const mirrored = el.flipH !== el.flipV;
    const box = { ...inPoints(el, deck), angle: normalizeAngle(el.angle + (el.flipV ? 180 : 0)) };
    const style = graphicStyle(
        { fill: NO_FILL, stroke },
        deck,
        [
            mirrored ? ' style:mirror="horizontal"' : '',
            natural ? clipAttribute(crop, natural) : '',
            opacity < 1 ? ` draw:image-opacity="${percentOf(opacity)}"` : '',
        ].join(''),
    );
    return `<draw:frame draw:style-name="${style}"${boxAttributes(box)}>${imagesXml([image.svgPart, image.part])}</draw:frame>`;
}
