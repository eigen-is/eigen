// The pptx writer's pictures and slide backgrounds. Each image is a media part related from the slide that shows it.
// A picture is one p:pic in its element's box, with its crop or fit, its flips and its border on it, so the pptx reader
// reads back one element. The slide writer calls these as it writes a slide's shapes and its background.

import type { BackgroundFill } from '@workspace/lib/types/background';
import type { VectorFrame, VectorImageElement } from '@workspace/lib/vector';
import { cropPlacement, fitCrop, isBordered, parseCrop } from '@workspace/lib/vector';
import { blipXml, cropXml, drawingShare, insetAttributes } from '../../../ooxml/drawingml';
import type { PackageImage } from '../../export-image';
import { lineXml } from './lines';
import type { Slide } from './package';
import { boxGeometryXml, fillXml, NO_FILL, shapeXml, xfrmXml } from './shapes';

// Without a stored crop the fit is the crop, as LibreOffice ignores a picture's fill rectangle. So a contained picture
// keeps its element's box, and its border and rounded corners stay where the canvas draws them.
export function pictureXml(el: VectorImageElement, opacity: number, slide: Slide): string {
    const { deck } = slide;
    const image = deck.images.image(el.mediaName);
    const line = isBordered(el) ? lineXml(el, opacity, deck) : '';
    if (!image) {
        if (el.mediaName) deck.lost('images-dropped', el);
        return line && shapeXml('Border', el, boxGeometryXml(el), { fill: NO_FILL, line }, slide);
    }
    const crop = parseCrop(el.crop) ?? fitCrop(el.objectFit, image.media, el);
    const id = ++slide.shapes;
    return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill>${slideBlipXml(image, opacity, slide)}${cropXml(crop)}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrmXml(el, deck, el.flipH, el.flipV)}${boxGeometryXml(el)}${line}</p:spPr></p:pic>`;
}

// A background places its picture with the fill rectangle, which LibreOffice reads where it ignores a background's
// crop.
export function backgroundXml(background: BackgroundFill | null, frame: VectorFrame, slide: Slide): string {
    if (!background) return '';
    if (background.type !== 'image') return `<p:bg><p:bgPr>${fillXml(background, 1)}<a:effectLst/></p:bgPr></p:bg>`;
    const image = slide.deck.images.image(background.mediaName);
    if (!image) {
        slide.deck.lost('images-dropped', frame);
        return '';
    }
    const crop = fitCrop(background.fit, image.media, frame);
    const at = crop && cropPlacement(crop);
    const insets = insetAttributes(at && { l: at.x, t: at.y, r: 1 - at.x - at.width, b: 1 - at.y - at.height });
    return `<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1">${slideBlipXml(image, 1, slide)}<a:stretch><a:fillRect${insets}/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
}

function slideBlipXml(image: PackageImage, opacity: number, slide: Slide): string {
    const rId = slide.part.relate('image', `../media/${image.part}`);
    const svgRId = image.svgPart && slide.part.relate('image', `../media/${image.svgPart}`);
    return blipXml(rId, svgRId, opacity < 1 ? `<a:alphaModFix amt="${drawingShare(opacity)}"/>` : '');
}
