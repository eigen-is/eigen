// The odp writer's pictures and those behind a slide. A picture is one frame in its element's box, with its crop or fit,
// its flips and its border on it, so the odp reader reads back one element. A frame has square corners.

import type { BackgroundFill } from '@workspace/lib/types/background';
import type { VectorFrame, VectorImageElement } from '@workspace/lib/vector';
import { cornerRadius, cropPlacement, fitCrop, isBordered, parseCrop, serializeCrop } from '@workspace/lib/vector';
import { naturalSize } from '../../../core/image-size';
import { boxAttributes, imagesXml, pictureLook, strokeAttributes } from '../../../odf/drawing';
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
    const { angle, properties } = pictureLook(el, crop, natural);
    const opacityAttribute = opacity < 1 ? ` draw:image-opacity="${percentOf(opacity)}"` : '';
    const style = graphicStyle({ fill: NO_FILL, stroke }, deck, `${properties}${opacityAttribute}`);
    return `<draw:frame draw:style-name="${style}"${boxAttributes({ ...inPoints(el, deck), angle })}>${imagesXml([image.svgPart, image.part])}</draw:frame>`;
}

// The fill of a slide's master page, or undefined for a picture that is gone.
export function backgroundAttributes(
    { mediaName, fit }: Extract<BackgroundFill, { type: 'image' }>,
    frame: VectorFrame,
    deck: Deck,
): string | undefined {
    const image = deck.images.image(mediaName);
    if (!image) {
        deck.lost('images-dropped', frame);
        return undefined;
    }
    const name = deck.common.use(
        'Picture',
        (name) =>
            `<draw:fill-image draw:name="${name}" xlink:href="Pictures/${image.part}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`,
    );
    const crop = fitCrop(fit, image.media, frame);
    const { width, height } = crop ? cropPlacement(crop) : { width: 1, height: 1 };
    return ` draw:fill="bitmap" draw:fill-image-name="${name}" style:repeat="no-repeat" draw:fill-image-width="${percentOf(width)}" draw:fill-image-height="${percentOf(height)}" draw:fill-image-ref-point="center"`;
}
