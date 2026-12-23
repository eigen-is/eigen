// The image kind: a picture, named by its media file, fitted into its box or cropped to it, clipped to its corners and
// mirrored if it is flipped. Its stroke is a border around the box, transparent by default.

import { escapeXml } from '../../core/xml';
import { isBordered } from '../fill';
import { hitTestBox } from '../geometry';
import { cropPlacement, parseCrop, serializeCrop } from '../image-crop';
import { cornerRadius, outlinePath, rectOutline } from '../outline';
import { round } from '../points';
import type { ObjectFit, VectorImageElement } from '../types';
import { CORNERS, DEFAULT_CORNERS, DEFAULT_OBJECT_FIT, OBJECT_FITS } from '../types';
import { defineKind } from './kind';
import { bool, oneOf, str } from './read-fields';
import { PLACEHOLDER_STROKE, renderRoughShape, svgId } from './render-utils';

// Each fit as SVG's preserveAspectRatio.
const PRESERVE_ASPECT: Record<ObjectFit, string> = {
    fill: 'none',
    contain: 'xMidYMid meet',
    cover: 'xMidYMid slice',
};

export const imageKind = defineKind<VectorImageElement>({
    type: 'image',
    is: (el): el is VectorImageElement => el.type === 'image',
    capabilities: {
        fill: false,
        fillStyle: false,
        strokeStyle: true,
        corners: true,
        edges: false,
        strokeOptional: true,
        bindable: true,
        text: false,
        silhouette: 'box',
        creation: 'none',
    },
    defaults: (style) => ({
        mediaName: '',
        corners: style.corners,
        objectFit: DEFAULT_OBJECT_FIT,
        crop: '',
        flipH: false,
        flipV: false,
    }),
    // The stroke is this kind's border, so a pasted picture arrives unframed.
    baseDefaults: { strokeColor: 'transparent' },
    read: (src, base) => {
        const crop = parseCrop(src.get('crop'));
        return {
            ...base,
            type: 'image',
            mediaName: str(src.get('mediaName'), ''),
            corners: oneOf(src.get('corners'), CORNERS, DEFAULT_CORNERS),
            objectFit: oneOf(src.get('objectFit'), OBJECT_FITS, DEFAULT_OBJECT_FIT),
            crop: crop ? serializeCrop(crop) : '',
            flipH: bool(src.get('flipH'), false),
            flipV: bool(src.get('flipV'), false),
        };
    },
    hitTest: (el, point) => hitTestBox(el, point),
    outline: (el, inflate) =>
        rectOutline({ x: el.x, y: el.y, width: el.width, height: el.height }, cornerRadius(el, 'rectangle'), inflate),
    paintsNothing: (el) => el.mediaName === '' && !isBordered(el),
    render: (el, ctx) => {
        const radius = cornerRadius(el, 'rectangle');
        const d = outlinePath(rectOutline({ x: 0, y: 0, width: el.width, height: el.height }, radius, 0));
        const border = isBordered(el) ? renderRoughShape(el) : '';
        const href = ctx.resolveMedia?.(el.mediaName) ?? null;
        if (!href) {
            // Missing media, such as an upload still running, draws its box, so the element stays visible and
            // selectable. One with no media name is the empty element `paintsNothing` rings instead.
            const placeholder = el.mediaName === '' ? '' : `<path d="${d}" ${PLACEHOLDER_STROKE}/>`;
            return { svg: `${placeholder}${border}` };
        }
        const crop = parseCrop(el.crop);
        const at = crop ? cropPlacement(crop) : { x: 0, y: 0, width: 1, height: 1 };
        const fit = crop ? 'none' : PRESERVE_ASPECT[el.objectFit];
        const image = `<image x="${round(at.x * el.width)}" y="${round(at.y * el.height)}" width="${round(at.width * el.width)}" height="${round(at.height * el.height)}" href="${escapeXml(href)}" preserveAspectRatio="${fit}"/>`;
        if (!crop && radius <= 0) return { svg: `${mirrored(el, image)}${border}` };
        const clipId = svgId('image-clip', el.id);
        const clipped = `<g clip-path="url(#${clipId})">${image}</g>`;
        return {
            svg: `<defs><clipPath id="${clipId}"><path d="${d}"/></clipPath></defs>${mirrored(el, clipped)}${border}`,
        };
    },
});

// About the middle of the box, so a flip never moves the picture.
function mirrored({ width, height, flipH, flipV }: VectorImageElement, svg: string): string {
    if (!flipH && !flipV) return svg;
    const translate = `translate(${flipH ? round(width) : 0} ${flipV ? round(height) : 0})`;
    return `<g transform="${translate} scale(${flipH ? -1 : 1} ${flipV ? -1 : 1})">${svg}</g>`;
}
